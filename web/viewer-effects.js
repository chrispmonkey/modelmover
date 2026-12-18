// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// The viewer's screen effects, beyond three's own passes: the finish (sharpen, colour, colour balance,
// chromatic aberration, vignette, grain, in one fullscreen pass), depth of field and screen-space
// reflections, and the Look panel's controls for them. web/viewer.js puts them in its EffectComposer:
//
//   views (into a target with a depth texture, when depth of field or reflections want one)
//     → GTAO → reflections → depth of field → bloom → OutputPass (tone mapping, sRGB)
//     → the finish → SMAA
//
// Reflections and depth of field work in linear light before tone mapping, as a camera would see them;
// the finish works on display values after it, as Sketchfab grades.
//
// Pure on the module's surface: three.js comes in as an argument (createEffectPasses({ THREE, … })), so
// the decisions (effectNeeds, cocPixels, balanceWeights…) run in Node's tests without WebGL.

/** Animated grain changes this many times a second: film's rate, and a quarter of the work of every frame. */
export const GRAIN_FPS = 24;
/** A colour balance shift of 1 moves its range of tones by this much (display values, 0…1). */
export const BALANCE_SCALE = 0.3;
/** Chromatic aberration of 1 moves red and blue this share of the image apart, at the corners. */
export const CHROMATIC_SCALE = 0.05;
/** Depth of field at full aperture blurs up to this share of the image's height. */
export const DOF_MAX_BLUR = 0.03;
/** Taps per pixel: depth of field, reflections' march steps; fewer on heavy models. */
export const QUALITY = { normal: { dofTaps: 48, ssrSteps: 32 }, heavy: { dofTaps: 24, ssrSteps: 16 } };

const nonZero = (v) => Array.isArray(v) && v.some((c) => Math.abs(c) > 1e-6);

/**
 * Which effects a look needs, given how it is drawn: `shaded` (the render mode shows lighting, not a
 * channel), `sideBySide` (two panes, each with half the frame: effects that read the whole frame's
 * depth through the camera can't run). `reasons` says why an effect that is on isn't drawn.
 */
export function effectNeeds(s, { shaded = true, sideBySide = false } = {}) {
  const reasons = {};
  const on = (flag, ...amounts) => Boolean(shaded && s[flag] && amounts.every((a) => a > 0));
  let ao = on('ao', s.aoIntensity);
  let ssr = on('ssr', s.ssrIntensity);
  if (sideBySide) {
    if (ao) reasons.ao = 'Not shown side by side; use Split';
    if (ssr) reasons.ssr = 'Not shown side by side; use Split';
    ao = ssr = false;
  }
  const bloom = on('bloom', s.bloomStrength);
  const dof = on('dof', s.dofAperture) && (s.dofBlurNear > 0 || s.dofBlurFar > 0);
  const grain = on('grain', s.grainAmount);
  const chromatic = on('chromatic', s.chromaticAmount);
  const balance = Boolean(shaded && s.colorBalance && (nonZero(s.balanceShadows) || nonZero(s.balanceMidtones) || nonZero(s.balanceHighlights)));
  const finish = Boolean(shaded && (s.sharpen > 0 || (s.vignette && s.vignetteAmount > 0) || s.saturation !== 1 || s.contrast !== 0 || s.brightness !== 0 || grain || chromatic || balance));
  const any = ao || bloom || dof || ssr || finish;
  return { any, ao, bloom, dof, ssr, depth: dof || ssr, finish, grain, chromatic, balance, smaa: any && Boolean(s.smaa), reasons };
}

/** Whether animated grain should keep the view drawing: the only effect that needs a loop. */
export function grainRunning(looks, { reducedMotion = false, visible = true } = {}) {
  if (reducedMotion || !visible) return false;
  return looks.some((s) => s && s.grain && s.grainAnimated && s.grainAmount > 0);
}

/** The grain's pattern for a moment: it changes GRAIN_FPS times a second. */
export const grainFrame = (now, fps = GRAIN_FPS) => Math.floor(now / (1000 / fps)) % 4096;

