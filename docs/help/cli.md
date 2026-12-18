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

## Choosing the pair

The default is Sketchfab → Lepoly. Name another with `--from` and `--to`: `sketchfab`, `lepoly`, `local` or `s3`.

| Option | |
| --- | --- |
| `--from <provider>`, `--to <provider>` | Where models come from and go. |
| `--from-dir <path>`, `--to-dir <path>` | The local folder (or `.zip` to read) for a `local` side. |
| `--s3-bucket <name>` | The bucket for an `s3` side. |
| `--s3-endpoint <url>` | The endpoint; leave out for AWS. |
| `--s3-region <region>` | The region, `auto` for R2. |
| `--s3-prefix <prefix>` | The folder inside the bucket. |
| `--library <id, slug or name>` | Lepoly as destination: the library (created if none has that name). Lepoly as source: only these libraries (comma-separated). |
| `--publish`, `--private` | Sketchfab as destination: publish once processed; make the model private (Pro and up). |

Credentials come from the environment, never from options, so they don't end up in your shell history:

| Variable | For |
| --- | --- |
| `SKETCHFAB_API_TOKEN` | Sketchfab |
| `LEPOLY_API_KEY` | Lepoly |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | S3-compatible storage |

A `.env` file in the current folder is read too. With 1Password: `op run --env-file=.env.1password -- npx github:chrispmonkey/modelmover …`.

## Moving

| Option | |
| --- | --- |
| `--dry-run` | Prints the practice run: what would move, be skipped or fail, and what each field becomes. Nothing is downloaded or uploaded. |
| `--models <id,id,…>` | Only these models (ids from `list`, or exact names). |
| `--format <format>` | Which file to take from the source, when it has several: Sketchfab `glb` (default), `source`, `gltf`, `usdz`; Lepoly `original` (default) or `glb`. |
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
```

Exit code is 0 when every model arrived, 1 when some failed or the move stopped, 2 for a mistake in the command.
