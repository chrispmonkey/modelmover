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
| `upgrade` | Sketchfab → lepoly only: sends the held-back full-quality files |
| `remove --models <ids> --yes` | Sketchfab → lepoly only: deletes moved models from lepoly |
| `restore-downloads` | Switches back any Sketchfab model `--temporarily-downloadable` left downloadable (a crash, a refused switch back). Uses the record kept with the copy records (and any an earlier version left in an export folder), whatever `--out` is. |
| `mcp` | Runs as an MCP server on stdin/stdout, for AI assistants ([guide](/help/mcp)) |
| `keys list` | The accounts saved in this computer's keychain: id, platform, name, who and when. Never a key. |
| `keys rename <account> <name>` | Gives a saved account (its id, or its current name) another name |
| `keys forget <account\|platform>` | Removes a saved account, or every saved account of a platform |
| `keys forget-all` | Removes every key Model Mover saved |
| `remote [status]` | Whether [Phone remote](/help/phone-remote) is on, where the running app listens, how many phones are paired |
| `remote on` / `remote off` | Turns Phone remote on or off (kept; a running app follows within a second). `--remote-port <n>` with `on` picks the port |
| `remote pair` | Shows a pairing QR code in the terminal (the app must be running with Phone remote on) and waits up to 2 minutes for the phone. Ctrl+C cancels the code |
| `remote devices` | The paired phones: id, name, platform, when paired and last seen |
| `remote revoke <id\|name>` | Removes a phone; its connections close at once |

## Choosing the pair

Name the pair with `--from` and `--to` (both: one alone is refused). With neither, the original pair, Sketchfab → lepoly, is used, so 1.0 scripts keep working. The platforms: `sketchfab`, `lepoly`, `scenario`, `polycam` (from only), `echo3d`, `fab` (from only), `cgtrader` (to only), `aps`, `huggingface`, `cesium`, `meshy`, `tripo`, `rodin` (from only), `gdrive`, `dropbox`, `unity`, `thingiverse`, `myminifactory`, `local` or `s3`.

The command line takes one project, collection, bucket, repo or folder per platform, so it refuses Sketchfab → Sketchfab and the same platform on both sides for Scenario, echo3D, Cesium ion, Unity, Thingiverse, MyMiniFactory, Autodesk Platform Services, Hugging Face, Google Drive, Dropbox and S3. Copy through a local folder instead (or, for S3, use the app).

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
| `--library <id, slug or name>` | lepoly as destination: the library (created if none has that name). lepoly as source: only these libraries (comma-separated). |
| `--publish`, `--private` | Sketchfab as destination: publish once processed; make the model private (Pro and up). Thingiverse as destination: `--publish` publishes new things. |

Credentials come from the environment, never from options, so they don't end up in your shell history:

| Variable | For |
| --- | --- |
| `SKETCHFAB_API_TOKEN` | Sketchfab |
| `LEPOLY_API_KEY` | lepoly |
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

Keys saved with the app's **Remember on this computer** are used too, from the OS keychain. The environment wins: a platform with any of its variables set takes nothing saved.

| Option | |
| --- | --- |
| `--source-account <name or id>`, `--destination-account <name or id>` | The saved account to copy from, and the one to copy to (names and ids: `modelmover keys list`). Needed only when several accounts of that platform are saved; with one, it is used. Its settings (an S3 bucket, endpoint, region and prefix, a Drive or Dropbox folder, a Hugging Face repo…) are used where you don't give the option. Refused for a folder (no keys), for a platform none is saved for, and when the environment sets that platform's keys. |
| `--no-keychain` | Don't read or save keys in the keychain for this run. `MODELMOVER_NO_KEYCHAIN=1` does the same. |

Other variables: `MODELMOVER_TOKEN` fixes the app's session secret for automation (the command line and the MCP server don't use it), and `MODELMOVER_OUT` is where the MCP server keeps its records.

## Moving

