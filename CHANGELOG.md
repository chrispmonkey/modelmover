# Changelog

## Unreleased

### Added
- **Desktop app: a setup page before any question.** The first start says what your system may ask about, why, and whether you need it, with a button for each thing that makes it ask: a test notification, Phone remote, and (on a Mac) looking in Downloads, Desktop and Documents for records from an older command-line version. Nothing is turned on until you press its button. Skip it, or come back from **Help → Permissions and Setup…**. [Help](docs/help/desktop-permissions.md).
- **Desktop app: open source licences.** **Help → Open Source Licences** opens the licences of everything the app ships, with libvips' (LGPL) source and how to replace it.

### Fixed
- **Desktop app: optimizing works.** The optimizer (glTF Transform, meshoptimizer and sharp with libvips, for each system the app is built for) is now inside the app; **Optimized now, full quality later** used to ask you to run `npm install`. No message asks desktop users to use npm any more.
- **3D viewer: models with KTX2 (Basis) textures load**, in the browser and the desktop app. The page's security policy refused the texture decoder, and the model stayed on "decoding" for ever.
- **Desktop builds check themselves.** A build fails when a file the app may load is missing from the package, and the packaged app is made to optimize a model, open Draco, Meshopt and KTX2 models in the viewer, and serve every page before an installer is made of it.

### Changed
- **Desktop app: no more "Model Mover Safe Storage" keychain question.** Cookie encryption is off, so the app no longer keeps that keychain item. The only cookie of its own is the session secret, which is never written to disk.
- **Desktop app on a Mac: Downloads, Desktop and Documents are left alone at start**, so macOS doesn't ask about them out of nowhere. Records already brought in are kept; to search those folders for older ones, use the setup page.
- **Desktop app: the "update is ready" notification waits** until the setup page has been finished or skipped.

## 1.2.0

- **Viewer: no flicker while resizing.** The 3D stage is redrawn in the same frame the window changes size.

