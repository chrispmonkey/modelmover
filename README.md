# Sketchfab → Lepoly

Move your 3D models from [Sketchfab](https://sketchfab.com) to [Lepoly](https://lepoly.com): the files, their names, descriptions, tags and licenses, and your collections. Pick the models in a browser and watch each one travel: downloaded from Sketchfab, uploaded to Lepoly, processed and ready. Then manage them in Lepoly from the same app: everything the Lepoly API can do, it can do.

![Moving 69 models: each card shows where its model is between Sketchfab and Lepoly](docs/moving.png)

- **Runs on your computer.** Your keys go to Sketchfab and Lepoly and nowhere else, and are forgotten when you stop the program.
- **Knows your Lepoly plan.** Before anything moves it checks your plan's storage, per-file limit and daily allowance, and says what won't fit. Every refusal from Lepoly comes with what it means and what to do.
- **Optimized now, full quality later.** Send a lighter GLB that fits a small plan, keep the full-quality file, and send it as a new version of the same asset when you have room.
- **Full control.** Choose exactly which models move; filter by size or by what's already in Lepoly; remove models from Lepoly; and manage libraries, collections, assets and versions in the Lepoly tab.
- **No required dependencies.** Node.js and the code in this repository. Optimizing uses optional packages ([glTF Transform](https://gltf-transform.dev), [meshoptimizer](https://github.com/zeux/meshoptimizer), [sharp](https://sharp.pixelplumbing.com)) that install with it; without them everything else still works.
- **Safe to stop.** Pause, close the terminal, run it again tomorrow: models already in Lepoly are skipped, and nothing is ever created twice.
- **Keeps a copy.** Every file, its Sketchfab metadata and thumbnail are saved locally next to a manifest that maps each Sketchfab model to its Lepoly asset.

## Quick start

You need [Node.js](https://nodejs.org) 20.6 or newer.

```sh
npx github:chrispmonkey/sketchfab-to-lepoly
```

Your browser opens at `http://localhost:4949`. Paste two keys, choose your models, and press **Move**.

| Key | Where to get it |
| --- | --- |
| Sketchfab API token | Sketchfab → [Settings → Password & API](https://sketchfab.com/settings/password) |
| Lepoly API key | Lepoly → your space's settings → **API keys**. Create an **edit** or **manage** key: a read key can't upload. |

Or clone it:

```sh
git clone https://github.com/chrispmonkey/sketchfab-to-lepoly.git
cd sketchfab-to-lepoly
npm start
```

## What moves

| On Sketchfab | In Lepoly |
| --- | --- |
| The model file | A new asset in the library you choose (GLB by default; see Formats) |
| Name | Name |
| Description | Description, followed by a line with where it came from |
| Tags, categories, license | Appended to the description. Lepoly has no tag field, and its search reads descriptions. |
| Collections | Collections of the same name in the library, holding the models that moved |
| Private, draft or published | Private, like every new Lepoly asset |

Things Lepoly has no place for (likes, views, comments, annotations, the viewer's camera and lighting) stay on Sketchfab. The full Sketchfab metadata of each model is kept in `sketchfab.json` beside its local copy.

### Formats

| Format | What you get |
| --- | --- |
| **GLB** (default) | One file with its textures inside. Lepoly reads it directly, so it's the most reliable choice. |
| **Original upload** | The file you gave Sketchfab, usually a zip. Highest fidelity, if Lepoly can read what's inside. |
| **glTF** | glTF with separate textures, in one zip. |

When the format you chose doesn't exist for a model, the next one Lepoly accepts is sent instead, and the card says so.

## Lepoly plans and limits

Lepoly's plans limit storage, the size of one file and the models a space takes per day. The API has no route that reports a plan, so the app finds out the way Lepoly documents as free: it announces a file larger than any plan takes, which Lepoly checks against the plan before a single byte moves and does not count as a model, and reads the refusal. From that it knows your plan and whether your space is over it.

| Before a move | What the app does |
| --- | --- |
| Space over its plan (read-only) | Says so at the top, disables Move, and offers Compare plans, Check again, and a shortcut to the models already in Lepoly so you can remove some |
| A file over the per-file limit | Tags the model "Over plan limit" and skips its download; optimizing may bring it under |
| Selection bigger than the plan's storage | Warns, and suggests optimizing or moving fewer |
| More models than the daily allowance | Says how many days it takes |

| During a move | |
| --- | --- |
| `PLAN_DAILY_MODEL_UPLOADS_REACHED`, `API_QUOTA_EXCEEDED` | The move waits and carries on by itself when Lepoly accepts models again (the app checks hourly; the API quota at 00:00 UTC). The model that hit the limit keeps its upload, so the retry costs one request. |
| `PLAN_STORAGE_QUOTA_EXCEEDED`, `PLAN_SPACE_OVER_PLAN` | The move stops before the next model; nothing is marked failed. Upgrade, optimize or remove models, then Resume. |
| `PLAN_UPLOAD_TOO_LARGE` | That model fails with the limit named; the rest carry on. |

Plan numbers come from [lepoly.com/pricing](https://lepoly.com/pricing) (December 2026) and are used only to warn early; Lepoly's own answer always wins. Sizes are in binary units, as Lepoly counts them (500 MB = 500 × 1024² bytes).

## Optimized now, full quality later

Choose **Optimized now, full quality later** (or `--optimize`) and each model goes up as a lighter GLB:

- textures resized to at most 2048 px, in their original format;
- meshes simplified as far as they go without moving the surface more than 0.05% of the model's size, with the edges of texture islands locked so textures don't smear;
- plain glTF, with no Draco, Meshopt or WebP extension, so anything that reads GLB reads it.

On 1M-triangle shoe scans from Sketchfab it takes a 35 MB file to about 17 MB (450 k triangles) in a second or two, and side by side the result is hard to tell from the original. Most scans' weight is in the mesh, so the saving depends on how dense it is; a model that is mostly texture shrinks only if its textures are over 2048 px. The full-quality file stays in the export folder whatever "Keep a copy" says, and the manifest remembers it. When your plan has room, **Send full quality** (or `sketchfab-to-lepoly upgrade`) uploads it as a new version of the same asset, publishes it and makes it current; the optimized version stays in the asset's history.

## Your Lepoly library

The **Lepoly library** tab works on everything the key can reach, through every route of the [Lepoly API](https://api.lepoly.com/v1/quickstart): browse and search libraries; create libraries and delete empty ones; upload new models from your computer; rename assets and edit their descriptions; list versions, upload a new one, publish a draft, make a version current, delete one, and download any version's GLB or original; create, rename and delete collections and add or take out assets; delete assets. Anything that deletes asks first, names what goes, and says it can't be undone. A `manage` key unlocks all of it; an `edit` key can't delete.

## 3D viewer

Open any model in 3D without leaving the app. On the **Move** tab, the cube on a card's picture shows the Sketchfab original; once the model is in Lepoly, the button beside it puts the original and the Lepoly copy side by side with their cameras linked. On the **Lepoly library** tab, the cube on a card shows the current version, each version in a model's panel has **View in 3D**, and **Compare versions** puts two of them side by side.

- **Look around.** Drag to turn, right-drag or two fingers to move, scroll or pinch to zoom; double-click to focus on a point. Front, back, side, top and three-quarter views, orthographic, field of view, turn by itself.
- **Light and background.** Six built-in environments (no downloads), turn the light, exposure, tone mapping (Neutral, AgX, ACES), a soft ground shadow, and a neutral, gradient, environment, solid or transparent background.
- **Inspect.** Lit, clay, matcap, normals, UV checker and wireframe, a wireframe over the model, and each texture channel on its own (base colour, metalness, roughness, normal, occlusion, emissive). The **Info** tab lists file size, triangles, vertices, meshes, materials, every texture with its size and format, animations, real-world size and the glTF extensions; the **Scene** tab hides parts and highlights a material's meshes.
- **Measure and capture.** Grid, axes, bounding box and dimensions; click two points to measure between them; play animations; save a PNG at up to 4K, with a transparent background if you like. Press <kbd>?</kbd> for every shortcut.

The viewer reads the copy in the export folder when there is one, so looking costs nothing. A model not downloaded yet is fetched from Sketchfab once and kept there, and the move later reuses it. A Lepoly version is read from its GLB or, before Lepoly has prepared one, from its original file. Nothing is uploaded or changed.

The viewer runs on [three.js](https://threejs.org), an optional dependency that `npm install` adds and the app serves itself, so the page still loads nothing from other sites. Without it the app works as before, minus the 3D buttons, and the terminal says how to turn it on.

## Keep your keys in 1Password

Save the keys as 1Password items, then point a `.env` file at them with [secret references](https://developer.1password.com/docs/cli/secret-references/):

```sh
# .env.1password (references only, safe to keep)
SKETCHFAB_API_TOKEN="op://Private/Sketchfab API token/credential"
LEPOLY_API_KEY="op://Private/Lepoly API key/credential"
```

```sh
op run --env-file=.env.1password -- npx github:chrispmonkey/sketchfab-to-lepoly
```

The app reads both variables at start and skips the connect screen. A plain `.env` file in the current folder works too; never commit one with real values.

## Without the browser

```sh
export SKETCHFAB_API_TOKEN=… LEPOLY_API_KEY=…

npx github:chrispmonkey/sketchfab-to-lepoly list                      # your models and their sizes
npx github:chrispmonkey/sketchfab-to-lepoly migrate --dry-run          # what would move
npx github:chrispmonkey/sketchfab-to-lepoly migrate --library my-assets
npx github:chrispmonkey/sketchfab-to-lepoly migrate --optimize --wait  # lighter files; wait out daily limits
npx github:chrispmonkey/sketchfab-to-lepoly upgrade                    # send the held-back full-quality files
npx github:chrispmonkey/sketchfab-to-lepoly remove --models <uid> --yes  # delete moved models from Lepoly
```

| Option | |
| --- | --- |
| `--library <id, slug or name>` | The Lepoly library. Created if no library has that name. Optional when you have exactly one. |
| `--format glb\|source\|gltf\|usdz` | Which Sketchfab file to send. Default `glb`. |
| `--models <uid,uid,…>` | Only these models. |
| `--out <dir>` | Where copies and the manifest go. Default `./sketchfab-export`. |
| `--no-keep` | Don't keep local copies (the manifest is still written). |
| `--no-tags`, `--no-collections` | Leave tags out of descriptions; don't recreate collections. |
| `--optimize` | Send a lighter GLB now; keep the full-quality file for `upgrade`. |
| `--wait` | At a daily limit, wait and carry on instead of stopping. |
| `--yes` | Confirm `remove`. |
| `--concurrency <n>` | Models in flight at once. Default 3. |
| `--port <n>`, `--no-open` | For the browser app. |

## Stopping, resuming and limits

- **Pause** finishes the models in flight and stops there. Nothing is half-sent.
- Closing the tab doesn't stop anything: the terminal does the work. Open the page again to see where it is.
- Every model that lands is recorded in `manifest.json`. On the next run, models already in that library are skipped after checking they still exist in Lepoly.
- Uploads use Lepoly's idempotency keys, so a retry after a dropped connection can't create a duplicate asset.
- Plan limits stop the queue without failing models; see [Lepoly plans and limits](#lepoly-plans-and-limits).
- Short rate limits from either service are waited out automatically.

## Troubleshooting

| You see | What to do |
| --- | --- |
| "Sketchfab did not accept this token." | Copy the token again from Settings → Password & API. |
| "This Lepoly key can only read." | Create a key with the edit or manage preset. |
| "No download on Sketchfab" | Sketchfab has no processed file for that model (often an upload that failed processing). Re-upload it on Sketchfab, or upload the original to Lepoly by hand. |
| `ingest.*` failures | Lepoly couldn't read the file. Try another format for that model (GLB is the most reliable). |
| Anything else | Each failed card shows the error code and Lepoly's request id; quote the request id to Lepoly support. |

## How it works

For each model, three steps, the three segments on each card:

1. **Download.** `GET /v3/models/{uid}/download` on Sketchfab returns signed URLs valid for about five minutes; the chosen file is streamed to disk.
2. **Upload.** `POST /libraries/{id}/uploads` on Lepoly announces the file. The bytes go straight to Lepoly's storage, in one PUT up to 64 MiB, in parts above. Then `POST /libraries/{id}/assets` creates the asset with its name and description.
3. **Process.** The asset's version is polled until Lepoly reports `ready`, while the next model starts downloading.

After the last model, collections are created and filled. The code is in [`src/`](src): `sketchfab.js` and `lepoly.js` are the two API clients, `migrator.js` the queue, `server.js` the local app, and [`web/`](web) the interface.

The local server listens on `127.0.0.1` only, rejects requests whose `Host` or `Origin` isn't its own (no DNS rebinding, no cross-site requests), and serves the page with a strict Content Security Policy. The Lepoly tab reaches Lepoly through `/api/lepoly/…`, an allow-list of the API's documented routes on that server: the key never reaches the browser.

## Development

```sh
npm test      # unit tests, plus an end-to-end run against fake Sketchfab, Lepoly and S3 servers
npm start     # the app
```

## License

Apache License 2.0 (see [LICENSE](LICENSE)). Not affiliated with Sketchfab, Epic Games or Lepoly.