| Option | |
| --- | --- |
| `--dry-run` | Prints the practice run: what would move, be skipped or fail, and what each field becomes. Nothing is downloaded or uploaded. |
| `--models <id,id,…>` | Only these models (ids from `list`, or exact names). |
| `--format <format>` | Which file to take from the source, when it has several: Sketchfab `glb` (default), `source`, `gltf`, `usdz`; lepoly `original` (default) or `glb`; Polycam `glb` (default), `obj`, `fbx`, `usdz`, `stl`, `dae`, `ply`; echo3D `glb` (default), `original`, `usdz`; Meshy `glb` (default), `fbx`, `obj`, `usdz`, `stl`, `3mf` (those the task made). Cesium ion gives `glb`; the other sources give the files as they are. |
| `--yes` | Don't ask before copying (any pair but Sketchfab → lepoly asks first in a terminal) or before `remove`. |
| `--temporarily-downloadable` | **Beta**, Sketchfab as the source only. Models whose downloads are off are made downloadable just before their own download and switched back right after, one at a time; anyone who can see one can download it meanwhile, and each switch back can use a view-only credit. Before asking (in a terminal, unless `--yes`) it prints what it changes on your Sketchfab account, the view-only credits it may use against those left (only that many are switched) and the models that would be lent CC BY-NC-ND; `--dry-run` prints the same and changes nothing. Afterwards it prints the path of `sketchfab-changes.csv`, the record of every change. Not remembered between runs. [How it works](/help/faq#can-it-copy-models-sketchfab-wont-let-me-download). |
| `--wait` | At a daily limit, wait and carry on instead of stopping. |
| `--concurrency <n>` | Models in flight at once. Default 3 for Sketchfab → lepoly, 2 otherwise (at most 4). |
| `--out <dir>` | Where local copies go. Default `./modelmover-export` (or `./sketchfab-export`, if that's already there from 1.0). The records of what was copied are no longer kept here but in one place per user (`~/Library/Application Support/Model Mover/records` on a Mac, `%APPDATA%\Model Mover\records` on Windows, `~/.local/state/modelmover/records` on Linux; `MODELMOVER_STATE_DIR` moves it), so another `--out` or another starting folder still skips what was copied; records found in old export folders are brought in. |
| `--copy-again` | Copy models the destination already has (found by its records or by looking at the destination) instead of leaving them out. |
| `--no-check` | Don't look at the destination for copies the records don't know about; only the records count. |
| `--no-tags`, `--no-collections` | Leave tags out of descriptions; don't recreate collections. |
| `--no-keep`, `--optimize` | Sketchfab → lepoly: don't keep local copies; send a lighter GLB now and keep the full-quality file for `upgrade`. |
| `--port <n>`, `--no-open` | For the browser app. |
| `--new` | Start another copy of the browser app. Without it, `modelmover` started while one already runs (for you, on this computer) opens the running one instead of starting a second copy on the next port. |

## Examples

```sh
# Sketchfab → lepoly, as before
modelmover migrate --from sketchfab --to lepoly --library my-assets

# Sketchfab (Basic plan) → a folder, including models with downloads off: count, then copy
modelmover migrate --from sketchfab --to local --to-dir ~/sketchfab-backup --temporarily-downloadable --dry-run
modelmover migrate --from sketchfab --to local --to-dir ~/sketchfab-backup --temporarily-downloadable
modelmover restore-downloads   # only if a run said a model was left downloadable

# Back up everything in lepoly to a folder
modelmover migrate --from lepoly --to local --to-dir ~/lepoly-backup --yes

# What would a folder → R2 copy do?
S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=… modelmover migrate \
  --from local --from-dir ~/models --to s3 \
  --s3-endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com --s3-region auto \
  --s3-bucket models --s3-prefix sketchfab/ --dry-run

# Sketchfab → S3, only two models
modelmover migrate --from sketchfab --to s3 --s3-bucket my-bucket --s3-region eu-west-1 --models abc123,def456 --yes

# A Scenario project's 3D assets → lepoly
SCENARIO_API_KEY=… SCENARIO_API_SECRET=… modelmover migrate \
  --from scenario --scenario-project proj_… --to lepoly --library scenario-imports

# Polycam captures → a folder, as OBJ
POLYCAM_API_TOKEN=poly_… modelmover migrate --from polycam --format obj --to local --to-dir ~/polycam --yes

# A folder → an echo3D collection: see what would happen first
ECHO3D_API_KEY=… ECHO3D_CLIENT_ID=… ECHO3D_CLIENT_SECRET=… modelmover migrate \
  --from local --from-dir ~/models --to echo3d --dry-run

# Sketchfab → CGTrader drafts: practice run, then one model
CGTRADER_ACCESS_TOKEN=… modelmover migrate --from sketchfab --to cgtrader \
  --cgtrader-category furniture --cgtrader-subcategory chair --dry-run

# Recent Tripo generations → lepoly, looking back two weeks
TRIPO_API_KEY=… modelmover migrate --from tripo --tripo-days 14 --to lepoly --library tripo

# A Dropbox folder → an APS bucket
modelmover migrate --from dropbox --dropbox-path /3D/Models \
  --to aps --aps-bucket my-models --aps-create-bucket --dry-run

# A Unity project → Cesium ion, kept as glTF
modelmover migrate --from unity --unity-project … --to cesium --cesium-gltf --dry-run

# Two Sketchfab accounts saved: back up the one named Studio
modelmover keys list
modelmover migrate --from sketchfab --source-account Studio --to local --to-dir ~/studio-backup --yes
```

Exit code is 0 when every model arrived, 1 when some failed or the move stopped (or the keychain couldn't be used), 2 for a mistake in the command.