/**
 * How much a point at distance `z` is blurred, in pixels (the same as the shader). A thin lens whose
 * opening is the size of the model (`span`, its bounding radius): the blur is (z − focus)·focus / (z·span)
 * (far things blur up to a limit, near ones quickly), at most 1, so the model's far side is about fully
 * blurred whatever its size or distance; times the near or far amount and the largest blur in pixels.
 * Orthographic: by distance from the focus over the span.
 */
export function cocPixels(z, focus, { near = 0.5, far = 0.5, radius = 10, ortho = false, span = 1 } = {}) {
  const c = ortho ? (z - focus) / Math.max(span, 1e-6) : ((z - focus) * focus) / (Math.max(z, 1e-6) * Math.max(span, 1e-6));
  return (c > 0 ? Math.min(c, 1) * far : Math.min(-c, 1) * near) * radius || 0; // never −0
}

/** How much a tone (luminance 0…1) belongs to the shadows, the midtones and the highlights; they sum to 1. */
export function balanceWeights(l) {
  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  const lum = Math.min(1, Math.max(0, l));
  const shadows = 1 - smooth(0, 0.5, lum);
  const highlights = smooth(0.5, 1, lum);
  return [shadows, 1 - shadows - highlights, highlights];
}

// ---- shaders -----------------------------------------------------------------------------------------

const VERTEX = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  }`;

// Interleaved gradient noise (Jimenez): a fixed per-pixel jitter that hides the banding of few taps.
const IGN = /* glsl */ `
  float vwIgn( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }`;

/** The finish: sharpen, grade, colour balance, the stage colour under the model, CA, vignette, grain. */
export const FinishShader = {
  name: 'ViewerFinishShader',
  uniforms: {
    tDiffuse: { value: null },
    texel: { value: null }, // a Vector2, set by createEffectPasses
    sharpen: { value: 0 },
    saturation: { value: 1 },
    contrast: { value: 0 },
    brightness: { value: 0 },
    vignette: { value: 0 },
    hardness: { value: 0.5 },
    background: { value: null }, // a Color
    backgroundAlpha: { value: 1 },
    balanceLow: { value: null }, // Vector3s
    balanceMid: { value: null },
    balanceHigh: { value: null },
    chromatic: { value: 0 },
    grain: { value: 0 },
    grainSeed: { value: 0 },
    grainScale: { value: 1 },
    rect: { value: null }, // a Vector4: the pane's part of the image (x, y, width, height, 0…1)
  },
  vertexShader: VERTEX,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform vec2 texel;
    uniform float sharpen, saturation, contrast, brightness, vignette, hardness, backgroundAlpha;
    uniform float chromatic, grain, grainSeed, grainScale;
    uniform vec3 background, balanceLow, balanceMid, balanceHigh;
    uniform vec4 rect;
    varying vec2 vUv;

    const vec3 LUMA = vec3( 0.2126, 0.7152, 0.0722 );

    vec3 grade( vec3 c ) {
      c += brightness;
      c = ( c - 0.5 ) * ( 1.0 + contrast ) + 0.5;
      // Colour balance: a shift for each range of tones, blended by how much the tone belongs to it.
      float l = clamp( dot( c, LUMA ), 0.0, 1.0 );
      float ws = 1.0 - smoothstep( 0.0, 0.5, l );
      float wh = smoothstep( 0.5, 1.0, l );
      c += ( balanceLow * ws + balanceMid * ( 1.0 - ws - wh ) + balanceHigh * wh ) * ${BALANCE_SCALE.toFixed(4)};
      float luma = dot( c, LUMA );
      return clamp( mix( vec3( luma ), c, saturation ), 0.0, 1.0 );
    }

    // The image is premultiplied (the clear was transparent): grade the colour, not its coverage, then
    // put the stage colour in under it.
    vec4 compose( vec4 c ) {
      float a = clamp( c.a, 0.0, 1.0 );
      vec3 rgb = c.rgb;
      if ( a > 0.004 ) rgb = grade( c.rgb / a ) * a;
      rgb += background * backgroundAlpha * ( 1.0 - a );
      return vec4( rgb, a + backgroundAlpha * ( 1.0 - a ) );
    }

    float hash12( vec2 p ) {
      vec3 p3 = fract( vec3( p.xyx ) * 0.1031 );
      p3 += dot( p3, p3.yzx + 33.33 );
      return fract( ( p3.x + p3.y ) * p3.z );
    }

    void main() {
      vec4 c = texture2D( tDiffuse, vUv );
      if ( sharpen > 0.0 ) {
        vec4 around = texture2D( tDiffuse, vUv + vec2( texel.x, 0.0 ) ) + texture2D( tDiffuse, vUv - vec2( texel.x, 0.0 ) )
          + texture2D( tDiffuse, vUv + vec2( 0.0, texel.y ) ) + texture2D( tDiffuse, vUv - vec2( 0.0, texel.y ) );
        c = max( c + sharpen * ( 4.0 * c - around ), 0.0 );
      }
      vec4 o = compose( c );
      // Where this pixel is in its pane (side by side, each pane is a picture of its own).
      vec2 paneUv = ( vUv - rect.xy ) / rect.zw;
      if ( chromatic > 0.0 ) {
        // Red and blue drift apart toward the pane's corners, as through a simple lens.
        vec2 d = ( paneUv - 0.5 ) * rect.zw * chromatic * ${CHROMATIC_SCALE.toFixed(4)};
        o.r = compose( texture2D( tDiffuse, vUv + d ) ).r;
        o.b = compose( texture2D( tDiffuse, vUv - d ) ).b;
      }
      if ( vignette > 0.0 ) {
        float d = length( paneUv - 0.5 ) * 1.41421356;
        o.rgb *= 1.0 - vignette * smoothstep( mix( 0.1, 0.8, hardness ), mix( 1.6, 1.05, hardness ), d );
      }
      if ( grain > 0.0 ) {
        // Film grain: mostly in the midtones, the same size on screen whatever the image's size.
        vec2 cell = floor( gl_FragCoord.xy / grainScale ) + grainSeed * vec2( 37.0, 17.0 );
        float n = hash12( cell ) + hash12( cell + 91.7 ) - 1.0;
        float l = dot( o.rgb, LUMA );
        o.rgb = max( o.rgb + n * grain * 0.35 * ( 1.0 - 0.6 * pow( abs( l * 2.0 - 1.0 ), 2.0 ) ), 0.0 );
      }
      gl_FragColor = o;
    }`,
};

