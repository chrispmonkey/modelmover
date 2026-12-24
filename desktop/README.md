# Model Mover desktop app

Electron shell around Model Mover's engine (`../src`): the engine runs in the main process, its pages
show in a locked-down window, and nobody needs a terminal. Users: see "Desktop app" in the
[main README](../README.md).

## Develop

```sh
cd desktop
npm ci               # Electron, electron-builder, and what the app ships (three, glTF Transform, sharp…)
(cd .. && npm ci)    # the engine's own dependencies: development runs ../src, which loads them from there
npm start            # electron . — uses ../src directly
npm test             # unit tests: window hardening, menu, packaging config, engine start-up
MODELMOVER_STATE_DIR=/tmp/mm-smoke MODELMOVER_NO_KEYCHAIN=1 npm run smoke
                     # electron . --smoke: starts, loads the app, checks from inside the window
                     # (/api/session 200, no Node.js in the page, CSP, blocked navigation…), quits
```

`--smoke-shot=<file.png>` also saves a picture of the window. `MODELMOVER_DESKTOP_PORT` asks for a
port (the first free from it) instead of one the system picks.

## Build

```sh
npm run pack:mac-local   # unsigned (ad-hoc) universal .dmg to try locally; hardened runtime off
npm run dist:mac         # release: universal .dmg + .zip, hardened runtime, signed and notarized
npm run dist:win         # NSIS installer (x64, arm64)
npm run dist:linux       # AppImage + .deb (x64, arm64)
```

Each build first copies the engine into `engine/` (`npm run sync-engine`), which is packed into the
app's ASAR archive. Signing and notarization read their credentials from the environment only; see
the comment at the top of `electron-builder.config.cjs`. `npm run icons` remakes the icons from
`build/icon.svg` and `build/tray*.svg` (macOS, needs `iconutil`).

## What is in the package

The engine (`engine/`) and the production dependencies in `package.json`, at the versions the root
`package-lock.json` locks (`test/package.test.js` checks that). sharp is native code, one npm package
per system, with libvips beside it on macOS and Linux: `scripts/native-deps.mjs` fetches the ones the
build's target needs, at the lockfile's checksums (a universal Mac app carries both), and they sit
outside the ASAR archive.

A build checks itself (`scripts/build-hooks.cjs`):

1. After packing, every code and data file of every production package and of the engine must be in the
   package (`scripts/verify-package.mjs`). electron-builder drops some files without saying.
2. Before an installer is made, the packaged app runs its smoke test, for each architecture this
   machine can run (both on an Apple Silicon Mac with Rosetta). It opens a window, optimizes a
   textured model, opens it and Meshopt, Draco and KTX2 models in the viewer, and loads the lighting,
   every page script and every help page. A build for another system says the test did not run.
   `MODELMOVER_SKIP_SMOKE=1` skips it (a Linux build machine needs a display, e.g. `xvfb-run`).

The smoke test runs for signed builds (ad-hoc included) and for any build that makes an installer; a
`--dir` build with signing off gets only check 1. Licences of everything shipped are generated into
the app's `Resources/licenses/`.

## Security

- Window: `contextIsolation`, `sandbox` (and `app.enableSandbox()`), no `nodeIntegration`, no
  preload, no `<webview>`, devtools only in development. A separate session (`persist:modelmover`).
- The session secret is made in the main process, passed to the engine, and set as an HttpOnly,
  SameSite=Strict cookie in that session: never in a URL, a terminal or a file.
- CSP: the engine's on every page (a strict fallback is added to any app page without one).
- Navigation and `window.open` stay on the app's origin; http(s) links elsewhere open in the system
  browser (`shell.openExternal`, after checking the scheme, no credentials, not a local server);
  everything else is dropped. Requests: the app's origin and https images only.
- Permissions: only full screen and clipboard writes, for the app's origin.
- The setup page (`/welcome`) reaches the app through `/api/desktop` on the engine, behind the same
  session cookie and origin checks as the rest: a fixed list of actions (`lib/setup.js`), no preload
  and no IPC.
- Fuses: RunAsNode, NODE_OPTIONS and --inspect off; app only from ASAR, with integrity validation;
  cookie encryption off (see below).
- Cookie encryption is off so that macOS keeps no `Model Mover Safe Storage` keychain item and never
  asks about it. The cost: cookies the window writes to disk are not encrypted. The app's own cookie,
  the session secret, is never written to disk (the smoke test checks that); what could be is a
  cookie set by an https thumbnail host. Platform keys are unaffected: they are not cookies.
- Updates: electron-updater from GitHub Releases, in packaged builds only (`MODELMOVER_NO_UPDATE=1`
  turns them off). Downloads are checked against the release's SHA-512, and the code signature
  (Squirrel.Mac on macOS; the publisher name on Windows).