### Added
- **Every wait shows.** Screens that read from a platform now hold placeholders shaped like what is coming (the check before anything moves, the catalog, the setup, the lepoly library and a model's page, the help, Phone remote), buttons show a spinner while they work, and long writes in the library say how far they are ("Deleting 2 of 3"). A read that fails, or takes more than 15 seconds, offers **Try again**. Placeholders appear only after 300 ms, stop moving with reduced motion, and are announced to screen readers. The library no longer says "No libraries yet" while it is still reading them.
- **Viewer: read saved looks again.** `reloadSavedLooks()` reads your default look, the model's changes and each pane's changes over its own settings again, for an embedder with two views of one model (the phone app's model page after its full-screen viewer). Nothing changes on the desktop.
- **Phone remote: Sketchfab settings in 3D.** The phone can draw a Sketchfab original the way the computer's viewer does, with the model's Sketchfab viewer settings (camera, light, effects, colour, background, material changes). A model's `viewable` files now carry `scene`, the path of that look for the Sketchfab original (`null` for the others); `GET /v1/model/scene` answers it in the viewer's scene format, `modelmover/scene@1`, turned on the computer by the same converter, with the computer's reasons when there is none. The computer reads Sketchfab once per model per 10 minutes for its own viewer and the phone alike. No key, link or Sketchfab id reaches the phone, and a scene is capped at 256 KiB. `GET /v1/env` sends the viewer's three photographed lighting environments by name (4 MB cap). Both optional, so older phones and computers still talk.
- **Phone remote: progress for files lepoly stored compressed.** A lepoly file that arrives decoded (so is sent without `Content-Length`) now carries `X-Expected-Bytes`, the size lepoly listed, as zipped originals already did when the zip states it, so the phone's 3D view can show how far along it is.
- **Phone remote: the route up front.** The app now keeps the routes used lately (account ids only, five at most, in `recent-routes.json` in its state folder), so a phone's route picker offers the same recent routes; `GET /v1/accounts` lists them (`recentRoutes`). `GET /v1/status` says which account each side uses (`pair.accounts`) and the Route step's line about what the route does (`pair.summary`, "A copy, not a move: …"). All optional, so older phones and computers still talk.
- **Desktop app** (`desktop/`, Electron): Model Mover in its own window for macOS (universal `.dmg`), Windows (installer) and Linux (AppImage, `.deb`), with no terminal and no link to open. The engine runs inside the app; its window is signed in directly, the session secret never shown in an address bar, a terminal or a file. One window at a time (starting it again brings it forward). Closing it while models are copied asks, and can keep copying from the menu bar or tray until the copy ends. File → Open Export Folder and Open Records Folder, Help, About, Check for Updates. It shares the keychain items and records with the command line, follows the system's light or dark mode, and updates itself from GitHub Releases. Locked down: sandboxed page with no Node.js, a strict content policy, links elsewhere opened in your browser, permissions refused, Electron fuses set. Not yet released: signing and notarization need the publisher's certificates.
- **One app per user.** `modelmover` started while the app already runs opens that one instead of starting a second copy on the next port; `--new` starts another anyway. The running app notes its port and secret in `running.json` in the per-user Model Mover folder, readable only by you, and removes it when it stops; a file left by a crash is ignored.
- **Paste your link.** The page that asks for the terminal's link now has an **Or paste your link** field that takes the whole link or just the token. What you paste is hidden and never shown back.
- Ready for npm and Homebrew: `package.json` has the homepage, issues and public-access fields, and `packaging/homebrew/modelmover.rb` is a formula template (nothing published yet).
- **Phone remote.** Watch and control copies from your phone while it's on the same Wi-Fi: see the platforms (by name), the catalog and live progress, and start, pause, resume or stop a copy. Off until you turn it on (Accounts → Phone remote, `modelmover --remote` or `modelmover remote on`). Pair by scanning a QR code (works once, for two minutes); each phone is listed and can be removed, which cuts it off at once. Keys never leave the computer, and the phone can't change settings, keys or the export folder. From a terminal: `modelmover remote status|on|off|pair|devices|revoke`. AI assistants (MCP) get `list_phone_remotes` and `revoke_phone_remote`, never pairing. The protocol, `modelmover-remote/1`, with JSON Schemas for every message and an end-to-end envelope for a future relay, is in `docs/remote-protocol.md`. [Help](docs/help/phone-remote.md).
- **Phone remote: model pages and 3D.** The phone can open a model from the catalog (`GET /v1/model`): its description, author credit, dates, face and vertex counts, license, tags, categories, collections, files and sizes, thumbnails, and its copy's status with a link to it (its lepoly page). It can view it in 3D: the files the app's viewer opens (the original, the full-quality or optimized file, the copy, the version in lepoly), streamed with byte ranges, `ETag` and a 200 MB cap (`GET /v1/model/file`), and its thumbnail (`GET /v1/model/thumbnail`, 10 MB cap). The phone never starts a Sketchfab download: an original opens once it is on the computer. Also **Verify** from the phone (`POST /v1/copy/verify`), and each item of a copy now carries the link to its copy. [Help](docs/help/phone-remote.md).
- **Phone remote: the rest of the run panel, the Beta option, and accounts.** From the phone: a practice run (`POST /v1/copy/practice`), retry failed, choose other models (`/v1/copy/retry`, `/v1/copy/reset`), what's already there and its **Same model** / **Not the same** (`/v1/destination/check`, `/match`), each side's limits and lepoly's plan (`GET /v1/plan`), the app's help (`GET /v1/help`), the Beta "make them downloadable just for this copy" option (off by default, with the app's own words and confirmation: `GET /v1/window`, `POST /v1/window/plan`) and **Switch them back now** (`POST /v1/window/restore`). A phone you allow in **Accounts → Phone remote → Can change accounts** (it can ask; off until you turn it on, off again any time) can list accounts, add, change, test and forget them, choose which account each side uses, swap and disconnect (`/v1/accounts/*`, 10 changes a minute). Keys go from the phone to this computer only, over the pinned TLS and optionally sealed with the pairing's envelope key; folders on this computer are chosen on the computer only. Catalog models say whether the Beta option could switch them (`switchable`) and whether a thumbnail can be fetched (`hasThumbnail`, local ones included); both are optional, so older phones and computers still talk. Still never from a phone: publishing, deleting, Send full quality, library edits, CSV exports.
- **Already copied is remembered, and found.** The records of what was copied now live in one place per user (`~/Library/Application Support/Model Mover/records` on a Mac, `%APPDATA%\Model Mover\records` on Windows, `~/.local/state/modelmover/records` on Linux; `MODELMOVER_STATE_DIR` moves it), keyed by source account, destination account and library, with no keys. They used to sit in the export folder next to wherever the app was started, so starting it from another folder, or with another `--out`, began from nothing. Records found in old export folders (where the app was started, your home, Downloads, Desktop, Documents) are brought in once. The app, the command line and the MCP server share them, so what one copied the others skip.
- **Looks at the destination.** When the catalog opens the app lists the destination ("Checking what's already in lepoly…", stoppable, kept for ten minutes, **Re-check**). A copy that names its source (the *Imported from* footer, a lepoly version note, a folder's `model.json`, echo3D's metadata) is **Already in**; one with the same name, and the same size within 5 % where both are known, is **Probably in**, with the copy's name and link. Both start unchecked, have their own filter, and can be confirmed (**Same model**) or dismissed (**Not the same**, remembered). The command line's practice run and copy say the same and leave them out unless `--copy-again` (`--no-check` skips the look); MCP's `list_models` (with `to`), `plan_copy` and `start_copy` report `copied` with the destination's id, and take `copy_again`.
- The record of models made downloadable for a moment (`download-window.json`) moved to the same per-user folder, so a crash is switched back whatever folder or `--out` the next start uses. A journal an earlier version left in an export folder is adopted at start-up (once, and again only if it changes), one entry per model; each entry names its Sketchfab account and only that account switches it back. `sketchfab-changes.csv`/`.json` are still written to the export folder.
- **Models with no download** no longer vanishes when none can be switched. If every Sketchfab model with downloads off is private, a draft or for sale in the Store, the settings panel says so, with how many of each, how to make them copyable, and **Re-check Sketchfab**. Beside the option, it names the models it leaves out the same way.
- Copies to echo3D now carry `sourceProvider`, `sourceId` and `sourceUrl` metadata keys, so they can be recognized later.
- **Beta: Make them downloadable just for this copy, then switch back.** Copies from Sketchfab can include your models whose downloads are off (on a Basic plan, Sketchfab won't hand out their files otherwise). Each selected model is made downloadable just before its own download and switched back right after, one at a time, then read again to check. The app shows how long each was downloadable and ends with "N switched back, 0 left downloadable". Off by default and asked for each copy, with a confirmation that names the count: the app's checkbox, `--temporarily-downloadable` on the command line, `temporarily_downloadable` for `plan_copy` and `start_copy` (MCP). Only published, public, unpriced models you own are switched, while a view-only credit is left; models with no license are lent CC BY-NC-ND for the moment. A record with no key (`download-window.json`) lets pause, stop, Ctrl+C, closing the app and a crash all end with the model switched back, at the latest the next time the app, the command line or the MCP server starts with your Sketchfab account; `modelmover restore-downloads` and the MCP tool `restore_downloads` do it on request. "A copy, not a move" now says "unless you turn on …" wherever it is promised.

### Security
- A saved S3 secret is only sent to the endpoint it was typed for: changing an account's endpoint needs the secret typed again, in the app and from a phone. A phone's new endpoint must be `https://` and not on this computer or its local network. The MCP server refuses an `s3-endpoint` other than the one saved with a saved account. A region or bucket name can no longer change which server a request goes to.
- A model folder's `model.json` (or a file's sidecar) can no longer name a thumbnail outside its folder, which a copy would have uploaded.
- Phone remote: turning it off, in the app or anywhere else, cancels the open pairing code. One address gets 16 connections and 10 seconds for the handshake. Others' wrong codes no longer stop the right one from pairing. What a phone sends as keys is hidden only inside answers' text, never their field names. An event stream that isn't read is closed, device names lose control and direction characters, a thumbnail redirect is followed only to `https://`, and requests can't slip unknown fields past the schemas.
- Phone remote: a key sent from a phone is hidden from every answer (as typed and as JSON writes it), never written to the remote's files or audit log (account ids and platforms only), and the phone needs the separate `accounts` scope, given on the computer, for any account endpoint. Sealed credentials are refused when replayed or changed.
- Phone remote listens only on private local-network addresses, over TLS 1.3 with a self-signed ECDSA P-256 certificate the phone pins from the QR code. Pairing codes and device tokens are kept only as SHA-256 hashes and compared in constant time; pairing and token tries are rate-limited; browsers (any `Origin` or `Sec-Fetch-*` header) are refused; every remote action is written to an audit log without secrets.
- The app now needs a session secret, as Jupyter and code-server do: a new random one each start, printed only inside the link the terminal shows and opens (`http://localhost:4949/?token=…`). Opening it sets an `HttpOnly`, `SameSite=Strict` cookie (one per port) and takes the token out of the address bar. Every `/api/` route answers 401 `NO_SESSION` without it (or a Bearer token, for scripts), and the page says to open the terminal's link. `MODELMOVER_TOKEN` fixes the secret for automation. Restart the app after updating; old tabs and bookmarks then ask for the new link.

### Fixed
- Phone remote: the “On lepoly” 3D view works for a model whose lepoly version is the uploaded GLB, which lepoly keeps zipped. The computer unzips it on the way to the phone, as its own viewer already did.
- MyMiniFactory uploads could send an empty file on a busy machine: the progress counter set the file stream flowing before the request read it. Bytes are now counted as the request pulls them.
- A catalog left open while the app restarted stopped updating silently; it now says to open the new link from the terminal.
- The catalog said "Everything is selected" alongside "N are already in … and start unchecked"; it now says everything not yet copied is selected.
- The route bar printed "null" next to Continue when the route wasn't changing.
- `modelmover list --from sketchfab` asked for the lepoly key too; it now needs only Sketchfab's.
- `--source-account` on a folder said no account was saved; it now says a folder needs no keys. `list_platforms` (MCP) no longer says a folder's keys come from the environment.
- `modelmover keys rename` with a platform renamed whichever of its accounts came first; it now takes an id or a name and refuses one that matches several. `keys forget` also takes a name. A wrong `keys` command is refused before the keychain is opened. `keys list` shows who each account is and when the environment overrides it.
- The Node.js version check now runs before any other module loads (they were static imports, loaded first).
- The command line hides keys, saved ones included, from its error messages, as the MCP server does. A keychain whose list can't be read is now reported, not skipped silently.
- The CLI reference's Sketchfab → S3 and → CGTrader examples gave `--to` without `--from`, which is refused; it now lists the `keys` commands, `--source-account`, `--destination-account`, `--no-keychain` and the other variables. The CLI and MCP tests no longer read the keychain of the person running them.
- The header's lepoly library tab showed for every pair. It now shows only when you have a lepoly account (as the source, the destination or simply held), named after the account (**Library · name**) when you have several; if it goes while you are on it, the app goes back to Copy.
- Pairs other than Sketchfab → lepoly no longer fall back to saying "Sketchfab" or "lepoly": a blocked copy, the progress and status lines ("Copying", "the copy continues") and the empty library name the platforms in use.
- lepoly → lepoly: viewing the original opened the destination account's asset; each side now uses its own account.
- On the command line, `--from` without `--to` (or the reverse) no longer quietly picks lepoly or Sketchfab for the other side; with neither, Sketchfab → lepoly is still used, and a missing key now says to give `--from` and `--to`.
- The viewer's loading bar no longer starts over with each chunk received, and zipped lepoly versions show how much is left.
- The Sketchfab client only follows a next-page link on Sketchfab's own API host, since the token goes with it.
- The destination panel showed the word "null" for destinations with no extra options, such as a folder, a bucket or Google Drive.

### Changed
- The settings panel beside the catalog scrolls on its own, inside the window, with the count and the Copy button pinned at its foot; the page no longer has to scroll to reach them.
- Needs Node.js 22 or newer (was 20.6). Node 20 reached end of life in April 2026, and older releases could forward a key when a download is redirected to another host. The app now stops with a clear message on an older Node, and a test checks the key never follows a redirect.
- A new first step, **Route**, replaces From and To: both sides on one screen, platforms grouped and searchable, only destinations that can receive models, **Ready** on platforms whose keys are set, popular routes, and a summary of what is copied and what arrives. Five steps instead of six.
- Everything Model Mover writes now carries its own name: `model.json` says `modelmover/model@1` (files from v1.0 are still read), the state folder in a local folder is `.modelmover`, and the startup message says Model Mover.
- The not-affiliated notice in the README, FAQ and NOTICE names every platform.

### Added
- The lepoly library browses like the Copy tab: a sticky toolbar with search and filters (state, format, size, last updated, versions) that combine with the collection picked, a sort menu shared with the list's column headers, Grid | List, a real list with version, format, size, faces, collections and update date, and pages of 24–200 with selection across pages ("Select all N", "Select this page", "N hidden by filters · Show", Shift-click and Shift+Space ranges). Adding to a collection, taking out and deleting act on the whole selection. The app reads up to 5,000 models of a library at once, then offers the rest. The controls are shared with the Copy tab (`web/catalog-ui.js`).
- Help: **Security questions** (keys, encryption, the session link, other sites and programs, MCP, forgetting keys, environment vs saved keys), and a symptoms, causes and fixes table in **Troubleshooting**. Both are linked from the FAQ and the README.
- **Remember on this computer** (off by default): a key is saved in the macOS Keychain, Windows Credential Manager or Linux Secret Service once its connection works, and is ready next time in the app, the command line and the MCP server. Environment variables win. The key reaches the keychain tool on standard input, never on a command line. `modelmover keys list | rename | forget | forget-all`, `--no-keychain`, `MODELMOVER_NO_KEYCHAIN=1`.
- Several accounts per platform, saved separately with names you can change; `/api/accounts` lists them (never their keys), and saves, renames, forgets and uses them.
- Account switchers in the header (From ⇄ To) replace the route menu: accounts grouped by platform with Ready / Key not working / Env, recent routes, search, keyboard (combobox), a bottom sheet on phones, and swap. A running copy is paused first, after asking. The **Accounts** panel adds accounts (key tested first), renames them, updates a key, turns Remember on or off, and forgets one or all. Statuses come from the program, which tests saved accounts at start. After a restart, the last route reconnects without the steps.
- The steps you have done are buttons: go back to Route, Connect or Check. What still holds is kept (the picked models if the source is the same); a running copy is paused first, after asking.
- 3D viewer closer to Sketchfab's quality: ambient occlusion, SMAA edge smoothing, sharpen, bloom and vignette; saturation, contrast and brightness; environment strength and blur; three adjustable lights; three CC0 photo environments (Poly Haven); a Sketchfab-like preset; looks saved per model, with "Save as my default"; material tweaks by name. See docs/viewer-scene.md for the scene format.
- Comparing a Sketchfab original with its copy shows the Sketchfab side with that model's own Sketchfab settings (lighting, effects, camera), with a switch back to the default look. If they can't be read, the default look is used and a note says so.
- The help panel slides in and out; the header stays at the top while scrolling.
- `modelmover mcp`: an MCP server over stdio, with eight tools (`list_platforms`, `list_accounts`, `list_models`, `get_sketchfab_scene`, `plan_copy`, `start_copy`, `copy_status`, `stop_copy`). Keys come only from its environment or the keychain, and are redacted from anything it returns, saved accounts' keys included. `list_accounts` names the saved accounts (never their keys); the settings `source-account` and `destination-account` choose one per side, as on the command line. `get_sketchfab_scene` returns a Sketchfab model's 3D settings as a `modelmover/scene@1` scene. The keychain is never read for the handshake or the tool list: saved keys on the first tool call, and the list of accounts once, then again only for `list_accounts` `refresh: true` or an account a tool names that isn't known yet (at most every 10 s), so an account saved in the app later works without a restart. Every tool has an `outputSchema`, and its structured result matches it (a failed call is text only). Progress (`notifications/progress`, at most four a second) for calls with a progress token: `start_copy` and `copy_status` with `wait_seconds`, and long reads. Cancellation (`notifications/cancelled`): a cancelled call gets no answer, and cancelling a waiting `start_copy` stops the copy as `stop_copy` does. Errors use the server's words (`settings["s3-bucket"]`, `list_accounts`) instead of the command line's. See docs/help/mcp.md.
- Screenshots of each step of the app, and a "how to use it" for every platform in the README and its guide.
- A guide to keeping your keys, with or without a password manager: pasting them into the app, a `.env` file, environment variables, or 1Password, Bitwarden, Doppler, Infisical, the macOS Keychain or `pass`.
- Keys in the environment now fill in the app's connect steps for every platform, not only S3.
- The README has a section on connecting each platform, and every platform has a help guide in the app.
- **Scenario** as a source and a destination: a project's 3D assets, with their names, descriptions, tags and collections. Uploads use Scenario's multipart upload. Set `SCENARIO_API_KEY` and `SCENARIO_API_SECRET`, plus `--scenario-project` when the key reaches several projects.
- **echo3D** as a source and a destination: a collection's 3D models as GLB (converted when echo3D has none), the original upload or USDZ. Uploads carry `name`, `description` and `tags` metadata. Set `ECHO3D_API_KEY`, `ECHO3D_CLIENT_ID` and `ECHO3D_CLIENT_SECRET`.
- **Polycam** as a source: a workspace's captures, converted by Polycam to GLB (or OBJ, FBX, USDZ, STL, DAE or PLY). It needs Polycam's Enterprise API. Set `POLYCAM_API_TOKEN`. Polycam's API can't take finished models, so it isn't offered as a destination.
- **Fab** as a source: the folder you exported your Fab assets to from the Epic Games Launcher (Fab has no API). Use `--from fab --from-dir <folder>`.
- **CGTrader** as a destination: each model becomes a free draft (never published) in the category and subcategory you choose, with its file and thumbnail. Models with fewer than five tags get extra ones from their categories and name. Set `CGTRADER_ACCESS_TOKEN` and pass `--cgtrader-category` and `--cgtrader-subcategory`, plus `--cgtrader-license` and `--cgtrader-price` if you need them. CGTrader's API can't list your own models, so it isn't offered as a source.
- **Autodesk Platform Services (APS)** as a source and a destination: a bucket in APS Object Storage that your own APS app owns, laid out like S3 (one folder per model with a `model.json`). Files go up and down through signed S3 links. Set `APS_CLIENT_ID` and `APS_CLIENT_SECRET` and pass `--aps-bucket`, with optional `--aps-prefix`, `--aps-create-bucket` and `--aps-region`. ACC and BIM 360 hubs aren't supported.
- **Hugging Face** as a source and a destination: a dataset (default) or model repo, one folder per model with a `model.json`, each model one commit. A missing repo is made private. Uploads use Git LFS. Set `HF_TOKEN` and `--hf-repo owner/name`, with optional `--hf-type`, `--hf-prefix` and `--hf-branch`.
- **Cesium ion** as a source and a destination: your own glTF assets as GLB, and new assets tiled as 3D Tiles, or kept as glTF with `--cesium-gltf`. 3D Tiles assets can't be copied out, because ion keeps no model file for them. Set `CESIUM_ION_TOKEN` to a token with `assets:list`, `assets:read` and `assets:write`.
- **Meshy, Tripo and Hyper3D Rodin** as sources: the models you generated through their APIs, while the generator still keeps the files (Meshy 3 days, or 14 on a Studio team; Tripo and Rodin 7 days). Set `MESHY_API_KEY`, `TRIPO_API_KEY` or `RODIN_API_KEY`; `--meshy-previews`, `--tripo-days` and `--rodin-days` reach further. None of them can be a destination, because their APIs make models but don't take finished ones.
- **Google Drive** and **Dropbox** as sources and destinations: one folder per model with a `model.json`, resumable or session uploads for large files, and credentials you make and paste in. Replaced files go to the Drive trash or Dropbox's Deleted files, never a permanent delete. Set `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET` and `GDRIVE_REFRESH_TOKEN`, or `DROPBOX_REFRESH_TOKEN`, `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET` (or `DROPBOX_ACCESS_TOKEN`), with `--gdrive-folder` or `--dropbox-path`.
- **Unity Asset Manager** as a source and a destination: a project's 3D Model assets, with their names, descriptions, tags and collections (by path). Set `UNITY_KEY_ID`, `UNITY_SECRET_KEY` and `UNITY_ORGANIZATION_ID`, plus `--unity-project` when the service account reaches several projects.
- **Thingiverse** and **MyMiniFactory** as sources and destinations: your own things or objects with every file, tags, license and image. New Thingiverse things stay unpublished unless you pass `--publish`; new MyMiniFactory objects are private. Set `THINGIVERSE_TOKEN` or `MYMINIFACTORY_TOKEN`.
- Only Sketchfab and lepoly have been tried with real accounts. Every other platform has automated tests only (against fake servers, or real files on disk for local folders and Fab): start with `--dry-run`, then one model. The README's "What has been tested" table lists each one.

### Changed
- Copies and records go to `./modelmover-export` by default. If a `./sketchfab-export` from 1.0 is already there, it keeps being used so runs resume.
- The README opens with the first step of the app, now titled Model Mover.
- The getting-started guide lists all six steps, including Verify.

## 1.1.0

The project is now called **Model Mover** (`modelmover`), since it copies between any of its platforms, not only from Sketchfab to lepoly.

### Changed
- The repository moved to `chrispmonkey/modelmover`. Old links and git remotes redirect.
- The command is `modelmover`. `sketchfab-to-lepoly` still works as an alias.
- The app's header and page titles say Model Mover.
- Uploads now report `modelmover` as their source to Sketchfab and lepoly. Uploads made by 1.0 are still recognised as this tool's.
- CSV downloads are named `modelmover-manifest.csv` and `modelmover-transfers.csv`.

### Unchanged on purpose
- The `model.json` format id (`sketchfab-to-lepoly/model@1`) and the `.sketchfab-to-lepoly` state folder. Copies made with 1.0 keep resuming and reading back as before.

## 1.0.0

The first stable release. The tool now copies models between Sketchfab, lepoly, local folders and S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). Sketchfab → lepoly stays the default and the flagship.

### Added

- **Any source to any destination.** Provider adapters for Sketchfab, lepoly, local folders (and `.zip` files to read) and S3-compatible buckets. A resumable queue copies between any pair, with pause, resume, stop and retry of failed models only. Records can be exported as CSV.
- **Onboarding.** A six-step first run:
  1. Where models come from.
  2. Where they go.
  3. Connecting each side, with a guide, inline validation and plain-language errors.
  4. A pre-flight check, with limits, what each field becomes, and a practice run that uploads nothing.
  5. Picking and copying.
  6. Verifying.

  Returning users with keys in the environment go straight to the Move tab, and can change either side from the header.
- **Help center** at `/help` and as a panel (press `?`). It is searchable, can be used from the keyboard, and has contextual `?` links. The articles are Markdown in `docs/help`, rendered by a small, dependency-free renderer that allows no raw HTML.
- **CLI for every pair:**
  - `--from` and `--to` choose the pair;
  - `--from-dir` and `--to-dir` name the folders;
  - `--s3-bucket`, `--s3-endpoint`, `--s3-region` and `--s3-prefix` name the bucket;
  - `S3_ACCESS_KEY_ID` and `S3_SECRET_ACCESS_KEY` come from the environment;
  - `--models` takes ids or exact names;
  - `--dry-run` prints the practice run.

  Mistakes in the command exit with code 2.
- **Verify** after a copy. It checks that the counts match on the destination, lists failures, and opens a sample in the 3D viewer.
- **3D viewer** for models on both sides of any pair, including local folders.

### Changed

- Credentials given in the app are held in server memory only. They are never written to disk and never sent back to the page, and they are filtered out of every response, event and log line. Tests check this.
- The header shows the pair and never wraps. Below 640 px, its buttons become 44 px icons.
- The README now describes all four platforms.
- The license is now Apache-2.0.

### Unchanged

- Sketchfab → lepoly still runs on the original migrator. It keeps its plan checks, the "optimized now, full quality later" option, `upgrade` and `remove`.
