// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Christopher Price
// Ways into the 3D viewer from the Move and Library tabs. Small on purpose: the viewer and three.js
// (web/viewer.js, /vendor/three) load only when someone opens a model.

const CUBE = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M8 1.75 13.5 4.9v6.2L8 14.25 2.5 11.1V4.9z M2.5 4.9 8 8l5.5-3.1M8 8v6.25" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/></svg>';
const COMPARE = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><rect x="2" y="3" width="12" height="10" rx="1.5" stroke="currentColor" stroke-width="1.4"/><path d="M8 1.5v13" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>';

function button({ icon, label, className, onClick }) {
  const el = document.createElement('button');
  el.type = 'button';
  el.className = className;
  el.setAttribute('aria-label', label);
  el.title = label;
  el.innerHTML = icon;
  el.addEventListener('click', (event) => {
    // These sit inside cards that are themselves clickable (a label, a thumbnail that opens the drawer).
    event.preventDefault();
    event.stopPropagation();
    onClick(event);
  });
  return el;
}

/** A round icon button for a card's thumbnail. kind: 'view' · 'compare'. */
export function thumbButton(kind, label, onClick) {
  return button({ icon: kind === 'compare' ? COMPARE : CUBE, label, className: `v3d-thumb-btn v3d-${kind}`, onClick });
}

/** A text button with the cube icon, for rows (a version in the drawer). */
export function textButton(text, onClick, { compare = false } = {}) {
  const el = button({ icon: compare ? COMPARE : CUBE, label: text, className: 'btn v3d-text-btn', onClick });
  el.removeAttribute('title');
  el.append(text);
  return el;
}

let loading = null;
/**
 * Opens the viewer. The module loads once; if that takes a moment the trigger says so after 300 ms.
 * `event.detail === 0` means the keyboard opened it, and keyboard-opened UI appears without a fade.
 */
export async function open3d(options, event) {
  const trigger = event?.currentTarget ?? document.activeElement;
  const instant = event?.detail === 0;
  let busy = null;
  const timer = setTimeout(() => {
    busy = performance.now();
    trigger?.setAttribute('aria-busy', 'true');
  }, 300);
  try {
    loading ??= import('/viewer.js');
    const { openViewer } = await loading;
    if (busy) await new Promise((r) => setTimeout(r, Math.max(0, 500 - (performance.now() - busy))));
    return openViewer({ ...options, returnFocus: trigger, instant });
  } catch (error) {
    loading = null;
    notice(`The 3D viewer couldn’t start: ${error.message}. If three.js is missing, run npm install in the app folder and start the app again.`);
  } finally {
    clearTimeout(timer);
    trigger?.removeAttribute('aria-busy');
  }
}

function notice(text) {
  const el = document.createElement('div');
  el.className = 'v3d-notice';
  el.setAttribute('role', 'alert');
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 8000);
}

// ---- what a model can be viewed as ----------------------------------------------------------------

/**
 * A Sketchfab model on the Move tab: its original (from this computer when it's there) and, once
 * moved, its copy in lepoly.
 */
export function moveSources(model, item) {
  const sources = [];
  const entry = model.migrated;
  const landed = item && (item.stage === 'done' || item.stage === 'skipped');
  const assetId = (landed && item.assetId) || entry?.assetId;
  if (model.available || entry) {
    sources.push({
      id: 'sketchfab',
      label: 'Sketchfab original',
      detail: entry?.heldBack ? 'Full quality, kept on this computer' : 'From this computer if it’s already downloaded',
      url: `/api/view/sketchfab/${model.uid}`,
      // The model's Sketchfab viewer settings, so this side looks as it does on Sketchfab.
      scene: `/api/view/sketchfab/${model.uid}/scene`,
    });
  }
  if (assetId) {
    const optimized = entry?.quality === 'optimized' && !entry?.upgradedAt;
    sources.push({ id: 'lepoly', label: optimized ? 'In lepoly, optimized' : 'In lepoly', detail: 'The current version', url: `/api/view/lepoly/${assetId}/current` });
  }
  return sources;
}

/** Whether a Move-tab model is in lepoly yet, so both sides can be compared. */
export function inLepoly(model, item) {
  return moveSources(model, item).length > 1;
}

/** A lepoly asset's versions, newest first, as viewer sources. */
export function versionSources(asset, versions) {
  return [...versions]
    .sort((a, b) => b.number - a.number)
    .map((v) => ({
      id: v.id,
      label: `${v.status === 'draft' ? 'Draft' : `Version ${v.number}`}${v.current ? ' · current' : ''}`,
      detail: v.stats?.triangles != null ? `${v.stats.triangles.toLocaleString()} triangles` : null,
      url: `/api/view/lepoly/${asset.id}/${v.id}`,
    }));
}
