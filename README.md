# Sketchfab → Lepoly

Move your 3D models from [Sketchfab](https://sketchfab.com) to [Lepoly](https://lepoly.com): the files, their names, descriptions, tags and licenses, and your collections. Pick the models in a browser and watch each one travel: downloaded from Sketchfab, uploaded to Lepoly, processed and ready.

![Moving 69 models: each card shows where its model is between Sketchfab and Lepoly](docs/moving.png)

- **Runs on your computer.** Your keys go to Sketchfab and Lepoly and nowhere else, and are forgotten when you stop the program.
- **Zero dependencies.** Node.js and the code in this repository, nothing else. Read every line that touches your keys.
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
```

| Option | |
| --- | --- |
| `--library <id, slug or name>` | The Lepoly library. Created if no library has that name. Optional when you have exactly one. |
| `--format glb\|source\|gltf\|usdz` | Which Sketchfab file to send. Default `glb`. |
| `--models <uid,uid,…>` | Only these models. |
| `--out <dir>` | Where copies and the manifest go. Default `./sketchfab-export`. |
| `--no-keep` | Don't keep local copies (the manifest is still written). |
| `--no-tags`, `--no-collections` | Leave tags out of descriptions; don't recreate collections. |
| `--concurrency <n>` | Models in flight at once. Default 3. |
| `--port <n>`, `--no-open` | For the browser app. |

## Stopping, resuming and limits

- **Pause** finishes the models in flight and stops there. Nothing is half-sent.
- Closing the tab doesn't stop anything: the terminal does the work. Open the page again to see where it is.
- Every model that lands is recorded in `manifest.json`. On the next run, models already in that library are skipped after checking they still exist in Lepoly.
- Uploads use Lepoly's idempotency keys, so a retry after a dropped connection can't create a duplicate asset.
- If Lepoly's plan or daily budget refuses more models (`PLAN_DAILY_MODEL_UPLOADS_REACHED`, `PLAN_STORAGE_QUOTA_EXCEEDED`, `API_QUOTA_EXCEEDED`), the move stops before the next model, which stays queued rather than failed. Press **Resume** when the limit resets.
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

The local server listens on `127.0.0.1` only, rejects requests whose `Host` or `Origin` isn't its own (no DNS rebinding, no cross-site requests), and serves the page with a strict Content Security Policy.

## Development

```sh
npm test      # unit tests, plus an end-to-end run against fake Sketchfab, Lepoly and S3 servers
npm start     # the app
```

## License

MIT. Not affiliated with Sketchfab, Epic Games or Lepoly.
