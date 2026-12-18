# CLI reference

Everything the app does can run in a terminal, for scripts or very large moves.

```sh
npx github:chrispmonkey/modelmover <command> [options]
```

## Commands

| Command | What it does |
| --- | --- |
| `app` (default) | Starts the app and opens it in your browser |
| `list` | Lists the source's models, their ids and sizes |
| `migrate` | Copies models from the source to the destination |
| `upgrade` | Sketchfab → Lepoly only: sends the held-back full-quality files |
| `remove --models <ids> --yes` | Sketchfab → Lepoly only: deletes moved models from Lepoly |
| `mcp` | Runs as an MCP server on stdin/stdout, for AI assistants ([guide](/help/mcp)) |

## Choosing the pair

The default is Sketchfab → Lepoly. Name another with `--from` and `--to`: `sketchfab`, `lepoly`, `scenario`, `polycam` (from only), `echo3d`, `fab` (from only), `cgtrader` (to only), `aps`, `huggingface`, `cesium`, `meshy`, `tripo`, `rodin` (from only), `gdrive`, `dropbox`, `unity`, `thingiverse`, `myminifactory`, `local` or `s3`.

The command line takes one project, collection, bucket, repo or folder per platform, so it refuses Sketchfab → Sketchfab and the same platform on both sides for Scenario, echo3D, Cesium ion, Autodesk Platform Services, Hugging Face, Google Drive, Dropbox and S3. Copy through a local folder instead (or, for S3, use the app).

The adapters for CGTrader, Autodesk Platform Services, Hugging Face, Cesium ion, Meshy, Tripo, Rodin, Google Drive, Dropbox, Unity, Thingiverse and MyMiniFactory haven't been tried against live accounts yet. Start with `--dry-run`, then `--models` with one model.

| Option | |
| --- | --- |
| `--from <provider>`, `--to <provider>` | Where models come from and go. |
| `--from-dir <path>`, `--to-dir <path>` | The local folder (or `.zip` to read) for a `local` side. |
| `--s3-bucket <name>` | The bucket for an `s3` side. |
| `--s3-endpoint <url>` | The endpoint; leave out for AWS. |
| `--s3-region <region>` | The region, `auto` for R2. |
| `--s3-prefix <prefix>` | The folder inside the bucket. |
| `--scenario-project <proj_…>` | The Scenario project, when the key reaches several. |
| `--cgtrader-category <slug>`, `--cgtrader-subcategory <slug>` | CGTrader as destination: where the drafts go, such as `furniture` and `chair`. Required. |
| `--cgtrader-license <license>` | `royalty_free` (default), `editorial` or `custom`. |
| `--cgtrader-price <usd>` | The price of each draft. Default 0 (free). |
| `--aps-bucket <key>`, `--aps-prefix <prefix>` | The APS bucket key (or `APS_BUCKET`) and the folder inside it. |
| `--aps-create-bucket`, `--aps-region <region>` | APS as destination: make the bucket if it doesn't exist, in this region (`US`, `EMEA`, …). |
| `--hf-repo <owner/name>` | The Hugging Face repo (or `HF_REPO`). |
| `--hf-type <type>`, `--hf-prefix <folder>`, `--hf-branch <branch>` | The repo type, `dataset` (default) or `model`; a folder in it, and a branch (default `main`). |
| `--cesium-gltf` | Cesium ion as destination: keep models as glTF instead of tiling them as 3D Tiles. |
| `--meshy-previews` | Meshy as source: also copy Text to 3D previews that were later refined. |
| `--tripo-days <n>`, `--rodin-days <n>` | How many days back to look. Default 9 for Tripo and 8 for Rodin; both keep files 7 days. |
| `--gdrive-folder <path, id or link>` | The Google Drive folder (or `GDRIVE_FOLDER`). Default: the top of My Drive. |
| `--dropbox-path </path>` | The Dropbox folder (or `DROPBOX_PATH`). Default: the top. |
| `--unity-project <id>` | The Unity project (or `UNITY_PROJECT_ID`), when the service account reaches several. |
| `--unity-collection <path,…>` | Unity as source: only these collections. |
| `--thingiverse-category <name>` | Thingiverse as destination: the category for new things. Default Other. |
| `--library <id, slug or name>` | Lepoly as destination: the library (created if none has that name). Lepoly as source: only these libraries (comma-separated). |
| `--publish`, `--private` | Sketchfab as destination: publish once processed; make the model private (Pro and up). Thingiverse as destination: `--publish` publishes new things. |

Credentials come from the environment, never from options, so they don't end up in your shell history:

