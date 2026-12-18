# Model Mover

*Formerly **sketchfab-to-lepoly**. The old name still works as a command, and old links redirect here.*

Move your 3D models between 3D platforms, marketplaces, AI generators, cloud drives and storage: [Sketchfab](https://sketchfab.com), [Lepoly](https://lepoly.com), [Scenario](https://www.scenario.com), [Polycam](https://poly.cam), [echo3D](https://www.echo3d.com), [Fab](https://www.fab.com), [CGTrader](https://www.cgtrader.com), [Autodesk Platform Services](https://aps.autodesk.com), [Hugging Face](https://huggingface.co), [Cesium ion](https://ion.cesium.com), [Meshy](https://www.meshy.ai), [Tripo](https://www.tripo3d.ai), [Hyper3D Rodin](https://hyper3d.ai), Google Drive, Dropbox, [Unity Asset Manager](https://unity.com/products/asset-manager), [Thingiverse](https://www.thingiverse.com), [MyMiniFactory](https://www.myminifactory.com), local folders and S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). The files go with their names, descriptions, tags, licenses and collections. Sketchfab → Lepoly is the flagship pair and gets the most care, but any source can go to any destination.

Pick the models in a browser and watch each one travel: downloaded, uploaded, processed and ready. Everything is a copy: nothing on the source is ever deleted, changed or unpublished.

![Model Mover's first step: choose where your models are now, from Sketchfab, Lepoly, a local folder or S3-compatible storage](docs/start.png)

- **Runs on your computer.** Keys go only to the services they belong to. They are held in the program's memory, never written to disk, never sent back to the page, and forgotten when you stop it.
- **Shows you first.** A pre-flight check shows each side's limits, what each field becomes, and a practice run that lists what would be copied, skipped or refused. Nothing is downloaded or uploaded.
- **Safe to stop.** Pause, stop, close the terminal, run it again tomorrow: what already arrived is skipped, and nothing is created twice.
- **Knows your Lepoly plan.** It checks storage, the per-file limit and the daily allowance before anything moves. Every refusal comes with what it means and what to do.
- **No required dependencies.** Node.js and the code in this repository. The 3D viewer and the optimizer use optional packages ([three.js](https://threejs.org), [glTF Transform](https://gltf-transform.dev), [meshoptimizer](https://github.com/zeux/meshoptimizer), [sharp](https://sharp.pixelplumbing.com)) that `npm install` adds. Without them, everything else still works.

## Quick start

You need [Node.js](https://nodejs.org) 20.6 or newer.

```sh
npx github:chrispmonkey/modelmover
```

Your browser opens at `http://localhost:4949`. Pick where your models are and where they should go, connect both sides, check, pick models, and press **Copy**.

Or clone it:

```sh
git clone https://github.com/chrispmonkey/modelmover.git
cd modelmover
npm install   # optional: the 3D viewer and the optimizer
npm start
```

## Supported pairs

Some platforms can only be one side. Any source can go to any destination, except into the very same place: Sketchfab → Sketchfab isn't offered, and the command line takes one project, collection, bucket, repo or folder per platform (see [the CLI reference](docs/help/cli.md#choosing-the-pair)).

| Platform | Copy from | Copy to |
| --- | --- | --- |
| **Sketchfab** | Your models and collections (never purchases or likes) | New models, as drafts unless you publish them |
| **Lepoly** | Every asset of the libraries your key reaches | New assets in the library you choose |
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

### What has been tested

Every platform passes the automated tests, which run against fake servers built from each platform's API documentation. Only two have also been tried with real accounts:

| Tested | Platforms |
| --- | --- |
| **With real accounts** | Sketchfab, Lepoly |
| **Automated tests only** | Local folder, S3-compatible storage, Scenario, Polycam, echo3D, Fab, CGTrader, Autodesk Platform Services, Hugging Face, Cesium ion, Meshy, Tripo, Hyper3D Rodin, Google Drive, Dropbox, Unity Asset Manager, Thingiverse, MyMiniFactory |

The local-folder and Fab tests read and write real files on disk; the others talk to fake servers, so a real account may answer in ways the documentation doesn't describe. For any platform in the second row, start with `--dry-run` (or **Try a practice run** in the app), then copy a single model and check it before copying the rest. If something goes wrong, [open an issue](https://github.com/chrispmonkey/modelmover/issues) with what the app said.

Only your own models are read: on Sketchfab, never purchases or likes; on Thingiverse and MyMiniFactory, never likes, collections or purchases. On Sketchfab, new models arrive as drafts, and on Thingiverse unpublished, unless you ask to publish them. On CGTrader they always arrive as drafts, and on MyMiniFactory as private objects. On Lepoly they arrive in the library you choose, on Scenario and Unity in the project, and on echo3D in the collection. A folder, bucket, repo or drive gets one folder per model, with a `model.json` beside the files. What each field becomes, pair by pair, is in [docs/platforms.md](docs/platforms.md) and in the app's help.

## Connecting each platform

The app asks for each of these, says where to find it, and checks it before going on. On the command line, credentials come only from environment variables, never from options: set them in a `.env` file, pass them from a password manager, or set them for one command (see [Your keys](#your-keys)).

| Platform | What you need | Where to get it | Environment variables | Guide |
| --- | --- | --- | --- | --- |
| Sketchfab | API token | Settings → Password & API | `SKETCHFAB_API_TOKEN` | [connect-sketchfab](docs/help/connect-sketchfab.md) |
| Lepoly | API key (`lp_…`) | Space settings → API keys. Use the edit or manage preset to upload. | `LEPOLY_API_KEY` | [connect-lepoly](docs/help/connect-lepoly.md) |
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

### Scenario

Scenario keeps assets in projects. The app copies a project's 3D assets, uploaded or generated, and leaves its images, video and audio alone. Names, descriptions, tags and collections come along. As a destination, Scenario takes GLB, glTF, OBJ, FBX, STL, PLY and VOX files, and collections are matched by name in the project.

### Polycam

Polycam's API copies your captures out, but it can't take finished models in. The app copies every capture that has finished processing and has a mesh, so floor plans and Gaussian splats are left out. Polycam converts each one when it is copied: GLB by default, or `--format obj`, `fbx`, `usdz`, `stl`, `dae` or `ply`. Names, descriptions and tags come along. Polycam has no collections.

### echo3D

echo3D keeps content in collections. The app copies a collection's 3D models as GLB by default, converting them if echo3D hasn't already. Use `--format original` for the file as uploaded (an OBJ comes with its MTL and textures) or `--format usdz`. As a destination, each model becomes a new entry. echo3D has no name, description or tag fields, so the app sets `name`, `description` and `tags` as metadata keys on the entry, and reads them back when copying out.

### Fab

Fab has no API for your library. Export the assets from the Epic Games Launcher to a folder, then copy from that folder with `--from fab --from-dir <folder>`. Fab writes no names, tags or licenses beside the files, so each model is named after its file or folder. Nothing can be copied into Fab.

### CGTrader

CGTrader works only as a destination. Its API can search the marketplace but can't list the models on your own account, so there's nothing to copy out. Each model goes up as a **draft** in the category and subcategory you choose, free unless you set a price, with its file and thumbnail attached. The app never publishes: you check and publish each draft on CGTrader yourself. CGTrader needs at least five tags, so models with fewer get extra tags from their categories and name, and the practice run lists them. In the app, the category, subcategory, license and price are fields of the connect step; on the command line they are `--cgtrader-category`, `--cgtrader-subcategory`, `--cgtrader-license` and `--cgtrader-price`. CGTrader's API docs are old and partly contradictory.

### Autodesk Platform Services

Model Mover reads from and writes to a bucket in APS Object Storage (OSS) that your own APS application owns, with the same layout as S3: one folder per model with a `model.json`. Files go up and down through Autodesk's signed S3 links, in parts of 16 MiB. On the command line, `--aps-create-bucket` (with `--aps-region`) makes the bucket if it doesn't exist. ACC, BIM 360 and Fusion projects aren't supported, because they need a user sign-in, and files aren't translated with Model Derivative.

### Hugging Face

The app keeps models in one Hugging Face repo, a dataset repo by default (choose model in the app, or `--hf-type model`). Each model is a folder holding its files and a `model.json`, written as a single commit, so a folder is either complete or not there. If the repo doesn't exist yet, it is created as a private repo on the first copy. Large files go up through Git LFS, and the Hub moves them to its Xet storage afterwards. As a source, the app reads folders like these, and loose model files too. `--hf-prefix` names a folder in the repo and `--hf-branch` a branch other than `main`.

### Cesium ion

As a source, the app copies your own **glTF assets** as GLB, with their names, descriptions, attribution and labels. ion keeps 3D Tiles assets only as tiles, so there is no model file to copy out of them, and the app skips them along with terrain, imagery and Asset Depot assets. As a destination, each model becomes a new asset that ion tiles as 3D Tiles, or keeps as a glTF model with `--cesium-gltf` (command line only). The app follows each asset until ion has finished processing it. The Default Token can't list assets, so make your own.

### Meshy, Tripo and Hyper3D Rodin

Models you generated with these AI generators can be copied out, but nothing can be copied in, because their APIs make models and don't take finished ones. Only finished generations whose files the generator still keeps are found: 3 days on Meshy (14 for Text to 3D on a Studio team), and 7 days on Tripo and Rodin. Copy new models soon after making them. Meshy names each model after its prompt. Tripo and Rodin return no prompt for past tasks, so their models are named by kind, date and id. Tripo lists only the tasks of the API key you give it, so use the key you generated with. On the command line, `--meshy-previews` also copies Text to 3D previews that were later refined, and `--tripo-days` and `--rodin-days` look further back than the default 9 and 8 days.

### Google Drive and Dropbox

Both work as folders, both ways. Each model is copied into its own folder under the one you choose (`--gdrive-folder`, `--dropbox-path`), with its files, a thumbnail and a `model.json` written last. As a source, the app reads folders like these and loose model files. On Drive it reads only files you own in My Drive, never Docs or files shared with you. You make the credentials yourself and paste them in: for Drive, an OAuth client and a refresh token from the OAuth Playground; for Dropbox, a scoped app's refresh token and key, or a short-lived access token. Nothing is deleted for good: files a re-copy replaces go to the Drive trash or to Dropbox's Deleted files.

### Unity Asset Manager

As a source, the app reads every 3D Model asset of one Unity Cloud project, with its name, description, tags and collections. The files come from the asset's source dataset, so a glTF keeps its textures; `--unity-collection` reads only some collections. As a destination, each model becomes a new 3D Model asset, sent through Unity's signed upload links, then finalized and submitted, and collections are matched or made by path. Give the project id (`--unity-project`) when the service account reaches several projects.

### Thingiverse and MyMiniFactory

Both copy only the designs you made yourself. Every file of a thing or object goes with it, as uploaded (STL, 3MF, SCAD, OBJ…). If the destination takes one file per model, it gets the largest model file. On Thingiverse, new things stay unpublished unless you pass `--publish`, and go in the category Other unless you pass `--thingiverse-category` (both command line only). On MyMiniFactory, new objects are private, at most 100 MB a file, and a model in a format it doesn't take, such as a lone GLB, is refused. Both need a user access token, which you copy from your browser's address bar after approving your own app; MyMiniFactory's lasts about six hours.

## The app

The first time you open it, it walks you through six steps:

1. **From.** One card per platform, showing what it can be a source of.
2. **To.** The same cards, showing what each can receive.
3. **Connect.** Each side has a step-by-step guide that links to the exact settings page, names the access the key needs, checks fields as you type, and explains every refusal in plain words.
4. **Check.** Limits and plans on both sides, what moves for this pair and what stays behind, and **Try a practice run**, which uploads nothing.
5. **Pick and copy.** Filter by name, size or what has already arrived, pick models, choose the file format, and copy. Each card shows its model's progress.
6. **Verify.** Checks that the counts match on the destination. It lists failures with **Retry failed only**, opens a sample in the 3D viewer, and exports the record as CSV.

If `SKETCHFAB_API_TOKEN` and `LEPOLY_API_KEY` are set when it starts, the app skips the walkthrough and opens on the Move tab. Change the source or destination at any time from the menu in the header.

Sketchfab → Lepoly also has:

![Moving 69 models: each card shows where its model is between Sketchfab and Lepoly](docs/moving.png)

- **Optimized now, full quality later.** Send a lighter GLB now (textures at most 2048 px, simplified meshes) and keep the full-quality file. Later, send it as a new version of the same asset.
- **The Lepoly library tab.** Browse libraries, upload, rename and describe assets, manage versions and collections, and delete. Anything that deletes asks first.

The **3D viewer** opens any model, from either side of the move, without leaving the app. It can compare the original and the copy side by side, change the lighting, inspect textures and wireframes, measure, and save a screenshot.

## Help

Press `?` anywhere in the app, or open `http://localhost:4949/help`. The help is searchable and works from the keyboard, and a `?` next to each field opens the article for it. The articles are plain Markdown in [docs/help](docs/help):

- getting started
- connecting each platform
- limits and plans
- what moves between each pair
- optimized now, full quality later
- the Lepoly library
- the 3D viewer
- troubleshooting
- privacy and security
- FAQ
- the CLI reference

## Without the browser

```sh
# Sketchfab → Lepoly, the default pair
export SKETCHFAB_API_TOKEN=… LEPOLY_API_KEY=…
modelmover list
modelmover migrate --library my-assets --dry-run
modelmover migrate --library my-assets --optimize --wait
modelmover upgrade

# Back up a Lepoly space to a folder
modelmover migrate --from lepoly --to local --to-dir ~/lepoly-backup --yes

# A folder to Cloudflare R2: first see what would happen
export S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=…
modelmover migrate --from local --from-dir ~/models --to s3 \
  --s3-endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com --s3-region auto \
  --s3-bucket models --s3-prefix sketchfab/ --dry-run

# Scenario project → Lepoly
export SCENARIO_API_KEY=… SCENARIO_API_SECRET=…
modelmover list --from scenario --scenario-project proj_…
modelmover migrate --from scenario --scenario-project proj_… --to lepoly --library scenario-imports

# Polycam captures → a folder, as GLB
export POLYCAM_API_TOKEN=poly_…
modelmover migrate --from polycam --to local --to-dir ~/polycam-backup --yes

# Sketchfab → echo3D, practice run first
export ECHO3D_API_KEY=… ECHO3D_CLIENT_ID=… ECHO3D_CLIENT_SECRET=…
modelmover migrate --from sketchfab --to echo3d --dry-run

# Sketchfab → CGTrader drafts: practice run, then one model
export CGTRADER_ACCESS_TOKEN=…
modelmover migrate --from sketchfab --to cgtrader \
  --cgtrader-category furniture --cgtrader-subcategory chair --dry-run
modelmover migrate --from sketchfab --to cgtrader \
  --cgtrader-category furniture --cgtrader-subcategory chair --models abc123

# Recent Meshy generations → a folder
export MESHY_API_KEY=msy_…
modelmover migrate --from meshy --to local --to-dir ~/meshy --yes

# A Google Drive folder → a Hugging Face dataset repo
export GDRIVE_CLIENT_ID=… GDRIVE_CLIENT_SECRET=… GDRIVE_REFRESH_TOKEN=… HF_TOKEN=hf_…
modelmover migrate --from gdrive --gdrive-folder 3D/Models --to huggingface --hf-repo you/3d-models --dry-run

# Thingiverse → MyMiniFactory (new objects are private)
export THINGIVERSE_TOKEN=… MYMINIFACTORY_TOKEN=…
modelmover migrate --from thingiverse --to myminifactory --dry-run
```

(`npx github:chrispmonkey/modelmover` in place of `modelmover` if it isn't installed.)

| Option | |
| --- | --- |
| `--from`, `--to` | `sketchfab`, `lepoly`, `scenario`, `polycam` (from only), `echo3d`, `fab` (from only), `cgtrader` (to only), `aps`, `huggingface`, `cesium`, `meshy`, `tripo`, `rodin` (from only), `gdrive`, `dropbox`, `unity`, `thingiverse`, `myminifactory`, `local` or `s3`. Default: Sketchfab → Lepoly. |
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
| `--library` | Lepoly as destination: the library, created if none has that name. Lepoly as source: only these libraries. |
| `--dry-run` | The practice run: what would move, be skipped or fail, and what each field becomes. |
| `--models` | Only these models, by id or exact name. |
| `--format` | Sketchfab `glb`, `source`, `gltf` or `usdz`. Lepoly `original` or `glb`. Polycam `glb`, `obj`, `fbx`, `usdz`, `stl`, `dae` or `ply`. echo3D `glb`, `original` or `usdz`. Meshy `glb`, `fbx`, `obj`, `usdz`, `stl` or `3mf` (those the task made). Cesium ion `glb`. The others send the files as they are. |
| `--yes`, `--wait` | Don't ask before copying (or before `remove`). Wait out daily limits instead of stopping. |
| `--publish`, `--private` | Sketchfab as destination. `--publish` also publishes new Thingiverse things. |
| `--out`, `--concurrency`, `--no-tags`, `--no-collections`, `--no-keep`, `--optimize`, `--port`, `--no-open` | See `--help`. |

Keys come only from the environment (a `.env` file, a password manager, or variables you set), never from options, so they stay out of your shell history. See [Your keys](#your-keys). The exit code is 0 when every model arrived, 1 when some failed or the move stopped, and 2 for a mistake in the command. `--help` and [the CLI reference](docs/help/cli.md) have the rest.

### Your keys

You don't need a password manager. Use whichever of these suits you; [Keeping your keys](docs/help/keys.md) walks through each one.

- **Paste them in the app.** Run `modelmover` and paste each key when its connect step asks. Nothing is saved; they're forgotten when the program stops.
- **A `.env` file.** Copy `.env.example` to `.env`, fill in the keys you need, and run `chmod 600 .env`. It is read from the folder you run in, and git ignores it.
- **Environment variables for one command**, such as `LEPOLY_API_KEY=… modelmover list --from lepoly`.
- **Any password manager with a command-line tool.** The keys go in as environment variables, so none is written to a file:

```sh
op run --env-file=.env.1password -- modelmover      # 1Password: .env.1password holds op:// references only
bws run -- modelmover                               # Bitwarden Secrets Manager
doppler run -- modelmover                           # Doppler (or: infisical run -- modelmover)
LEPOLY_API_KEY="$(security find-generic-password -a "$USER" -s lepoly-api-key -w)" modelmover   # macOS Keychain
LEPOLY_API_KEY="$(pass show lepoly/api-key)" modelmover                                        # pass
```

Keys from the environment also fill in the app's connect steps, so you don't paste them again.

## Security

- The local server listens on `127.0.0.1` only. It rejects requests whose `Host` or `Origin` isn't its own, so other sites can't reach it and DNS rebinding doesn't work. Requests that change anything must be JSON or carry the app’s own header.
- Keys and secrets stay in the server's memory. They are never written to disk and never sent back to the page. They are also filtered out of every response, event stream, log line and CSV, and the tests check this.
- The page runs under a strict Content Security Policy and loads nothing from other sites. Lepoly is reached through an allow-list of its documented API routes, on the server side.
- Markdown in the help is rendered by a small built-in renderer that allows no raw HTML and only safe links.

## Limits

- **Sketchfab** limits upload size and uploads per day by plan, and rate-limits its API. Uploads are processed by Sketchfab after they arrive.
- **Lepoly** plans limit storage, the size of one file and the number of models a day. The app reads your plan before a move. At a daily limit it waits (with `--wait`) or stops cleanly; nothing is marked failed.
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
| `migrator.js` | The Sketchfab → Lepoly queue |
| `server.js` | The local app |
| `cli.js` | The command line |

The interface is in [`web/`](web).

## License

Apache License 2.0 (see [LICENSE](LICENSE)). Not affiliated with Sketchfab, Epic Games or Lepoly.