const DofShader = (taps) => ({
  name: 'ViewerDepthOfField',
  defines: { TAPS: taps },
  uniforms: {
    tColor: { value: null },
    tDepth: { value: null },
    cameraNear: { value: 0.1 },
    cameraFar: { value: 100 },
    ortho: { value: 0 },
    span: { value: 1 },
    focus: { value: 1 },
    blurNear: { value: 0.5 },
    blurFar: { value: 0.5 },
    radius: { value: 10 },
    resolution: { value: null },
  },
  vertexShader: VERTEX,
  // A single-pass gather (after Dennis Gustafsson's "Bokeh depth of field in a single pass"): taps on a
  // spiral out to the largest blur; each counts if its own blur reaches this pixel. Taps behind this
  // pixel can't blur more than twice it, so a sharp subject keeps its edge over a blurred background.
  fragmentShader: /* glsl */ `
    uniform sampler2D tColor, tDepth;
    uniform float cameraNear, cameraFar, ortho, span, focus, blurNear, blurFar, radius;
    uniform vec2 resolution;
    varying vec2 vUv;
    ${IGN}

    float distanceAt( vec2 uv ) {
      float d = texture2D( tDepth, uv ).x;
      if ( ortho > 0.5 ) return cameraNear + d * ( cameraFar - cameraNear );
      return ( cameraNear * cameraFar ) / ( cameraFar - ( cameraFar - cameraNear ) * d );
    }
    float coc( float z ) {
      float c = ortho > 0.5 ? ( z - focus ) / max( span, 1e-6 ) : ( z - focus ) * focus / ( max( z, 1e-6 ) * max( span, 1e-6 ) );
      return ( c > 0.0 ? min( c, 1.0 ) * blurFar : min( -c, 1.0 ) * blurNear ) * radius;
    }

    void main() {
      vec4 acc = texture2D( tColor, vUv );
      float cz = distanceAt( vUv );
      float cs = coc( cz );
      float total = 1.0;
      float turn = vwIgn( gl_FragCoord.xy ) * 6.2831853;
      for ( int i = 0; i < TAPS; i++ ) {
        float fi = float( i ) + 0.5;
        float r = sqrt( fi / float( TAPS ) ) * radius;
        float a = fi * 2.39996323 + turn;
        vec2 uv = vUv + vec2( cos( a ), sin( a ) ) * r / resolution;
        vec4 sc = texture2D( tColor, uv );
        float sz = distanceAt( uv );
        float ss = coc( sz );
        if ( sz > cz ) ss = clamp( ss, 0.0, cs * 2.0 );
        float m = smoothstep( r - 0.5, r + 0.5, ss );
        acc += mix( acc / total, sc, m );
        total += 1.0;
      }
      gl_FragColor = acc / total;
    }`,
});

