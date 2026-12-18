# Changelog

## Unreleased

### Fixed
- The viewer's loading bar no longer starts over with each chunk received, and zipped Lepoly versions show how much is left.
- The Sketchfab client only follows a next-page link on Sketchfab's own API host, since the token goes with it.
- The destination panel showed the word "null" for destinations with no extra options, such as a folder, a bucket or Google Drive.

### Changed
- Needs Node.js 22 or newer (was 20.6). Node 20 reached end of life in April 2026, and older releases could forward a key when a download is redirected to another host. The app now stops with a clear message on an older Node, and a test checks the key never follows a redirect.
- A new first step, **Route**, replaces From and To: both sides on one screen, platforms grouped and searchable, only destinations that can receive models, **Ready** on platforms whose keys are set, popular routes, and a summary of what is copied and what arrives. Five steps instead of six.
- Everything Model Mover writes now carries its own name: `model.json` says `modelmover/model@1` (files from v1.0 are still read), the state folder in a local folder is `.modelmover`, and the startup message says Model Mover.
- The not-affiliated notice in the README, FAQ and NOTICE names every platform.

### Added
- 3D viewer closer to Sketchfab's quality: ambient occlusion, SMAA edge smoothing, sharpen, bloom and vignette; saturation, contrast and brightness; environment strength and blur; three adjustable lights; three CC0 photo environments (Poly Haven); a Sketchfab-like preset; looks saved per model, with "Save as my default"; material tweaks by name. See docs/viewer-scene.md for the scene format.
- Comparing a Sketchfab original with its copy shows the Sketchfab side with that model's own Sketchfab settings (lighting, effects, camera), with a switch back to the default look. If they can't be read, the default look is used and a note says so.
- The help panel slides in and out; the header stays at the top while scrolling.
- `modelmover mcp`: an MCP server over stdio, with six tools (`list_platforms`, `list_models`, `plan_copy`, `start_copy`, `copy_status`, `stop_copy`). Keys come only from its environment and are redacted from anything it returns. See docs/help/mcp.md.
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
- Only Sketchfab and Lepoly have been tried with real accounts. Every other platform has automated tests only (against fake servers, or real files on disk for local folders and Fab): start with `--dry-run`, then one model. The README's "What has been tested" table lists each one.

### Changed
- Copies and records go to `./modelmover-export` by default. If a `./sketchfab-export` from 1.0 is already there, it keeps being used so runs resume.
- The README opens with the first step of the app, now titled Model Mover.
- The getting-started guide lists all six steps, including Verify.

## 1.1.0

The project is now called **Model Mover** (`modelmover`), since it copies between any of its platforms, not only from Sketchfab to Lepoly.

### Changed
- The repository moved to `chrispmonkey/modelmover`. Old links and git remotes redirect.
- The command is `modelmover`. `sketchfab-to-lepoly` still works as an alias.
- The app's header and page titles say Model Mover.
- Uploads now report `modelmover` as their source to Sketchfab and Lepoly. Uploads made by 1.0 are still recognised as this tool's.
- CSV downloads are named `modelmover-manifest.csv` and `modelmover-transfers.csv`.

### Unchanged on purpose
- The `model.json` format id (`sketchfab-to-lepoly/model@1`) and the `.sketchfab-to-lepoly` state folder. Copies made with 1.0 keep resuming and reading back as before.

## 1.0.0

The first stable release. The tool now copies models between Sketchfab, Lepoly, local folders and S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). Sketchfab → Lepoly stays the default and the flagship.

### Added

- **Any source to any destination.** Provider adapters for Sketchfab, Lepoly, local folders (and `.zip` files to read) and S3-compatible buckets. A resumable queue copies between any pair, with pause, resume, stop and retry of failed models only. Records can be exported as CSV.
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

- Sketchfab → Lepoly still runs on the original migrator. It keeps its plan checks, the "optimized now, full quality later" option, `upgrade` and `remove`.
