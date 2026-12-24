# Model Mover

*Formerly **sketchfab-to-lepoly**. The old name still works as a command, and old links redirect here.*

Move your 3D models between 3D platforms, marketplaces, AI generators, cloud drives and storage: [Sketchfab](https://sketchfab.com), [lepoly](https://lepoly.com), [Scenario](https://www.scenario.com), [Polycam](https://poly.cam), [echo3D](https://www.echo3d.com), [Fab](https://www.fab.com), [CGTrader](https://www.cgtrader.com), [Autodesk Platform Services](https://aps.autodesk.com), [Hugging Face](https://huggingface.co), [Cesium ion](https://ion.cesium.com), [Meshy](https://www.meshy.ai), [Tripo](https://www.tripo3d.ai), [Hyper3D Rodin](https://hyper3d.ai), Google Drive, Dropbox, [Unity Asset Manager](https://unity.com/products/asset-manager), [Thingiverse](https://www.thingiverse.com), [MyMiniFactory](https://www.myminifactory.com), local folders and S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). The files go with their names, descriptions, tags, licenses and collections. Any source can go to any destination: a folder to Google Drive, Meshy generations to lepoly, Thingiverse to a backup on your disk, Sketchfab to lepoly. Sketchfab → lepoly was the first pair and has a few extras of its own.

**Video tutorial:** moving your models from Sketchfab to lepoly.

[![Watch the tutorial: Sketchfab-to-lepoly migration tool](https://i.ytimg.com/vi/MJ1Y1HX5mmw/hqdefault.jpg)](https://www.youtube.com/watch?v=MJ1Y1HX5mmw)

Pick the models in a browser and watch each one travel: downloaded, uploaded, processed and ready. Everything is a copy: nothing on the source is ever deleted, changed or unpublished, unless you turn on the Beta option **Make them downloadable just for this copy, then switch back** for Sketchfab models with downloads off ([how it works](docs/help/faq.md#can-it-copy-models-sketchfab-wont-let-me-download)).

![Model Mover's first step: platforms grouped and searchable on each side, popular routes above, and Sketchfab → lepoly summed up below](docs/start.png)

- **Runs on your computer.** Keys go only to the services they belong to. They are held in the program's memory, never written to a file, never sent back to the page, and forgotten when you stop it, unless you tick **Remember on this computer**, which saves them in your operating system's keychain.
- **Shows you first.** A pre-flight check shows each side's limits, what each field becomes, and a practice run that lists what would be copied, skipped or refused. Nothing is downloaded or uploaded.
- **Safe to stop.** Pause, stop, close the terminal, run it again tomorrow: what already arrived is skipped, and nothing is created twice.
- **Knows what's already there.** What was copied is recorded in one place per user (not in the export folder), and the destination is looked at too: copies that name their source are **Already in**, same-name ones **Probably in**, and both start unchecked. [How](docs/help/troubleshooting.md#it-doesnt-remember-what-i-already-copied).
- **Knows your lepoly plan.** It checks storage, the per-file limit and the daily allowance before anything moves. Every refusal comes with what it means and what to do.
- **No required dependencies.** Node.js and the code in this repository. The 3D viewer and the optimizer use optional packages ([three.js](https://threejs.org), [glTF Transform](https://gltf-transform.dev), [meshoptimizer](https://github.com/zeux/meshoptimizer), [sharp](https://sharp.pixelplumbing.com)) that `npm install` adds. Without them, everything else still works.

## Contents

1. [Use it from an AI assistant (MCP)](#use-it-from-an-ai-assistant-mcp)
2. [Quick start](#quick-start) (the app in your browser)
3. [Desktop app](#desktop-app) (no terminal)
4. [Command line](#command-line)
5. [Supported platforms and pairs](#supported-platforms-and-pairs)
6. [Connecting each platform](#connecting-each-platform)
7. [Your keys](#your-keys)
8. [The app](#the-app), step by step
9. [Common recipes](#common-recipes)
10. [Help](#help) · [Security](#security) · [Limits](#limits) · [What has been tested](#what-has-been-tested) · [Development](#development) · [License](#license)

## Use it from an AI assistant (MCP)

Model Mover also runs as an [MCP](https://modelcontextprotocol.io) server, so Claude, Cursor, VS Code and other assistants can list your models, run a practice run and copy them for you. You need [Node.js](https://nodejs.org) 22 or newer. The server is the command `modelmover mcp`, or `npx -y github:chrispmonkey/modelmover mcp` without installing.

**Claude Code:**

```sh
claude mcp add modelmover -e LEPOLY_API_KEY=lp_… -e THINGIVERSE_TOKEN=… -- npx -y github:chrispmonkey/modelmover mcp
```

**Claude Desktop, Cursor, VS Code and others** take a JSON entry like this. Claude Desktop: Settings → Developer → Edit Config. Cursor: `~/.cursor/mcp.json`. VS Code: `.vscode/mcp.json`, under `"servers"` instead of `"mcpServers"`.

```json
{
  "mcpServers": {
    "modelmover": {
      "command": "npx",
      "args": ["-y", "github:chrispmonkey/modelmover", "mcp"],
      "env": {
        "LEPOLY_API_KEY": "lp_…",
        "SKETCHFAB_API_TOKEN": "…"
      }
    }
  }
}
```

Add only the keys for the platforms you use. Each platform's variables are in [Connecting each platform](#connecting-each-platform).

It offers eight tools:

| Tool | What it does |
| --- | --- |
| `list_platforms` | Every platform, what it can be copied from and to, and whether its keys are set |
| `list_accounts` | The saved accounts: name, platform, where the keys come from, status (never the keys) |
| `list_models` | The models on one platform |
| `get_sketchfab_scene` | A Sketchfab model's 3D settings, as a `modelmover/scene@1` scene |
| `plan_copy` | The practice run |
| `start_copy` | Starts a copy (runs in the background), or waits for it with progress; cancelling stops it |
| `copy_status` | How a copy is going |
| `stop_copy` | Stops a copy |

Keys come only from the server's environment or accounts saved with **Remember on this computer** (the settings `source-account` and `destination-account` pick one when several are saved; one saved in the app later works without a restart), never from the conversation, and the same rules hold: nothing on the source is deleted or changed (unless `temporarily_downloadable` is set, Beta: Sketchfab models are made downloadable for a moment each, then switched back), and nothing is published unless you ask. Set-up for other assistants, keys from a password manager, and an example are in [the MCP guide](docs/help/mcp.md).

## Quick start

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
npx github:chrispmonkey/modelmover
```

Your browser opens at `http://localhost:4949`. Pick where your models are and where they should go, connect both sides, check, pick models, and press **Copy**. The steps are the same for every pair. [The app](#the-app) walks through them, [Common recipes](#common-recipes) has a few to start from, and [Connecting each platform](#connecting-each-platform) says what each one asks for.

Or clone it:

```sh
git clone https://github.com/chrispmonkey/modelmover.git
cd modelmover
npm install   # optional: the 3D viewer and the optimizer
npm start
```

## Desktop app

The same app in its own window, for macOS, Windows and Linux: no terminal, no Node.js, no link to copy.

**Install.** Download it from the [Releases page](https://github.com/chrispmonkey/modelmover/releases) once a desktop release is published: `ModelMover-<version>-mac-universal.dmg` (Apple silicon and Intel), the `.exe` installer for Windows, or the `.AppImage` / `.deb` for Linux. Open the `.dmg` and drag **Model Mover** to Applications; on Windows run the installer; on Linux make the AppImage executable, or install the `.deb`.

**First run.** Open **Model Mover**. The window shows the same five steps as the browser app ([The app](#the-app)), already signed in: the app makes a new session secret each start and hands it to its own window, so there is no link to open. Links to other sites (a platform's settings page, lepoly) open in your usual browser. The first time, a setup page says what your system may ask about and why, with a button for each; all of it is optional, and **Help → Permissions and Setup…** brings it back ([Permissions in the desktop app](docs/help/desktop-permissions.md)).

- Start it again while it runs and the open window comes forward; there is only ever one.
- Close the window while models are being copied and it asks first: **Keep Copying in the Background** keeps going from the menu bar (macOS) or the system tray (Windows, Linux) and quits once the copy ends; **Stop and Quit** stops, and the next start skips what already arrived. Sketchfab models made downloadable for a copy are switched back before it quits.
- **File → Open Export Folder** opens the folder local copies go to (`~/modelmover-export`; `MODELMOVER_OUT` changes it). **File → Open Records Folder** opens the records of what was copied.

**Where keys and records live.** Exactly where the command line keeps them, so the two share them: keys you choose to remember go in the system keychain under **Model Mover** (the macOS Keychain, Windows Credential Manager, or the Secret Service keyring on Linux, through `secret-tool`); records of what was copied go in `~/Library/Application Support/Model Mover/records` (macOS), `%APPDATA%\Model Mover\records` (Windows) or `~/.local/state/modelmover/records` (Linux). The window's own browser data sits in an `electron` folder beside them. No key is written to a file.

**Updates.** The app checks GitHub Releases at start and every few hours, downloads a newer version in the background, checks its checksum and signature, and installs it when you quit. **Check for Updates…** is in the app menu (macOS) or **Help** (Windows, Linux). `MODELMOVER_NO_UPDATE=1` turns this off.

**Build it yourself.** See [`desktop/README.md`](desktop/README.md): `cd desktop && npm install && npm start`, and `npm run pack:mac-local` for an unsigned `.dmg` to try.

## Command line

Every pair works from the command line too. Each platform's section in [Connecting each platform](#connecting-each-platform) has its commands, and [Common recipes](#common-recipes) has whole pairs. Sketchfab → lepoly also has the optimizer and `upgrade` (with neither `--from` nor `--to`, that pair is used, as in 1.0):

```sh
export SKETCHFAB_API_TOKEN=… LEPOLY_API_KEY=…
modelmover list --from sketchfab --to lepoly
modelmover migrate --from sketchfab --to lepoly --library my-assets --dry-run
modelmover migrate --from sketchfab --to lepoly --library my-assets --optimize --wait
modelmover upgrade
```

(`npx github:chrispmonkey/modelmover` in place of `modelmover` if it isn't installed.)

| Option | |
| --- | --- |
| `--from`, `--to` | `sketchfab`, `lepoly`, `scenario`, `polycam` (from only), `echo3d`, `fab` (from only), `cgtrader` (to only), `aps`, `huggingface`, `cesium`, `meshy`, `tripo`, `rodin` (from only), `gdrive`, `dropbox`, `unity`, `thingiverse`, `myminifactory`, `local` or `s3`. Give both; with neither, Sketchfab → lepoly (the 1.0 pair), and one alone is refused. |
| `--scenario-project` | The Scenario project (`proj_…`), when the key reaches several. |
| `--cgtrader-category`, `--cgtrader-subcategory`, `--cgtrader-license`, `--cgtrader-price` | CGTrader as destination: where the drafts go; `royalty_free` (default), `editorial` or `custom`; the price in USD (default 0, free). |
| `--aps-bucket`, `--aps-prefix`, `--aps-create-bucket`, `--aps-region` | The APS bucket key and the folder in it; make the bucket, in that region, if it doesn't exist. |
| `--hf-repo`, `--hf-type`, `--hf-prefix`, `--hf-branch` | The Hugging Face repo (`owner/name`), `dataset` (default) or `model`, a folder in it, and a branch (default `main`). |
| `--cesium-gltf` | Cesium ion as destination: keep models as glTF instead of tiling them as 3D Tiles. |
| `--meshy-previews` | Meshy as source: also copy Text to 3D previews that were refined. |
| `--tripo-days`, `--rodin-days` | How many days back to look (default 9 and 8; the files are kept 7). |
| `--gdrive-folder`, `--dropbox-path` | The folder: a Drive path, id or link (default: the top of My Drive), or a Dropbox path such as `/3D/Models` (default: the top). |
| `--unity-project`, `--unity-collection` | The Unity project, when the service account reaches several; as a source, only these collections. |
| `--thingiverse-category` | Thingiverse as destination: the category for new things (default Other). |
| `--from-dir`, `--to-dir` | The folder for a local side (a `.zip` can be read). |
| `--s3-bucket`, `--s3-endpoint`, `--s3-region`, `--s3-prefix` | The bucket for an S3 side. Leave the endpoint out for AWS; the region is `auto` for R2. |
| `--source-account`, `--destination-account` | The saved account (its name or id, from `modelmover keys list`) to copy from and to. Needed only when several accounts of that platform are saved; with one, it is used. A saved account's settings (an S3 bucket, endpoint, region and prefix, a Drive folder…) are used when the option isn't given; an option given wins. Keys in the environment win over saved accounts. |
| `--library` | lepoly as destination: the library, created if none has that name. lepoly as source: only these libraries. |
| `--dry-run` | The practice run: what would move, be skipped or fail, and what each field becomes. |
| `--models` | Only these models, by id or exact name. |
| `--format` | Sketchfab `glb`, `source`, `gltf` or `usdz`. lepoly `original` or `glb`. Polycam `glb`, `obj`, `fbx`, `usdz`, `stl`, `dae` or `ply`. echo3D `glb`, `original` or `usdz`. Meshy `glb`, `fbx`, `obj`, `usdz`, `stl` or `3mf` (those the task made). Cesium ion `glb`. The others send the files as they are. |
| `--yes`, `--wait` | Don't ask before copying (or before `remove`). Wait out daily limits instead of stopping. |
| `--publish`, `--private` | Sketchfab as destination. `--publish` also publishes new Thingiverse things. |
| `--out`, `--concurrency`, `--no-tags`, `--no-collections`, `--no-keep`, `--optimize`, `--port`, `--no-open` | See `--help`. |

Keys come only from the environment (a `.env` file, a password manager, or variables you set), never from options, so they stay out of your shell history. See [Your keys](#your-keys). The exit code is 0 when every model arrived, 1 when some failed or the move stopped, and 2 for a mistake in the command. `--help` and [the CLI reference](docs/help/cli.md) have the rest.

## Supported platforms and pairs

Some platforms can only be one side. Any source can go to any destination, except into the very same place: Sketchfab → Sketchfab isn't offered, and the command line takes one project, collection, bucket, repo or folder per platform (see [the CLI reference](docs/help/cli.md#choosing-the-pair)).

| Platform | Copy from | Copy to |
| --- | --- | --- |
| **Sketchfab** | Your models and collections (never purchases or likes) | New models, as drafts unless you publish them |
| **lepoly** | Every asset of the libraries your key reaches | New assets in the library you choose |
| **Scenario** | A project's 3D assets and collections | New 3D assets in the project |
| **Polycam** (Enterprise API) | Captures with a mesh, exported as GLB or another format | No: the API can't take finished models |
| **echo3D** | A collection's 3D models | New entries in the collection |
| **Fab** (export folder) | Model files you exported from the Epic Games Launcher | No: Fab has no API to publish with |
| **CGTrader** | No: the API can't list your own models | New drafts in the category you choose, never published |
| **Autodesk Platform Services** (OSS) | Model folders in a bucket your APS app owns | One folder per model, with a `model.json` |
| **Hugging Face** | Model folders in a dataset or model repo | One folder per model, one commit each |
| **Cesium ion** | Your own glTF assets, as GLB | New assets, tiled as 3D Tiles (or kept as glTF) |
| **Meshy** | Recent finished generations | No: the API only makes new models |
| **Tripo** | Recent tasks of one API key | No: the API only makes new models |
| **Hyper3D Rodin** | Recent generations | No: the API only makes new models |
| **Google Drive** | Model folders or files you own, under a folder | One folder per model, with a `model.json` |
| **Dropbox** | Model folders or files under a folder | One folder per model, with a `model.json` |
| **Unity Asset Manager** | A project's 3D Model assets and collections | New 3D Model assets in the project |
| **Thingiverse** | Your own things, unpublished ones included | New things, unpublished unless you ask |
| **MyMiniFactory** | Your own objects | New private objects |
| **Local folder** | Model files under a folder, or in a `.zip` | One folder per model, with a `model.json` |
| **S3-compatible** | Model folders, or loose model files, under a bucket and prefix | One folder per model, with a `model.json` |

Only your own models are read: on Sketchfab, never purchases or likes; on Thingiverse and MyMiniFactory, never likes, collections or purchases. On Sketchfab, new models arrive as drafts, and on Thingiverse unpublished, unless you ask to publish them. On CGTrader they always arrive as drafts, and on MyMiniFactory as private objects. On lepoly they arrive in the library you choose, on Scenario and Unity in the project, and on echo3D in the collection. A folder, bucket, repo or drive gets one folder per model, with a `model.json` beside the files. What each field becomes, pair by pair, is in [docs/platforms.md](docs/platforms.md) and in the app's help.

## Connecting each platform

The app asks for each of these, says where to find it, and checks it before going on. On the command line, credentials come only from environment variables, never from options: set them in a `.env` file, pass them from a password manager, or set them for one command (see [Your keys](#your-keys)).

| Platform | What you need | Where to get it | Environment variables | Guide |
| --- | --- | --- | --- | --- |
| Sketchfab | API token | Settings → Password & API | `SKETCHFAB_API_TOKEN` | [connect-sketchfab](docs/help/connect-sketchfab.md) |
| lepoly | API key (`lp_…`) | Space settings → API keys. Use the edit or manage preset to upload. | `LEPOLY_API_KEY` | [connect-lepoly](docs/help/connect-lepoly.md) |
| Scenario | API key, API secret, and the project id when the key reaches several projects | The project's API settings | `SCENARIO_API_KEY`, `SCENARIO_API_SECRET`, plus `--scenario-project proj_…` | [connect-scenario](docs/help/connect-scenario.md) |
| Polycam | API token (`poly_…`). Needs an Enterprise plan with the API add-on. | Polycam dashboard → API Keys | `POLYCAM_API_TOKEN` | [connect-polycam](docs/help/connect-polycam.md) |
| echo3D | The collection's API key, plus an API client id and secret | Console → Collections & Sharing → API details and API clients | `ECHO3D_API_KEY`, `ECHO3D_CLIENT_ID`, `ECHO3D_CLIENT_SECRET` | [connect-echo3d](docs/help/connect-echo3d.md) |
| Local folder | A path | | `--from-dir`, `--to-dir` | [connect-local](docs/help/connect-local.md) |
| S3-compatible | Access key ID, secret, bucket (plus endpoint and region if not AWS) | The storage's key settings | `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`, plus `--s3-…` | [connect-s3](docs/help/connect-s3.md) |
| Fab (from only) | A folder of assets exported from the Epic Games Launcher | Launcher → Fab → settings → Export Location | `--from-dir` | [connect-fab](docs/help/connect-fab.md) |
| CGTrader (to only) | An OAuth access token, plus the category and subcategory slugs | CGTrader → OAuth applications → your app → authorize | `CGTRADER_ACCESS_TOKEN`, plus `--cgtrader-category`, `--cgtrader-subcategory` | [connect-cgtrader](docs/help/connect-cgtrader.md) |
| Autodesk Platform Services | An app's client ID and secret (with the Data Management API), and a bucket key | [APS Applications](https://aps.autodesk.com/myapps) | `APS_CLIENT_ID`, `APS_CLIENT_SECRET`, plus `--aps-bucket` | [connect-aps](docs/help/connect-aps.md) |
| Hugging Face | An access token (`hf_…`): Read to copy out, Write to copy in. A repo as `owner/name`. | Settings → Access Tokens | `HF_TOKEN`, plus `--hf-repo` | [connect-huggingface](docs/help/connect-huggingface.md) |
| Cesium ion | An access token with `assets:list` and `assets:read`, plus `assets:write` to copy in | ion → Access Tokens → Create token | `CESIUM_ION_TOKEN` | [connect-cesium](docs/help/connect-cesium.md) |
| Meshy (from only) | API key (`msy_…`) | Developer Platform → API Keys | `MESHY_API_KEY` | [connect-meshy](docs/help/connect-meshy.md) |
| Tripo (from only) | The API key you generated the models with | Tripo API console → API Keys | `TRIPO_API_KEY` | [connect-tripo](docs/help/connect-tripo.md) |
| Hyper3D Rodin (from only) | API key | Hyper3D API dashboard | `RODIN_API_KEY` | [connect-rodin](docs/help/connect-rodin.md) |
| Google Drive | An OAuth client id and secret, and a refresh token | Google Cloud console, then the OAuth 2.0 Playground | `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET`, `GDRIVE_REFRESH_TOKEN`, plus `--gdrive-folder` | [connect-gdrive](docs/help/connect-gdrive.md) |
| Dropbox | A refresh token with the app key and secret, or a short-lived access token | Dropbox App Console | `DROPBOX_REFRESH_TOKEN`, `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET` (or `DROPBOX_ACCESS_TOKEN`), plus `--dropbox-path` | [connect-dropbox](docs/help/connect-dropbox.md) |
| Unity Asset Manager | A service account's key id and secret key, the organization id, and the project id if the account reaches several | Unity Cloud → Administration → Service accounts | `UNITY_KEY_ID`, `UNITY_SECRET_KEY`, `UNITY_ORGANIZATION_ID`, plus `--unity-project` | [connect-unity](docs/help/connect-unity.md) |
| Thingiverse | A user access token (not the App Token) | Your own Thingiverse app's authorize link, then the address bar | `THINGIVERSE_TOKEN` | [connect-thingiverse](docs/help/connect-thingiverse.md) |
| MyMiniFactory | A user access token. It lasts about six hours. | Your own API client's authorize link, then the address bar | `MYMINIFACTORY_TOKEN` | [connect-myminifactory](docs/help/connect-myminifactory.md) |

Each platform below says what it does, what the app's connect step asks for, and one command for each direction it supports. On the command line, export the keys first (or put them in `.env`), and add `--dry-run` to see what would happen before anything moves. Every pair but Sketchfab → lepoly asks before copying in a terminal; `--yes` skips the question.

Jump to a platform: [Sketchfab](#sketchfab) · [lepoly](#lepoly) · [Scenario](#scenario) · [Polycam](#polycam) · [echo3D](#echo3d) · [Local folder](#local-folder) · [S3-compatible storage](#s3-compatible-storage) · [Fab](#fab) · [CGTrader](#cgtrader) · [Autodesk Platform Services](#autodesk-platform-services) · [Hugging Face](#hugging-face) · [Cesium ion](#cesium-ion) · [Meshy](#meshy) · [Tripo](#tripo) · [Hyper3D Rodin](#hyper3d-rodin) · [Google Drive](#google-drive) · [Dropbox](#dropbox) · [Unity Asset Manager](#unity-asset-manager) · [Thingiverse](#thingiverse) · [MyMiniFactory](#myminifactory).

### Sketchfab

The app reads your own models, drafts and private ones included, and your collections; never purchases or likes. Choose the file with `--format`: `glb` (default), `source` (the original upload), `gltf` or `usdz`. As a destination, models arrive as drafts unless you publish them.

**In the app:** pick **Sketchfab** on From or To. The connect step asks for the **API token**. As a destination it also offers **Publish once processed** and **Private (Pro plans and up)**. [Guide](docs/help/connect-sketchfab.md).

```sh
export SKETCHFAB_API_TOKEN=…
modelmover migrate --from sketchfab --to local --to-dir ~/sketchfab-backup --format source --dry-run   # from
modelmover migrate --from local --from-dir ~/models --to sketchfab --dry-run                           # to (--publish, --private)
```

### lepoly

As a source, the app reads every asset of the libraries the key reaches, in its original file (or `--format glb`). As a destination, each model becomes a new asset in the library you choose. Tags, categories and the license go into the description, because lepoly searches descriptions. The app reads your plan before anything moves. Sketchfab → lepoly also has the optimizer and the library tab (see [The app](#the-app)).

**In the app:** pick **lepoly**. The connect step asks for the **API key** (`lp_…`; the edit or manage preset to copy into lepoly). As a destination, choose the library, or **New library…**, when you pick models. [Guide](docs/help/connect-lepoly.md).

```sh
export LEPOLY_API_KEY=lp_…
modelmover migrate --from lepoly --library props,characters --to local --to-dir ~/lepoly-backup --yes   # from (--library: only these)
modelmover migrate --from local --from-dir ~/models --to lepoly --library imports --dry-run             # to (made if missing)
```

### Scenario

Scenario keeps assets in projects. The app copies a project's 3D assets, uploaded or generated, and leaves its images, video and audio alone. Names, descriptions, tags and collections come along. As a destination, Scenario takes GLB, glTF, OBJ, FBX, STL, PLY and VOX files, and collections are matched by name in the project.

**In the app:** pick **Scenario**. The connect step asks for the **API key**, the **API secret**, and the **Project id (if the key reaches several)**. [Guide](docs/help/connect-scenario.md).

```sh
export SCENARIO_API_KEY=… SCENARIO_API_SECRET=…
modelmover migrate --from scenario --scenario-project proj_… --to lepoly --library scenario --dry-run   # from
modelmover migrate --from local --from-dir ~/models --to scenario --scenario-project proj_… --dry-run   # to
```

### Polycam

Polycam's API copies your captures out, but it can't take finished models in. The app copies every capture that has finished processing and has a mesh, so floor plans and Gaussian splats are left out. Polycam converts each one when it is copied: GLB by default, or `--format obj`, `fbx`, `usdz`, `stl`, `dae` or `ply`. Names, descriptions and tags come along. Polycam has no collections, and its API needs an Enterprise plan with the API add-on.

**In the app:** pick **Polycam** on From. The connect step asks for the **API token** (`poly_…`). [Guide](docs/help/connect-polycam.md).

```sh
export POLYCAM_API_TOKEN=poly_…
modelmover migrate --from polycam --to local --to-dir ~/polycam-backup --format obj --yes   # from only
```

### echo3D

echo3D keeps content in collections. The app copies a collection's 3D models as GLB by default, converting them if echo3D hasn't already; `--format original` gives the file as uploaded and `--format usdz` a USDZ. As a destination, each model becomes a new entry. echo3D has no name, description or tag fields, so the app sets `name`, `description` and `tags` as metadata keys on the entry, and reads them back when copying out.

**In the app:** pick **echo3D**. The connect step asks for the **Collection API key**, the **API client id** and the **API client secret**. [Guide](docs/help/connect-echo3d.md).

```sh
export ECHO3D_API_KEY=… ECHO3D_CLIENT_ID=… ECHO3D_CLIENT_SECRET=…
modelmover migrate --from echo3d --to local --to-dir ~/echo3d-backup --yes   # from
modelmover migrate --from sketchfab --to echo3d --dry-run                    # to
```

### Local folder

A folder on this computer, both ways, with nothing to sign in to. As a source, every model file under the folder is found, or inside a `.zip`; a sidecar such as `chair.glb.json` gives a model its name, tags and license. As a destination, each model gets its own folder with its files, a thumbnail and a `model.json`. The destination must be outside the source folder.

**In the app:** pick **Local folder**. The connect step asks for the **Folder (or .zip to read from)**. [Guide](docs/help/connect-local.md).

```sh
modelmover migrate --from local --from-dir ~/models.zip --to lepoly --library imports --dry-run   # from (needs LEPOLY_API_KEY)
modelmover migrate --from thingiverse --to local --to-dir ~/thingiverse-backup --yes             # to (needs THINGIVERSE_TOKEN)
```

### S3-compatible storage

AWS S3, Cloudflare R2, Backblaze B2, MinIO and any other storage that speaks the S3 API. Each model is a folder under the prefix, with its files, a thumbnail and a `model.json` written last. As a source, the app reads folders like these and loose model files too.

**In the app:** pick **S3-compatible storage**, then the **Storage service** (AWS S3, Cloudflare R2, Backblaze B2, or MinIO or another), which fills in the endpoint and region it can. The connect step asks for the **Access key ID**, **Secret access key**, **Endpoint (empty for AWS)**, **Region (auto for R2)**, **Bucket** and **Folder prefix (optional)**. [Guide](docs/help/connect-s3.md).

```sh
export S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=…
modelmover migrate --from s3 --s3-bucket models --s3-region eu-west-1 --to local --to-dir ~/s3-copy --yes   # from (AWS)
modelmover migrate --from lepoly --to s3 --s3-endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com \
  --s3-region auto --s3-bucket models --s3-prefix lepoly/ --dry-run                                         # to (R2)
```

### Fab

Fab has no API for your library. Export the assets from the Epic Games Launcher to a folder (Fab → settings → Export Location), then copy from that folder. Fab writes no names, tags or licenses beside the files, so each model is named after its file or folder. Nothing can be copied into Fab, and most Fab assets are licensed for use, not for sharing the files: copy them to your own storage.

**In the app:** pick **Fab (export folder)** on From. The connect step asks for the **Fab export folder**. [Guide](docs/help/connect-fab.md).

```sh
modelmover migrate --from fab --from-dir ~/FabExports --to local --to-dir ~/fab-backup --dry-run   # from only
```

### CGTrader

CGTrader works only as a destination. Its API can't list the models on your own account, so there's nothing to copy out. Each model goes up as a **draft** in the category and subcategory you choose, free unless you set a price, with its file and thumbnail attached. The app never publishes: you check and publish each draft on CGTrader yourself. CGTrader needs at least five tags, so models with fewer get extra tags from their categories and name, and the practice run lists them. CGTrader's API docs are old and partly contradictory, so copy one model and check it first.

**In the app:** pick **CGTrader** on To. The connect step asks for the **Access token**, **Category slug**, **Subcategory slug**, **License (royalty_free, editorial or custom)** and **Price in USD (empty or 0 = free)**. [Guide](docs/help/connect-cgtrader.md).

```sh
export CGTRADER_ACCESS_TOKEN=…
modelmover migrate --from sketchfab --to cgtrader --cgtrader-category furniture --cgtrader-subcategory chair --dry-run   # to only
modelmover migrate --from sketchfab --to cgtrader --cgtrader-category furniture --cgtrader-subcategory chair --models abc123
```

### Autodesk Platform Services

The app reads from and writes to a bucket in APS Object Storage (OSS) that your own APS application owns, with the same layout as S3: one folder per model with a `model.json`. Files go up and down through Autodesk's signed links, in parts of 16 MiB. ACC, BIM 360 and Fusion projects aren't supported, because they need a user sign-in, and files aren't translated with Model Derivative.

**In the app:** pick **Autodesk Platform Services**. The connect step asks for the **Client ID**, **Client secret**, **Bucket key** and **Folder prefix (optional)**. The bucket must exist already; only the command line can create it (`--aps-create-bucket`, with `--aps-region`). [Guide](docs/help/connect-aps.md).

```sh
export APS_CLIENT_ID=… APS_CLIENT_SECRET=…
modelmover migrate --from aps --aps-bucket yourcompany-models --to local --to-dir ~/aps-copy --yes                  # from
modelmover migrate --from lepoly --to aps --aps-bucket yourcompany-models --aps-create-bucket --aps-region EMEA --dry-run   # to
```

### Hugging Face

The app keeps models in one Hugging Face repo, a dataset repo by default. Each model is a folder holding its files and a `model.json`, written as a single commit, so a folder is either complete or not there. If the repo doesn't exist yet, it is created as a private repo on the first copy. As a source, the app reads folders like these, and loose model files too.

**In the app:** pick **Hugging Face**. The connect step asks for the **Access token** (`hf_…`: Read to copy out, Write to copy in), the **Repo (owner/name)**, the **Repo type (dataset or model)**, the **Folder in the repo (optional)** and the **Branch (optional)**. [Guide](docs/help/connect-huggingface.md).

```sh
export HF_TOKEN=hf_…
modelmover migrate --from huggingface --hf-repo you/3d-models --to local --to-dir ~/hf-copy --yes        # from
modelmover migrate --from gdrive --gdrive-folder 3D/Models --to huggingface --hf-repo you/3d-models --dry-run   # to (--hf-type, --hf-prefix, --hf-branch)
```

### Cesium ion

As a source, the app copies your own **glTF assets** as GLB, with their names, descriptions, attribution and labels. ion keeps 3D Tiles assets only as tiles, so there is no model file to copy out of them, and the app skips them along with terrain, imagery and Asset Depot assets. As a destination, each model becomes a new asset that ion tiles as 3D Tiles. The app follows each asset until ion has finished processing it.

**In the app:** pick **Cesium ion**. The connect step asks for the **Access token** (`assets:list` and `assets:read`, plus `assets:write` to copy in; the Default Token can't list assets). Keeping models as glTF instead of tiling them is command line only (`--cesium-gltf`). [Guide](docs/help/connect-cesium.md).

```sh
export CESIUM_ION_TOKEN=…
modelmover migrate --from cesium --to local --to-dir ~/ion-backup --yes                    # from
modelmover migrate --from local --from-dir ~/models --to cesium --cesium-gltf --dry-run   # to
```

### Meshy

Models you generated with Meshy's API can be copied out; nothing can be copied in, because the API only makes models. Meshy keeps generated files for 3 days (14 for Text to 3D on a Studio team), so copy new models soon. Each model is named after its prompt. Choose the file with `--format`: `glb` (default), `fbx`, `obj`, `usdz`, `stl` or `3mf`, among those the task made. `--meshy-previews` also copies Text to 3D previews that were later refined (command line only).

**In the app:** pick **Meshy** on From. The connect step asks for the **API key** (`msy_…`). [Guide](docs/help/connect-meshy.md).

```sh
export MESHY_API_KEY=msy_…
modelmover migrate --from meshy --to lepoly --library meshy --dry-run   # from only
```

### Tripo

Models you generated with Tripo's API can be copied out; nothing can be copied in. Tripo lists only the tasks of the API key you give it, so use the key you generated with. It keeps files for 7 days, and the app looks back 9; `--tripo-days` looks further (command line only). Tripo returns no prompt for past tasks, so models are named by kind, date and id.

**In the app:** pick **Tripo** on From. The connect step asks for the **API key**. [Guide](docs/help/connect-tripo.md).

```sh
export TRIPO_API_KEY=…
modelmover migrate --from tripo --to dropbox --dropbox-path /Tripo --dry-run   # from only
```

### Hyper3D Rodin

Models you generated with Rodin's API can be copied out; nothing can be copied in. The app finds them in your account's usage history, so any key of the account works. Rodin keeps files for 7 days, and the app looks back 8; `--rodin-days` looks further (command line only). Models are named by date and id.

**In the app:** pick **Hyper3D Rodin** on From. The connect step asks for the **API key**. [Guide](docs/help/connect-rodin.md).

```sh
export RODIN_API_KEY=…
modelmover migrate --from rodin --to local --to-dir ~/rodin --yes   # from only
```

### Google Drive

One folder of your My Drive, both ways. Each model is copied into its own folder under the one you choose, with its files, a thumbnail and a `model.json` written last. As a source, the app reads folders like these and loose model files, but only files you own: never Docs or files shared with you. You make the credentials yourself: an OAuth client and a refresh token from the OAuth Playground. Files a re-copy replaces go to the Drive trash.

**In the app:** pick **Google Drive**. The connect step asks for the **OAuth client id**, **OAuth client secret**, **Refresh token** and **Folder path or link (empty: My Drive)**. [Guide](docs/help/connect-gdrive.md).

```sh
export GDRIVE_CLIENT_ID=… GDRIVE_CLIENT_SECRET=… GDRIVE_REFRESH_TOKEN=…
modelmover migrate --from gdrive --gdrive-folder 3D/Models --to lepoly --library drive --dry-run   # from
modelmover migrate --from local --from-dir ~/models --to gdrive --gdrive-folder 3D/Models --dry-run   # to
```

### Dropbox

One Dropbox folder, both ways, laid out like Google Drive: one folder per model, with a `model.json` written last. You connect it with a small scoped app of your own: a refresh token with its app key and secret for long runs, or a generated access token, which lasts a few hours. Files a re-copy replaces go to Dropbox's Deleted files.

**In the app:** pick **Dropbox**. The connect step asks for the **Refresh token (or leave empty and give an access token)**, **App key (with a refresh token)**, **App secret (with a refresh token)**, **Access token (short runs only)** and **Folder (empty: the top)**. [Guide](docs/help/connect-dropbox.md).

```sh
export DROPBOX_REFRESH_TOKEN=… DROPBOX_APP_KEY=… DROPBOX_APP_SECRET=…   # or DROPBOX_ACCESS_TOKEN=…
modelmover migrate --from dropbox --dropbox-path /3D/Models --to local --to-dir ~/dropbox-copy --yes   # from
modelmover migrate --from meshy --to dropbox --dropbox-path /Meshy --dry-run                           # to
```

### Unity Asset Manager

As a source, the app reads every 3D Model asset of one Unity Cloud project, with its name, description, tags and collections. The files come from the asset's source dataset, so a glTF keeps its textures. As a destination, each model becomes a new 3D Model asset, sent through Unity's signed upload links, then finalized and submitted, and collections are matched or made by path.

**In the app:** pick **Unity Asset Manager**. The connect step asks for the **Service account key id**, **Secret key**, **Organization id** and **Project id (if the account reaches several)**. Reading only some collections is command line only (`--unity-collection`). [Guide](docs/help/connect-unity.md).

```sh
export UNITY_KEY_ID=… UNITY_SECRET_KEY=… UNITY_ORGANIZATION_ID=…
modelmover migrate --from unity --unity-project <id> --unity-collection Environment/Trees --to local --to-dir ~/unity --yes   # from
modelmover migrate --from fab --from-dir ~/FabExports --to unity --unity-project <id> --dry-run                           # to
```

### Thingiverse

The app copies only the things you designed, unpublished ones included, with every file as uploaded (STL, 3MF, SCAD, OBJ…). If the destination takes one file per model, it gets the largest model file. As a destination, new things stay unpublished and go in the category Other. It needs a user access token, which you copy from your browser's address bar after approving your own app; the App Token isn't enough.

**In the app:** pick **Thingiverse**. The connect step asks for the **User access token**. Publishing new things (`--publish`) and choosing their category (`--thingiverse-category`) are command line only. [Guide](docs/help/connect-thingiverse.md).

```sh
export THINGIVERSE_TOKEN=…
modelmover migrate --from thingiverse --to local --to-dir ~/thingiverse-backup --yes                 # from
modelmover migrate --from myminifactory --to thingiverse --thingiverse-category "3D Printing" --dry-run   # to (--publish)
```

### MyMiniFactory

The app copies only the objects you designed, private ones included, with every file. As a destination, new objects are private, at most 100 MB a file, and a model in a format MyMiniFactory doesn't take, such as a lone GLB, is refused. Like Thingiverse, it needs a user access token from your browser's address bar; MyMiniFactory's lasts about six hours, and a copy that stops can be run again to carry on.

**In the app:** pick **MyMiniFactory**. The connect step asks for the **User access token**. [Guide](docs/help/connect-myminifactory.md).

```sh
export MYMINIFACTORY_TOKEN=…
modelmover migrate --from myminifactory --to gdrive --gdrive-folder Prints --dry-run   # from
modelmover migrate --from thingiverse --to myminifactory --dry-run                    # to
```

## Your keys

You don't need a password manager. Use whichever of these suits you; [Keeping your keys](docs/help/keys.md) walks through each one.

- **Paste them in the app.** Run `modelmover` and paste each key when its connect step asks. They're forgotten when the program stops, unless you tick **Remember on this computer**.
- **Remember on this computer.** Ticked, a key is saved in the macOS Keychain, the Windows Credential Manager or the Linux Secret Service (`secret-tool`) once its connection works, and is ready next time, in the app, the command line and the MCP server. Off by default. You can keep several accounts per platform. `modelmover keys list` shows what is saved (never the keys), `modelmover keys forget <account|platform>` and `keys forget-all` remove them, and `--no-keychain` or `MODELMOVER_NO_KEYCHAIN=1` turns it off. Environment variables win over saved keys.
- **A `.env` file.** Copy `.env.example` to `.env`, fill in the keys you need, and run `chmod 600 .env`. It is read from the folder you run in, and git ignores it.
- **Environment variables for one command**, such as `LEPOLY_API_KEY=… modelmover list --from lepoly`.
- **From your phone.** A paired phone you allow to change accounts (Accounts → Phone remote → **Can change accounts**) can add or change a key; it travels to this computer only, over the remote's pinned TLS, and is kept as if pasted. See [Phone remote](docs/help/phone-remote.md).
- **Any password manager with a command-line tool.** The keys go in as environment variables, so none is written to a file:

```sh
op run --env-file=.env.1password -- modelmover      # 1Password: .env.1password holds op:// references only
bws run -- modelmover                               # Bitwarden Secrets Manager
doppler run -- modelmover                           # Doppler (or: infisical run -- modelmover)
LEPOLY_API_KEY="$(security find-generic-password -a "$USER" -s lepoly-api-key -w)" modelmover   # macOS Keychain
LEPOLY_API_KEY="$(pass show lepoly/api-key)" modelmover                                        # pass
```

Keys from the environment also fill in the app's connect steps, so you don't paste them again.

![The Accounts panel: two Sketchfab and two lepoly accounts, each Ready, with Edit, Add another and How keys are kept](docs/accounts.png)

## The app

The first time you open it, it walks you through five steps:

1. **Route.** Where your models are now and where the copies go, side by side. Platforms are grouped (marketplaces, 3D platforms, storage, AI generators), each side has a search box, and the To side lists only platforms that can receive models. **Ready** marks platforms whose keys are already set, and popular routes such as Sketchfab → lepoly fill in both sides with one click. A bar at the bottom shows what is copied and what arrives before you continue.
2. **Connect.** Each side has a step-by-step guide that links to the exact settings page, names the access the key needs, checks fields as you type, and explains every refusal in plain words. What each platform asks for is under [Connecting each platform](#connecting-each-platform).

   ![Connecting Sketchfab: the steps to get the API token on the left, the field to paste it into on the right](docs/connect.png)

3. **Check.** Limits and plans on both sides, what moves for this pair and what stays behind, and **Try a practice run**, which uploads nothing.

   ![Before anything moves: counts, limits on both sides, what moves and what stays behind, and a practice run listing what would be copied](docs/check.png)

4. **Pick and copy.** Filter by name, size or what is already there (**Already in** / **Probably in**, found by looking at the destination), pick models, choose the file format, and copy. Each card shows its model's progress.

   Big catalogs come in pages: switch between **Grid** and **List**, show 24 to 200 models per page, and move between pages from the top or the bottom. **Select all** picks every model, not only the page you see.

   ![Picking models: 62 Sketchfab models selected, filters above, and the lepoly plan, destination library, quality and format on the right](docs/pick.png)

   ![The list view on page 2 of 3, 24 models per page, with the pager and the page-size menu at the bottom](docs/catalog-list.png)

5. **Verify.** Checks that the counts match on the destination. It lists failures with **Retry failed only**, opens a sample in the 3D viewer, and exports the record as CSV.

   ![62 models copied from Sketchfab to lepoly, each card marked as in lepoly, with Verify on the right](docs/done.png)

For example, to copy Meshy generations to lepoly, pick **Meshy** on From and **lepoly** on To, paste the Meshy API key and the lepoly key, run the check, then choose a library and the models. To back up Thingiverse, pick **Thingiverse** and **Local folder**, paste the user access token, and give a folder.

Keys for any platform that are set in the environment when the app starts (see [Your keys](#your-keys)) are held for its connect step: its key fields say **•••••••• Leave empty to keep it**, and only the other fields, such as a bucket or folder, need filling in. A platform counts as set when all its keys are; Dropbox needs a refresh token with its app key, or an access token. If `SKETCHFAB_API_TOKEN` and `LEPOLY_API_KEY` are both set, the app skips the walkthrough and opens on the Move tab for Sketchfab → lepoly. Change the source or destination at any time from the header.

**Switching accounts.** After the first run, the header shows **From** and **To** switchers. Each lists your accounts grouped by platform (with **Ready**, **Key not working** or **Env**, and the model count when it is known), your recent routes, **Add account…** and **Manage accounts…**. Picking one switches at once, with no steps; a running copy is paused first, after asking. ⇄ swaps the two sides when models can go the other way. **Accounts**, beside Help, opens a panel where you add accounts (each key is tested before it is kept), rename them, give one a new key, turn Remember on or off, forget one, or forget every saved key. Keys from the environment show there read-only. The steps you have done stay clickable, so you can go back to Route, Connect or Check. After a restart, the app reconnects the last route used if both accounts are still there (saved, or from the environment). Recent routes are kept in this browser as account ids only, never keys.

![The To switcher open: Sketchfab and lepoly accounts grouped by platform, each marked Ready, with Add account and Manage accounts below](docs/accounts-switch.png)

Sketchfab → lepoly also has:

![Moving 62 models from Sketchfab to lepoly, 23 done: each card shows where its model is](docs/moving.png)

- **Optimized now, full quality later.** Send a lighter GLB now (textures at most 2048 px, simplified meshes) and keep the full-quality file. Later, send it as a new version of the same asset.

The **lepoly library tab** appears whenever you have a lepoly account, whatever the pair (named after the account, as **Library · name**, when you have several). Browse libraries, upload, rename and describe assets, manage versions and collections, and delete. Anything that deletes asks first.

The **3D viewer** opens any model, from either side of the move, without leaving the app. It can compare the original and the copy side by side, change the lighting, inspect textures and wireframes, measure, and save a screenshot.

![The 3D viewer on a table lamp, with the Look panel open: the model's Sketchfab settings on, environment, strength and lights](docs/viewer-look.png)

![The Materials tab: each of the lamp's three materials (brass, shade and bulb) with its settings](docs/viewer-materials.png)

**Phone remote** (Accounts → Phone remote, off until you turn it on) lets you watch a copy from your phone and start, pause or stop one, open a model's page and view it in 3D, while the phone is on the same Wi-Fi. Pair by scanning a QR code; remove a phone at any time. The phone never gets a key back: it sees platform names, models and progress; a phone you allow to change accounts can also send keys to this computer. See [Phone remote](docs/help/phone-remote.md); the protocol is [modelmover-remote/1](docs/remote-protocol.md).

## Common recipes

In the app, pick the first platform on **From** and the second on **To**. On the command line, set the keys named in brackets (see [Your keys](#your-keys)), run the command, and drop `--dry-run` once the practice run looks right.

- **Sketchfab → lepoly** (`SKETCHFAB_API_TOKEN`, `LEPOLY_API_KEY`): `modelmover migrate --from sketchfab --to lepoly --library my-assets --dry-run`
- **A folder → Google Drive** (`GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET`, `GDRIVE_REFRESH_TOKEN`): `modelmover migrate --from local --from-dir ~/models --to gdrive --gdrive-folder 3D/Models --dry-run`
- **Meshy generations → lepoly** (`MESHY_API_KEY`, `LEPOLY_API_KEY`): `modelmover migrate --from meshy --to lepoly --library meshy --dry-run`
- **Thingiverse → a local backup** (`THINGIVERSE_TOKEN`): `modelmover migrate --from thingiverse --to local --to-dir ~/thingiverse-backup --dry-run`
- **lepoly → Cloudflare R2** (`LEPOLY_API_KEY`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`): `modelmover migrate --from lepoly --to s3 --s3-endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com --s3-region auto --s3-bucket models --dry-run`
- **Polycam captures → Sketchfab drafts** (`POLYCAM_API_TOKEN`, `SKETCHFAB_API_TOKEN`): `modelmover migrate --from polycam --to sketchfab --dry-run`
- **A Fab export → Unity Asset Manager** (`UNITY_KEY_ID`, `UNITY_SECRET_KEY`, `UNITY_ORGANIZATION_ID`): `modelmover migrate --from fab --from-dir ~/FabExports --to unity --unity-project <id> --dry-run`
- **Dropbox → a Hugging Face dataset** (`DROPBOX_REFRESH_TOKEN`, `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, `HF_TOKEN`): `modelmover migrate --from dropbox --dropbox-path /3D --to huggingface --hf-repo you/3d-models --dry-run`
- **Thingiverse → MyMiniFactory** (`THINGIVERSE_TOKEN`, `MYMINIFACTORY_TOKEN`): `modelmover migrate --from thingiverse --to myminifactory --dry-run`

`modelmover list --from <platform>` (with the same options) lists the source's models first. Every other pair is put together the same way, from the commands in [Connecting each platform](#connecting-each-platform).

## Help

Press `?` anywhere in the app, or open `http://localhost:4949/help`. The help is searchable and works from the keyboard, and a `?` next to each field opens the article for it. The articles are plain Markdown in [docs/help](docs/help):

- getting started
- connecting each platform
- limits and plans
- what moves between each pair
- optimized now, full quality later
- the lepoly library
- the 3D viewer
- [troubleshooting](docs/help/troubleshooting.md), with a table of symptoms, causes and fixes
- privacy and security
- [security questions](docs/help/security-faq.md): where keys are kept, the link in your terminal, who can use the app
- FAQ
- the CLI reference

![The help panel open on Security questions: where keys are kept and whether they are encrypted](docs/help-security.png)

## Security

- **A session secret per launch.** At start the app makes a random 32-byte secret and prints it once, inside the link it opens (`http://localhost:4949/?token=…`). Opening the link turns it into an `HttpOnly`, `SameSite=Strict` cookie named after the port and redirects to the same page without it, so it leaves the address bar and history. Every `/api/` route, the 3D viewer's included, answers 401 without the cookie (or `Authorization: Bearer <secret>`, for scripts); the app's pages say to open the terminal's link. Static files (scripts, styles, icons) hold no data and stay public. The secret is compared in constant time, is new on every start (old cookies stop working), and appears in no other output, error or log. `MODELMOVER_TOKEN` sets a fixed one for automation: make it long and random. The command line and the MCP server don't use the HTTP API, so they need none of this.
- The local server listens on `127.0.0.1` only. It rejects requests whose `Host` or `Origin` isn't its own, so other sites can't reach it and DNS rebinding doesn't work. Requests that change anything must be JSON or carry the app’s own header.
- Keys and secrets stay in the server's memory. They are never written to a file and never sent back to the page; they are saved in the operating system's keychain only when you tick Remember on this computer, and only once the connection works. The keychain tools are run without a shell, and the key goes to them on standard input, not on the command line. They are also filtered out of every response, event stream, log line and CSV, and the tests check this.
- The page runs under a strict Content Security Policy and loads nothing from other sites. lepoly is reached through an allow-list of its documented API routes, on the server side.
- **Phone remote** is off by default. When on, it listens on the local network only, over TLS 1.3 with a certificate the phone pins from the pairing QR code. Pairing codes work once, for two minutes; phones get their own revocable tokens, stored only as hashes; the remote can never read a key; it can send one only when you allowed that phone to change accounts, and it can't change settings or the export folder. Details and threat model: [docs/remote-protocol.md](docs/remote-protocol.md).
- Markdown in the help is rendered by a small built-in renderer that allows no raw HTML and only safe links.

## Limits

- **Sketchfab** limits upload size and uploads per day by plan, and rate-limits its API. Uploads are processed by Sketchfab after they arrive.
- **lepoly** plans limit storage, the size of one file and the number of models a day. The app reads your plan before a move. At a daily limit it waits (with `--wait`) or stops cleanly; nothing is marked failed.
- **S3-compatible storage** takes objects up to 5 TiB. Large files are sent in parts.
- **Scenario** publishes no size limit. Files are sent in 16 MiB parts, and the app waits until Scenario has imported each one.
- **Polycam** needs an Enterprise plan with the API add-on. Each copy asks Polycam for an export, which usually takes under a minute.
- **echo3D** publishes no size limit. Conversions to GLB or USDZ count toward the account's storage and credits.
- **CGTrader** publishes no size or rate limits. A draft is never resent automatically, because the API can't tell a resent request from a new one: after an interrupted copy, check your drafts.
- **Autodesk Platform Services** publishes no object size limit. Transient buckets delete their files after 24 hours and temporary ones after 30 days; the app warns.
- **Hugging Face** takes files up to 500 GB. Private repos count toward the account's storage.
- **Cesium ion** counts uploads toward the account's storage, and tiling can take up to an hour for large models.
- **Meshy, Tripo and Rodin** keep generated files 3, 7 and 7 days. Older generations can't be copied.
- **Google Drive** takes files up to 5,120 GB and **Dropbox** up to 350 GB. A Drive refresh token made while the Google app is in Testing ends after 7 days.
- **Unity Asset Manager** publishes no size limit. Its search can take a moment to list a new asset.
- **Thingiverse** publishes no size limit and needs a category. **MyMiniFactory** takes at most 100 MB a file, and its token lasts about six hours.
- **A local folder** is limited only by the free space on the disk.

Short rate limits are waited out automatically. The full details are in [docs/platforms.md](docs/platforms.md#limits).

## What has been tested

Every platform passes the automated tests, which run against fake servers built from each platform's API documentation. Only two have also been tried with real accounts:

| Tested | Platforms |
| --- | --- |
| **With real accounts** | Sketchfab, lepoly |
| **Automated tests only** | Local folder, S3-compatible storage, Scenario, Polycam, echo3D, Fab, CGTrader, Autodesk Platform Services, Hugging Face, Cesium ion, Meshy, Tripo, Hyper3D Rodin, Google Drive, Dropbox, Unity Asset Manager, Thingiverse, MyMiniFactory |

The local-folder and Fab tests read and write real files on disk; the others talk to fake servers, so a real account may answer in ways the documentation doesn't describe. For any platform in the second row, start with `--dry-run` (or **Try a practice run** in the app), then copy a single model and check it before copying the rest. If something goes wrong, [open an issue](https://github.com/chrispmonkey/modelmover/issues) with what the app said.

## Development

```sh
npm test      # unit tests, plus runs against fake servers for each online platform
npm start     # the app
```

The code is in [`src/`](src):

| Path | What it is |
| --- | --- |
| `providers/` | One adapter per platform |
| `transfer.js` | The any-to-any queue |
| `migrator.js` | The Sketchfab → lepoly queue |
| `server.js` | The local app |
| `cli.js` | The command line |
| `runtime.js` | One app per user: the runtime file a second `modelmover` finds |

The interface is in [`web/`](web). The desktop app is in [`desktop/`](desktop) (its own `npm install` and `npm test`; see [its README](desktop/README.md)). [`packaging/homebrew/`](packaging/homebrew) holds a Homebrew formula template for the command line.

## License

Copyright 2026 Christopher Price. Apache License 2.0 (see [LICENSE](LICENSE) and [NOTICE](NOTICE)). Not affiliated with, endorsed by or sponsored by Sketchfab, Epic Games (Fab), lepoly, Scenario, Polycam, echo3D, CGTrader, Autodesk, Hugging Face, Cesium, Meshy, Tripo, Hyper3D (Rodin), Google, Dropbox, Unity, Thingiverse, MyMiniFactory, Amazon Web Services, Cloudflare, Backblaze or MinIO. All product names and trademarks belong to their owners and are used only to say which platforms the app works with.