const SsrShader = (steps) => ({
  name: 'ViewerReflectionsTrace',
  defines: { STEPS: steps },
  uniforms: {
    tColor: { value: null },
    tDepth: { value: null },
    proj: { value: null },
    projInv: { value: null },
    resolution: { value: null },
    ortho: { value: 0 },
    maxDistance: { value: 1 },
    thickness: { value: 0.05 },
  },
  vertexShader: VERTEX,
  // Screen-space reflections: the surface's position and normal from the depth (no extra render of the
  // scene), a march along the reflected ray in view space, a short refine on a hit, then the colour
  // there, weighted by Fresnel (Schlick, F0 = 0.04: most surfaces reflect little head-on and a lot at a
  // grazing angle). The materials' roughness isn't read: every surface reflects alike.
  fragmentShader: /* glsl */ `
    uniform sampler2D tColor, tDepth;
    uniform mat4 proj, projInv;
    uniform vec2 resolution;
    uniform float ortho, maxDistance, thickness;
    varying vec2 vUv;
    ${IGN}

    vec3 viewAt( vec2 uv ) {
      float d = texture2D( tDepth, uv ).x;
      vec4 p = projInv * vec4( uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0 );
      return p.xyz / p.w;
    }
    vec2 screenOf( vec3 p ) {
      vec4 c = proj * vec4( p, 1.0 );
      return c.xy / c.w * 0.5 + 0.5;
    }

    void main() {
      float d = texture2D( tDepth, vUv ).x;
      if ( d >= 0.99999 ) { gl_FragColor = vec4( 0.0 ); return; }
      vec3 p = viewAt( vUv );
      vec2 tx = 1.0 / resolution;
      vec3 pr = viewAt( vUv + vec2( tx.x, 0.0 ) ), pl = viewAt( vUv - vec2( tx.x, 0.0 ) );
      vec3 pu = viewAt( vUv + vec2( 0.0, tx.y ) ), pd = viewAt( vUv - vec2( 0.0, tx.y ) );
      // On each axis, the neighbour on the same surface (the smaller step in depth), so edges stay clean.
      vec3 dx = abs( pr.z - p.z ) < abs( p.z - pl.z ) ? pr - p : p - pl;
      vec3 dy = abs( pu.z - p.z ) < abs( p.z - pd.z ) ? pu - p : p - pd;
      vec3 n = normalize( cross( dx, dy ) );
      vec3 v = ortho > 0.5 ? vec3( 0.0, 0.0, -1.0 ) : normalize( p );
      if ( dot( n, v ) > 0.0 ) n = -n;
      vec3 r = reflect( v, n );
      float fresnel = 0.04 + 0.96 * pow( 1.0 - clamp( dot( -v, n ), 0.0, 1.0 ), 5.0 );
      float stepLength = maxDistance / float( STEPS );
      float jitter = vwIgn( gl_FragCoord.xy );
      vec3 origin = p + n * thickness * 0.25;
      vec3 before = origin;
      vec2 hit = vec2( -1.0 );
      float travelled = 0.0;
      for ( int i = 1; i <= STEPS; i++ ) {
        vec3 s = origin + r * stepLength * ( float( i ) - jitter );
        vec2 uv = screenOf( s );
        if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) break;
        float gap = viewAt( uv ).z - s.z; // > 0: the ray is behind the surface there
        if ( gap > 0.0 && gap < thickness ) {
          vec3 a = before;
          vec3 b = s;
          for ( int k = 0; k < 4; k++ ) {
            vec3 m = 0.5 * ( a + b );
            float g = viewAt( screenOf( m ) ).z - m.z;
            if ( g > 0.0 ) b = m; else a = m;
          }
          hit = screenOf( b );
          travelled = float( i ) / float( STEPS );
          break;
        }
        before = s;
      }
      if ( hit.x < 0.0 ) { gl_FragColor = vec4( 0.0 ); return; }
      vec4 colour = texture2D( tColor, hit );
      float edge = smoothstep( 0.0, 0.08, min( min( hit.x, 1.0 - hit.x ), min( hit.y, 1.0 - hit.y ) ) );
      float fade = edge * ( 1.0 - travelled * travelled ) * ( 1.0 - smoothstep( -0.1, 0.4, r.z ) );
      gl_FragColor = vec4( colour.rgb * fresnel * fade, 1.0 );
    }`,
});