| Variable | For |
| --- | --- |
| `SKETCHFAB_API_TOKEN` | Sketchfab |
| `LEPOLY_API_KEY` | Lepoly |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | S3-compatible storage |
| `SCENARIO_API_KEY`, `SCENARIO_API_SECRET` | Scenario |
| `POLYCAM_API_TOKEN` | Polycam |
| `ECHO3D_API_KEY`, `ECHO3D_CLIENT_ID`, `ECHO3D_CLIENT_SECRET` | echo3D |
| `CGTRADER_ACCESS_TOKEN` | CGTrader |
| `APS_CLIENT_ID`, `APS_CLIENT_SECRET` | Autodesk Platform Services |
| `HF_TOKEN` (or `HUGGING_FACE_HUB_TOKEN`) | Hugging Face |
| `CESIUM_ION_TOKEN` | Cesium ion |
| `MESHY_API_KEY` | Meshy |
| `TRIPO_API_KEY` | Tripo |
| `RODIN_API_KEY` | Hyper3D Rodin |
| `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET`, `GDRIVE_REFRESH_TOKEN` | Google Drive |
| `DROPBOX_REFRESH_TOKEN`, `DROPBOX_APP_KEY`, `DROPBOX_APP_SECRET`, or `DROPBOX_ACCESS_TOKEN` for a short run | Dropbox |
| `UNITY_KEY_ID`, `UNITY_SECRET_KEY`, `UNITY_ORGANIZATION_ID` | Unity Asset Manager |
| `THINGIVERSE_TOKEN` | Thingiverse |
| `MYMINIFACTORY_TOKEN` | MyMiniFactory |

A `.env` file in the current folder is read too; `.env.example` lists every variable. To pass keys from a password manager (1Password, Bitwarden, Doppler, macOS Keychain, pass…) or without one, see [Keeping your keys](/help/keys).

## Moving

| Option | |
| --- | --- |
| `--dry-run` | Prints the practice run: what would move, be skipped or fail, and what each field becomes. Nothing is downloaded or uploaded. |
| `--models <id,id,…>` | Only these models (ids from `list`, or exact names). |
| `--format <format>` | Which file to take from the source, when it has several: Sketchfab `glb` (default), `source`, `gltf`, `usdz`; Lepoly `original` (default) or `glb`; Polycam `glb` (default), `obj`, `fbx`, `usdz`, `stl`, `dae`, `ply`; echo3D `glb` (default), `original`, `usdz`; Meshy `glb` (default), `fbx`, `obj`, `usdz`, `stl`, `3mf` (those the task made). Cesium ion gives `glb`; the other sources give the files as they are. |
| `--yes` | Don't ask before copying (any pair but Sketchfab → Lepoly asks first in a terminal) or before `remove`. |
| `--wait` | At a daily limit, wait and carry on instead of stopping. |
| `--concurrency <n>` | Models in flight at once. Default 3 for Sketchfab → Lepoly, 2 otherwise (at most 4). |
| `--out <dir>` | Where local copies and the records go. Default `./modelmover-export` (or `./sketchfab-export`, if that's already there from 1.0). |
| `--no-tags`, `--no-collections` | Leave tags out of descriptions; don't recreate collections. |
| `--no-keep`, `--optimize` | Sketchfab → Lepoly: don't keep local copies; send a lighter GLB now and keep the full-quality file for `upgrade`. |
| `--port <n>`, `--no-open` | For the browser app. |

## Examples

```sh
# Sketchfab → Lepoly, as before
modelmover migrate --library my-assets

# Back up everything in Lepoly to a folder
modelmover migrate --from lepoly --to local --to-dir ~/lepoly-backup --yes

# What would a folder → R2 copy do?
S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… modelmover migrate \
  --from local --from-dir ~/models --to s3 \
  --s3-endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com --s3-region auto \
  --s3-bucket models --s3-prefix sketchfab/ --dry-run

# Sketchfab → S3, only two models
modelmover migrate --to s3 --s3-bucket my-bucket --s3-region eu-west-1 --models abc123,def456 --yes

# A Scenario project's 3D assets → Lepoly
SCENARIO_API_KEY=… SCENARIO_API_SECRET=… modelmover migrate \
  --from scenario --scenario-project proj_… --to lepoly --library scenario-imports

# Polycam captures → a folder, as OBJ
POLYCAM_API_TOKEN=poly_… modelmover migrate --from polycam --format obj --to local --to-dir ~/polycam --yes

# A folder → an echo3D collection: see what would happen first
ECHO3D_API_KEY=… ECHO3D_CLIENT_ID=… ECHO3D_CLIENT_SECRET=… modelmover migrate \
  --from local --from-dir ~/models --to echo3d --dry-run

# Sketchfab → CGTrader drafts: practice run, then one model
CGTRADER_ACCESS_TOKEN=… modelmover migrate --to cgtrader \
  --cgtrader-category furniture --cgtrader-subcategory chair --dry-run

# Recent Tripo generations → Lepoly, looking back two weeks
TRIPO_API_KEY=… modelmover migrate --from tripo --tripo-days 14 --to lepoly --library tripo

# A Dropbox folder → an APS bucket
modelmover migrate --from dropbox --dropbox-path /3D/Models \
  --to aps --aps-bucket my-models --aps-create-bucket --dry-run

# A Unity project → Cesium ion, kept as glTF
modelmover migrate --from unity --unity-project … --to cesium --cesium-gltf --dry-run
```

Exit code is 0 when every model arrived, 1 when some failed or the move stopped, 2 for a mistake in the command.
