# Changelog

## Unreleased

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