const SsrCompositeShader = {
  name: 'ViewerReflectionsComposite',
  uniforms: { tColor: { value: null }, tReflect: { value: null }, intensity: { value: 1 } },
  vertexShader: VERTEX,
  // Added over the image, only where the model covers it (premultiplied: times its coverage), so the
  // half-resolution reflections never bleed onto the background at the silhouette.
  fragmentShader: /* glsl */ `
    uniform sampler2D tColor, tReflect;
    uniform float intensity;
    varying vec2 vUv;
    void main() {
      vec4 c = texture2D( tColor, vUv );
      gl_FragColor = vec4( c.rgb + texture2D( tReflect, vUv ).rgb * intensity * clamp( c.a, 0.0, 1.0 ), c.a );
    }`,
};

const CopyShader = {
  name: 'ViewerCopy',
  uniforms: { tDiffuse: { value: null } },
  vertexShader: VERTEX,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    varying vec2 vUv;
    void main() { gl_FragColor = texture2D( tDiffuse, vUv ); }`,
};

// ---- passes ------------------------------------------------------------------------------------------

/**
 * The pass classes, made with the three.js the viewer runs (and in tests, Node's). Every material
 * leaves depth alone (depthTest and depthWrite off): the scene's depth texture is read by later passes.
 */
export function createEffectPasses({ THREE, Pass, FullScreenQuad }) {
  const material = (shader) =>
    new THREE.ShaderMaterial({
      name: shader.name,
      defines: { ...(shader.defines ?? {}) },
      uniforms: THREE.UniformsUtils.clone(shader.uniforms),
      vertexShader: shader.vertexShader,
      fragmentShader: shader.fragmentShader,
      depthTest: false,
      depthWrite: false,
    });

  /**
   * The finish, as a ShaderPass would run it, with its uniforms' objects made once (no allocation when
   * they change per frame).
   */
  class FinishPass extends Pass {
    constructor() {
      super();
      this.material = material(FinishShader);
      this.uniforms = this.material.uniforms;
      this.uniforms.texel.value = new THREE.Vector2(1, 1);
      this.uniforms.background.value = new THREE.Color();
      this.uniforms.rect.value = new THREE.Vector4(0, 0, 1, 1);
      for (const key of ['balanceLow', 'balanceMid', 'balanceHigh']) this.uniforms[key].value = new THREE.Vector3();
      this.quad = new FullScreenQuad(this.material);
    }

    render(renderer, writeBuffer, readBuffer) {
      this.uniforms.tDiffuse.value = readBuffer.texture;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      if (this.clear) renderer.clear();
      this.quad.render(renderer);
    }

    dispose() {
      this.material.dispose();
      this.quad.dispose();
    }
  }

  /**
   * The views' drawing goes into a target of its own with a depth texture, then is copied into the
   * composer's buffer: the depth stays apart from the buffers the passes write, so a pass can read it
   * while it draws (a texture can't be read and drawn into at once).
   */
  class DepthTarget {
    constructor() {
      this.depthTexture = new THREE.DepthTexture(1, 1);
      this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthTexture: this.depthTexture });
      this.target.texture.name = 'Viewer.scene';
      this.copy = material(CopyShader);
      this.quad = new FullScreenQuad(this.copy);
    }

    setSize(width, height) {
      this.target.setSize(Math.max(1, width), Math.max(1, height));
    }

    /** Copies the colour into `target` (the composer's read buffer). */
    copyTo(renderer, target) {
      this.copy.uniforms.tDiffuse.value = this.target.texture;
      renderer.setRenderTarget(target);
      this.quad.render(renderer);
    }

    dispose() {
      this.target.dispose();
      this.depthTexture.dispose();
      this.copy.dispose();
      this.quad.dispose();
    }
  }

  class DepthOfFieldPass extends Pass {
    constructor({ taps = QUALITY.normal.dofTaps } = {}) {
      super();
      this.material = material(DofShader(taps));
      this.uniforms = this.material.uniforms;
      this.uniforms.resolution.value = new THREE.Vector2(1, 1);
      this.quad = new FullScreenQuad(this.material);
      this.depth = null; // the scene's DepthTexture
    }

    setSize(width, height) {
      this.uniforms.resolution.value.set(Math.max(1, width), Math.max(1, height));
    }

    render(renderer, writeBuffer, readBuffer) {
      this.uniforms.tColor.value = readBuffer.texture;
      this.uniforms.tDepth.value = this.depth;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this.quad.render(renderer);
    }

    dispose() {
      this.material.dispose();
      this.quad.dispose();
    }
  }

  /** Reflections, traced at half resolution and added over the image at full. */
  class ReflectionsPass extends Pass {
    constructor({ steps = QUALITY.normal.ssrSteps, scale = 0.5 } = {}) {
      super();
      this.scale = scale;
      this.trace = material(SsrShader(steps));
      this.trace.uniforms.resolution.value = new THREE.Vector2(1, 1);
      this.composite = material(SsrCompositeShader);
      this.target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, depthBuffer: false });
      this.target.texture.name = 'Viewer.reflections';
      this.quad = new FullScreenQuad(this.trace);
      this.depth = null;
      this.uniforms = this.trace.uniforms;
    }

    setSize(width, height) {
      this.trace.uniforms.resolution.value.set(Math.max(1, width), Math.max(1, height));
      this.target.setSize(Math.max(1, Math.round(width * this.scale)), Math.max(1, Math.round(height * this.scale)));
    }

    render(renderer, writeBuffer, readBuffer) {
      const t = this.trace.uniforms;
      t.tColor.value = readBuffer.texture;
      t.tDepth.value = this.depth;
      const clearColor = renderer.getClearColor(this.clearColor ?? (this.clearColor = new THREE.Color()));
      const clearAlpha = renderer.getClearAlpha();
      renderer.setRenderTarget(this.target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear();
      this.quad.material = this.trace;
      this.quad.render(renderer);
      renderer.setClearColor(clearColor, clearAlpha);
      this.composite.uniforms.tColor.value = readBuffer.texture;
      this.composite.uniforms.tReflect.value = this.target.texture;
      renderer.setRenderTarget(this.renderToScreen ? null : writeBuffer);
      this.quad.material = this.composite;
      this.quad.render(renderer);
    }

    dispose() {
      this.trace.dispose();
      this.composite.dispose();
      this.target.dispose();
      this.quad.dispose();
    }
  }

  return { FinishPass, DepthTarget, DepthOfFieldPass, ReflectionsPass };
}

/**
 * Points a finish pass's uniforms at a look. `u` is the pass's uniforms; `stage` the pane's clear
 * ([THREE.Color linear, alpha]); `reach` how far sharpening reaches, in buffer pixels; `grainSeed` the
 * grain's pattern; `grainScale` its size in buffer pixels; `viewport` the pane's rectangle [x, y, w, h]
 * in the units of width and height (side by side, half the image), where the vignette and the
 * aberration centre. No allocation: this runs per frame.
 */
export function setFinishUniforms(u, s, { needs, width, height, reach = 1, stage, grainSeed = 0, grainScale = 1, viewport = null }) {
  u.texel.value.set(reach / width, reach / height);
  if (u.rect?.value) {
    if (viewport) u.rect.value.set(viewport[0] / width, viewport[1] / height, Math.max(1e-6, viewport[2] / width), Math.max(1e-6, viewport[3] / height));
    else u.rect.value.set(0, 0, 1, 1);
  }
  u.sharpen.value = s.sharpen;
  u.saturation.value = s.saturation;
  u.contrast.value = s.contrast;
  u.brightness.value = s.brightness;
  u.vignette.value = s.vignette ? s.vignetteAmount : 0;
  u.hardness.value = s.vignetteHardness;
  const balance = needs.balance;
  const set = (v, a) => (balance && a ? v.set(a[0], a[1], a[2]) : v.set(0, 0, 0));
  set(u.balanceLow.value, s.balanceShadows);
  set(u.balanceMid.value, s.balanceMidtones);
  set(u.balanceHigh.value, s.balanceHighlights);
  u.chromatic.value = needs.chromatic ? s.chromaticAmount : 0;
  u.grain.value = needs.grain ? s.grainAmount : 0;
  u.grainSeed.value = grainSeed;
  u.grainScale.value = grainScale;
  if (stage) {
    // The stage colour, as display (sRGB) values: the finish works after tone mapping.
    u.background.value.copy(stage[0]).convertLinearToSRGB();
    u.backgroundAlpha.value = stage[1];
  }
}

// ---- the Look panel's controls ---------------------------------------------------------------------
//
// `ui` is the Look panel's kit (see lookPanel in web/viewer.js): h, icon, keyRange, toggle, switchEl,
// range, resetButton, mark, cur (the target's look now), start (what each control resets to), put
// (setLook). Controls are built the same way as the panel's others, so they follow the target pane and
// carry the "From Sketchfab" marks.

const percent = (v) => `${Math.round(v * 100)}%`;

/** Depth of field, reflections, grain and chromatic aberration, for the Effects section. */
export function effectControls(ui, { s, needs, heavy, focusing, onFocusPick, focusInfo }) {
  const { h, keyRange, toggle, switchEl, mark, put, start, cur } = ui;
  const out = [];
  // Depth of field.
  out.push(toggle('Depth of field', 'dof', 'Sharp where you focus, blurred before and behind', true));
  if (s.dof) {
    const info = focusInfo();
    out.push(
      h(
        'div',
        { class: 'vw-field vw-focus' },
        h('div', { class: 'vw-field-head' }, h('span', {}, 'Focus', mark('dofFocus')), h('span', { class: 'vw-field-end' }, ui.resetButton('focus', ui.same(cur().dofFocus, start.dofFocus), () => (put({ dofFocus: start.dofFocus }), ui.rerender())))),
        h('p', { class: 'vw-muted', text: info.text }),
        h(
          'div',
          { class: 'vw-row-buttons' },
          h('button', { type: 'button', class: 'btn', 'aria-pressed': String(focusing), title: 'Then click the model where it should be sharp (Esc to stop)', onclick: onFocusPick }, focusing ? 'Click the model…' : 'Click to focus'),
          h('button', { type: 'button', class: 'btn btn-text', text: 'Focus on the centre', disabled: cur().dofFocus == null, onclick: () => (put({ dofFocus: null }), ui.rerender()) }),
        ),
      ),
      ui.range({
        label: 'Focus distance',
        min: info.min,
        max: info.max,
        step: info.step,
        get: () => info.distance(),
        put: (v) => put({ dofFocus: info.pointAt(v) }),
        base: info.baseDistance,
        format: info.format,
        key: 'dofFocus',
      }),
      keyRange('dofAperture', 'Aperture', 0, 1, 0.01, percent),
      keyRange('dofBlurNear', 'Blur in front', 0, 1, 0.01, percent),
      keyRange('dofBlurFar', 'Blur behind', 0, 1, 0.01, percent),
    );
    if (heavy) out.push(h('p', { class: 'vw-muted', text: 'A heavy model: depth of field takes fewer samples to keep it smooth.' }));
  }
  // Reflections.
  out.push(toggle('Reflections (SSR)', 'ssr', needs.reasons.ssr ?? 'What is on screen, mirrored in the surfaces', true));
  if (s.ssr) {
    out.push(keyRange('ssrIntensity', 'Strength', 0, 1, 0.01, percent));
    out.push(h('p', { class: 'vw-muted', text: 'Only what is on screen can be reflected; every surface reflects alike, whatever its roughness.' }));
  }
  // Grain.
  out.push(toggle('Film grain', 'grain', 'Fine noise over the image', true));
  if (s.grain) {
    out.push(keyRange('grainAmount', 'Amount', 0, 1, 0.01, percent));
    out.push(
      switchEl({
        label: 'Animated',
        hint: ui.reducedMotion() ? 'Held still: your system asks for less motion' : 'Changes 24 times a second; keeps the view drawing',
        get: () => cur().grainAnimated,
        put: (v) => put({ grainAnimated: v }),
        marked: mark('grainAnimated'),
      }),
    );
  }
  // Chromatic aberration.
  out.push(toggle('Chromatic aberration', 'chromatic', 'Colour fringes toward the corners, as through a lens', true));
  if (s.chromatic) out.push(keyRange('chromaticAmount', 'Amount', 0, 1, 0.01, percent));
  return out;
}

const BALANCE_RANGES = [
  { id: 'shadows', key: 'balanceShadows', label: 'Shadows' },
  { id: 'midtones', key: 'balanceMidtones', label: 'Midtones' },
  { id: 'highlights', key: 'balanceHighlights', label: 'Highlights' },
];
const BALANCE_AXES = [
  ['Cyan', 'Red'],
  ['Magenta', 'Green'],
  ['Yellow', 'Blue'],
];

/** Colour balance, for the Colour section: shadows, midtones and highlights, each shifted in R, G and B. */
export function balanceControls(ui, { s, range: picked = 'midtones', onRange }) {
  const { h, toggle, put, start, cur, mark } = ui;
  const out = [toggle('Colour balance', 'colorBalance', 'Tint the shadows, midtones and highlights apart', true)];
  if (!s.colorBalance) return out;
  const which = BALANCE_RANGES.find((r) => r.id === picked) ?? BALANCE_RANGES[1];
  out.push(
    h(
      'div',
      { class: 'vw-seg vw-seg-fill', role: 'group', 'aria-label': 'Range of tones' },
      BALANCE_RANGES.map((r) => h('button', { type: 'button', 'aria-pressed': String(r === which), onclick: () => onRange(r.id) }, r.label, mark(r.key))),
    ),
  );
  const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}`;
  BALANCE_AXES.forEach(([from, to], i) => {
    out.push(
      ui.range({
        label: `${which.label}: ${from} to ${to}`,
        min: -1,
        max: 1,
        step: 0.01,
        get: () => (cur()[which.key] ?? [0, 0, 0])[i],
        put: (v) => put({ [which.key]: (cur()[which.key] ?? [0, 0, 0]).map((c, j) => (j === i ? v : c)) }),
        base: (start[which.key] ?? [0, 0, 0])[i],
        format: signed,
        key: which.key,
      }),
    );
  });
  return out;
}
