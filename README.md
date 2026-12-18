# Model Mover

*Formerly **sketchfab-to-lepoly**. The old name still works as a command, and old links redirect here.*

Move your 3D models between [Sketchfab](https://sketchfab.com), [Lepoly](https://lepoly.com), local folders and S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). The files go with their names, descriptions, tags, licenses and collections. Sketchfab → Lepoly is the flagship pair and gets the most care, but any source can go to any destination.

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

| From ↓ / To → | Sketchfab | Lepoly | Local folder | S3-compatible |
| --- | --- | --- | --- | --- |
| **Sketchfab** | no | yes (flagship) | yes | yes |
| **Lepoly** | yes | yes (another library) | yes | yes |
| **Local folder** (or a `.zip`) | yes | yes | yes (another folder) | yes |
| **S3-compatible** | yes | yes | yes | yes (another bucket or prefix, in the app) |

Only your own Sketchfab models are read, not purchases or likes. On Sketchfab, new models arrive as drafts unless you ask to publish them. On Lepoly they arrive in the library you choose. A folder or bucket gets one folder per model, with a `model.json` beside the files. What each field becomes, pair by pair, is in [docs/platforms.md](docs/platforms.md) and in the app's help.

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
```

(`npx github:chrispmonkey/modelmover` in place of `modelmover` if it isn't installed.)

| Option | |
| --- | --- |
| `--from`, `--to` | `sketchfab`, `lepoly`, `local` or `s3`. Default: Sketchfab → Lepoly. |
| `--from-dir`, `--to-dir` | The folder for a local side (a `.zip` can be read). |
| `--s3-bucket`, `--s3-endpoint`, `--s3-region`, `--s3-prefix` | The bucket for an S3 side. Leave the endpoint out for AWS; the region is `auto` for R2. |
| `--library` | Lepoly as destination: the library, created if none has that name. Lepoly as source: only these libraries. |
| `--dry-run` | The practice run: what would move, be skipped or fail, and what each field becomes. |
| `--models` | Only these models, by id or exact name. |
| `--format` | Sketchfab `glb`, `source`, `gltf` or `usdz`. Lepoly `original` or `glb`. |
| `--yes`, `--wait` | Don't ask before copying (or before `remove`). Wait out daily limits instead of stopping. |
| `--publish`, `--private` | Sketchfab as destination. |
| `--out`, `--concurrency`, `--no-tags`, `--no-collections`, `--no-keep`, `--optimize`, `--port`, `--no-open` | See `--help`. |

Keys come only from the environment (or a `.env` file in the current folder), never from options, so they stay out of your shell history. The exit code is 0 when every model arrived, 1 when some failed or the move stopped, and 2 for a mistake in the command. `--help` and [the CLI reference](docs/help/cli.md) have the rest.

### Keys in 1Password

```sh
# .env.1password (secret references only, safe to keep)
SKETCHFAB_API_TOKEN="op://Private/Sketchfab API token/credential"
LEPOLY_API_KEY="op://Private/Lepoly API key/credential"
```

```sh
op run --env-file=.env.1password -- npx github:chrispmonkey/modelmover
```

## Security

- The local server listens on `127.0.0.1` only. It rejects requests whose `Host` or `Origin` isn't its own, so other sites can't reach it and DNS rebinding doesn't work. Requests that change anything must be JSON or carry the app’s own header.
- Keys and secrets stay in the server's memory. They are never written to disk and never sent back to the page. They are also filtered out of every response, event stream, log line and CSV, and the tests check this.
- The page runs under a strict Content Security Policy and loads nothing from other sites. Lepoly is reached through an allow-list of its documented API routes, on the server side.
- Markdown in the help is rendered by a small built-in renderer that allows no raw HTML and only safe links.

## Limits

- **Sketchfab** limits upload size and uploads per day by plan, and rate-limits its API. Uploads are processed by Sketchfab after they arrive.
- **Lepoly** plans limit storage, the size of one file and the number of models a day. The app reads your plan before a move. At a daily limit it waits (with `--wait`) or stops cleanly; nothing is marked failed.
- **S3-compatible storage** takes objects up to 5 TiB. Large files are sent in parts.
- **A local folder** is limited only by the free space on the disk.

Short rate limits are waited out automatically. The full details are in [docs/platforms.md](docs/platforms.md#limits).

## Development

```sh
npm test      # unit tests, plus end-to-end runs against fake Sketchfab, Lepoly and S3 servers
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
