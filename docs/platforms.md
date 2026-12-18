# Platforms: what moves where

The app moves your own 3D models between four kinds of place, in any direction:

| | As a source | As a destination |
| --- | --- | --- |
| **Sketchfab** | Your models (drafts and private ones included; never purchases or likes) and your collections | New models on your account, as drafts |
| **Lepoly** | Every asset of the libraries your key reaches, and their collections | New assets in the library you choose |
| **Local folder** | Every model file under a folder, or inside a .zip | One folder per model, with a `model.json` |
| **S3-compatible storage** (AWS S3, Cloudflare R2, Backblaze B2) | Model folders (or loose model files) under a bucket and prefix | One folder per model under the prefix, with a `model.json` |

Only the signed-in owner's models move. A Sketchfab model that belongs to someone else (a purchase, a model in one of your collections) is left out.

## How metadata travels

Every model is read into one canonical record: name, description, tags, categories, license, NoAI, author, source link, collections, thumbnail, visibility and creation date. Each destination keeps what it has a field for. What it has no field for goes in **one line at the end of the description**, the way the original Sketchfab → Lepoly move has always done it:

> *Imported from [Sketchfab](https://sketchfab.com/3d-models/…) · By Ann · Tags: wood, chair · Categories: Furniture & Home · License: CC Attribution · NoAI*

When the app later reads a description with that line (moving models out of Lepoly, say), it reads the tags, license and the rest back out of it, so a round trip loses nothing.

Folder destinations (Local, S3) keep everything in a `model.json` beside the files:

```json
{
  "schema": "sketchfab-to-lepoly/model@1",
  "name": "Oak chair",
  "description": "Sturdy.",
  "tags": ["wood", "chair"],
  "categories": ["Furniture & Home"],
  "license": { "id": "CC-BY-4.0", "label": "CC Attribution", "url": "https://creativecommons.org/licenses/by/4.0/" },
  "noAI": true,
  "attribution": "Ann (https://sketchfab.com/ann)",
  "visibility": "public",
  "createdAt": "2025-05-05T00:00:00Z",
  "collections": ["Furniture"],
  "source": { "provider": "sketchfab", "id": "…", "url": "https://sketchfab.com/3d-models/…" },
  "main": "chair.glb",
  "files": [{ "name": "chair.glb", "sizeBytes": 1048576, "role": "main" }],
  "thumbnail": "thumbnail.jpg",
  "transferredAt": "2026-12-17T10:00:00.000Z",
  "transferredBy": "sketchfab-to-lepoly",
  "extra": {}
}
```

A `collections.json` at the top of the folder (or prefix) lists each collection and the model folders in it.

### Licenses

Licenses are matched by id, Sketchfab slug, label or URL. Lepoly has no license field, so there the license goes in the description line, and always in `model.json`.

| Canonical id | Sketchfab | Label |
| --- | --- | --- |
| `CC-BY-4.0` | `by` | CC Attribution |
| `CC-BY-SA-4.0` | `by-sa` | CC Attribution-ShareAlike |
| `CC-BY-ND-4.0` | `by-nd` | CC Attribution-NoDerivs |
| `CC-BY-NC-4.0` | `by-nc` | CC Attribution-NonCommercial |
| `CC-BY-NC-SA-4.0` | `by-nc-sa` | CC Attribution-NonCommercial-ShareAlike |
| `CC-BY-NC-ND-4.0` | `by-nc-nd` | CC Attribution-NonCommercial-NoDerivs |
| `CC0-1.0` | `cc0` | CC0 Public Domain |
| `sketchfab-standard` | `st` | Standard |
| `sketchfab-free-standard` | `free-st` | Free Standard |
| `sketchfab-editorial` | `ed` | Editorial |
| `all-rights-reserved` | (none) | All rights reserved |

Any other license (CC BY 3.0, a custom text) is kept by name: in the description on Sketchfab and Lepoly, in `model.json` on folders. It is never turned into a different license.

### Reading a local folder

Every file with a model extension is a model: `.glb`, `.gltf`, `.obj`, `.fbx`, `.stl`, `.ply`, `.usdz`, `.usda`, `.usdc`, `.blend`, `.3mf`, `.step`/`.stp`, `.iges`/`.igs`, `.dae`, `.3ds`, `.abc`, `.x3d`, `.wrl`, and `.zip` (a packed model).

- A `.gltf` brings the `.bin` buffers and textures it names; an `.obj` brings its `.mtl` files and their textures.
- Metadata comes from a sidecar, first found wins: `chair.glb.json`, then `chair.json`, then the `"chair.glb"` entry of a `models.json` at the top. Sidecars may use `name` or `title`, `description`, `tags` (a list or `"a, b"`), `categories`, `license`, `noAI`, `attribution` or `author`, `createdAt`, `collections`, `url`.
- A folder holding a `model.json` (one this app wrote, or your own) is one model.
- Point it at a `.zip` and the zip is unpacked to a temporary folder and read the same way. A zip is a source only.

## Each pair

Moving between two places of the same kind also works: one Lepoly library to another, one bucket or prefix to another, one folder to another.

### Sketchfab → Lepoly

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The archive you pick (GLB by default: geometry, textures and animation in one file; or the original upload, glTF, USDZ). Sent as one file; a model in several files is zipped. Lepoly reads GLB most reliably. |
| Name | Moves (up to 200 characters) |
| Description | Moves, up to 5000 characters with the footer line |
| Tags | Go in the description footer (“Tags: …”); Lepoly search reads it |
| Categories | Go in the description footer |
| License | Goes in the description footer; Lepoly has no license field |
| NoAI | Goes in the footer (“NoAI”) |
| Author, source link | Go in the footer (“Imported from …”, “By …”) |
| Collections | Recreated in the library by name, holding the moved models |
| Thumbnail | Not moved: Lepoly renders its own |
| Visibility | Arrives private, like every new Lepoly asset |
| Versions | One version (v1) |
| Comments, likes, views, annotations, viewer settings | Stay on Sketchfab |

### Sketchfab → Local folder

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The archive you pick (GLB by default: geometry, textures and animation in one file; or the original upload, glTF, USDZ). Copied file for file into the model’s folder. |
| Name | Moves (model.json and the folder name) |
| Description | Moves in full (model.json) |
| Tags | Move (model.json) |
| Categories | Move (model.json) |
| License | Moves (model.json, as id, label and URL) |
| NoAI | Moves (model.json) |
| Author, source link | Kept (model.json: source provider, id and URL) |
| Collections | Kept (collections.json at the top, and each model.json) |
| Thumbnail | Copied (its thumbnail, as thumbnail.jpg/png) |
| Visibility | Recorded (model.json) |
| Versions | One file set; there are no versions |
| Comments, likes, views, annotations, viewer settings | Stay on Sketchfab |

### Sketchfab → S3 / R2 / B2

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The archive you pick (GLB by default: geometry, textures and animation in one file; or the original upload, glTF, USDZ). Copied file for file into the model’s folder. |
| Name | Moves (model.json and the folder name) |
| Description | Moves in full (model.json) |
| Tags | Move (model.json) |
| Categories | Move (model.json) |
| License | Moves (model.json, as id, label and URL) |
| NoAI | Moves (model.json) |
| Author, source link | Kept (model.json: source provider, id and URL) |
| Collections | Kept (collections.json at the top, and each model.json) |
| Thumbnail | Copied (its thumbnail, as thumbnail.jpg/png) |
| Visibility | Recorded (model.json) |
| Versions | One file set; there are no versions |
| Comments, likes, views, annotations, viewer settings | Stay on Sketchfab |

### Lepoly → Sketchfab

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The current version’s original (unpacked if Lepoly zipped it), or a GLB Lepoly bakes when there is no original. Sent as one file; a model in several files is zipped. Sketchfab processes it again. |
| Name | Moves; cut to 48 characters, with the full name in the description |
| Description | Moves, up to 1024 characters with the footer line |
| Tags | Move as Sketchfab tags: slugs, at most 42 of up to 48 characters; extra ones go in the description (Lepoly has no tags: only those in a footer this app wrote come along) |
| Categories | Sketchfab’s own categories move (2 at most); others go in the description |
| License | Moves when Sketchfab has it (CC BY, BY-SA, BY-ND, BY-NC, BY-NC-SA, BY-NC-ND, CC0, Standard, Free Standard, Editorial); any other is named in the description (read from the footer, when there is one) |
| NoAI | Moves as the “noai” tag |
| Author, source link | Go in the footer (“Imported from …”, “By …”) |
| Collections | Recreated on your account by name, holding the moved models |
| Thumbnail | Not moved: Sketchfab renders its own |
| Visibility | Arrives as a draft; published only if you choose to. Private needs Pro or higher |
| Versions | Only the current version moves; older versions stay in Lepoly |
| Comments, likes, views, annotations, viewer settings | Stay in Lepoly (stats are measured again by the destination) |

### Lepoly → Local folder

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The current version’s original (unpacked if Lepoly zipped it), or a GLB Lepoly bakes when there is no original. Copied file for file into the model’s folder. |
| Name | Moves (model.json and the folder name) |
| Description | Moves in full (model.json) |
| Tags | Move (model.json) (Lepoly has no tags: only those in a footer this app wrote come along) |
| Categories | Move (model.json) |
| License | Moves (model.json, as id, label and URL) (read from the footer, when there is one) |
| NoAI | Moves (model.json) |
| Author, source link | Kept (model.json: source provider, id and URL) |
| Collections | Kept (collections.json at the top, and each model.json) |
| Thumbnail | Copied (its thumbnail, as thumbnail.jpg/png) |
| Visibility | Recorded (model.json) |
| Versions | Only the current version moves; older versions stay in Lepoly |
| Comments, likes, views, annotations, viewer settings | Stay in Lepoly (stats are measured again by the destination) |

### Lepoly → S3 / R2 / B2

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The current version’s original (unpacked if Lepoly zipped it), or a GLB Lepoly bakes when there is no original. Copied file for file into the model’s folder. |
| Name | Moves (model.json and the folder name) |
| Description | Moves in full (model.json) |
| Tags | Move (model.json) (Lepoly has no tags: only those in a footer this app wrote come along) |
| Categories | Move (model.json) |
| License | Moves (model.json, as id, label and URL) (read from the footer, when there is one) |
| NoAI | Moves (model.json) |
| Author, source link | Kept (model.json: source provider, id and URL) |
| Collections | Kept (collections.json at the top, and each model.json) |
| Thumbnail | Copied (its thumbnail, as thumbnail.jpg/png) |
| Visibility | Recorded (model.json) |
| Versions | Only the current version moves; older versions stay in Lepoly |
| Comments, likes, views, annotations, viewer settings | Stay in Lepoly (stats are measured again by the destination) |

### Local folder → Sketchfab

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The files as they are on disk (a glTF or OBJ with every file it points at). Sent as one file; a model in several files is zipped. Sketchfab processes it again. |
| Name | Moves; cut to 48 characters, with the full name in the description |
| Description | Moves, up to 1024 characters with the footer line |
| Tags | Move as Sketchfab tags: slugs, at most 42 of up to 48 characters; extra ones go in the description (from the sidecar) |
| Categories | Sketchfab’s own categories move (2 at most); others go in the description |
| License | Moves when Sketchfab has it (CC BY, BY-SA, BY-ND, BY-NC, BY-NC-SA, BY-NC-ND, CC0, Standard, Free Standard, Editorial); any other is named in the description |
| NoAI | Moves as the “noai” tag |
| Author, source link | Go in the footer (“Imported from …”, “By …”) |
| Collections | Recreated on your account by name, holding the moved models |
| Thumbnail | Not moved: Sketchfab renders its own |
| Visibility | Arrives as a draft; published only if you choose to. Private needs Pro or higher |
| Versions | One file set; there are no versions |
| Comments, likes, views, annotations, viewer settings | None to move |

### Local folder → Lepoly

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The files as they are on disk (a glTF or OBJ with every file it points at). Sent as one file; a model in several files is zipped. Lepoly reads GLB most reliably. |
| Name | Moves (up to 200 characters) |
| Description | Moves, up to 5000 characters with the footer line |
| Tags | Go in the description footer (“Tags: …”); Lepoly search reads it (from the sidecar) |
| Categories | Go in the description footer |
| License | Goes in the description footer; Lepoly has no license field |
| NoAI | Goes in the footer (“NoAI”) |
| Author, source link | Go in the footer (“Imported from …”, “By …”) |
| Collections | Recreated in the library by name, holding the moved models |
| Thumbnail | Not moved: Lepoly renders its own |
| Visibility | Arrives private, like every new Lepoly asset |
| Versions | One version (v1) |
| Comments, likes, views, annotations, viewer settings | None to move |

### Local folder → S3 / R2 / B2

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The files as they are on disk (a glTF or OBJ with every file it points at). Copied file for file into the model’s folder. |
| Name | Moves (model.json and the folder name) |
| Description | Moves in full (model.json) |
| Tags | Move (model.json) (from the sidecar) |
| Categories | Move (model.json) |
| License | Moves (model.json, as id, label and URL) |
| NoAI | Moves (model.json) |
| Author, source link | Kept (model.json: source provider, id and URL) |
| Collections | Kept (collections.json at the top, and each model.json) |
| Thumbnail | Copied (a thumbnail named in the sidecar, as thumbnail.jpg/png) |
| Visibility | Recorded (model.json) |
| Versions | One file set; there are no versions |
| Comments, likes, views, annotations, viewer settings | None to move |

### S3 / R2 / B2 → Sketchfab

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The objects as they are in the bucket. Sent as one file; a model in several files is zipped. Sketchfab processes it again. |
| Name | Moves; cut to 48 characters, with the full name in the description |
| Description | Moves, up to 1024 characters with the footer line |
| Tags | Move as Sketchfab tags: slugs, at most 42 of up to 48 characters; extra ones go in the description (from the sidecar) |
| Categories | Sketchfab’s own categories move (2 at most); others go in the description |
| License | Moves when Sketchfab has it (CC BY, BY-SA, BY-ND, BY-NC, BY-NC-SA, BY-NC-ND, CC0, Standard, Free Standard, Editorial); any other is named in the description |
| NoAI | Moves as the “noai” tag |
| Author, source link | Go in the footer (“Imported from …”, “By …”) |
| Collections | Recreated on your account by name, holding the moved models |
| Thumbnail | Not moved: Sketchfab renders its own |
| Visibility | Arrives as a draft; published only if you choose to. Private needs Pro or higher |
| Versions | One file set; there are no versions |
| Comments, likes, views, annotations, viewer settings | None to move |

### S3 / R2 / B2 → Lepoly

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The objects as they are in the bucket. Sent as one file; a model in several files is zipped. Lepoly reads GLB most reliably. |
| Name | Moves (up to 200 characters) |
| Description | Moves, up to 5000 characters with the footer line |
| Tags | Go in the description footer (“Tags: …”); Lepoly search reads it (from the sidecar) |
| Categories | Go in the description footer |
| License | Goes in the description footer; Lepoly has no license field |
| NoAI | Goes in the footer (“NoAI”) |
| Author, source link | Go in the footer (“Imported from …”, “By …”) |
| Collections | Recreated in the library by name, holding the moved models |
| Thumbnail | Not moved: Lepoly renders its own |
| Visibility | Arrives private, like every new Lepoly asset |
| Versions | One version (v1) |
| Comments, likes, views, annotations, viewer settings | None to move |

### S3 / R2 / B2 → Local folder

| | What happens |
| --- | --- |
| Geometry, textures, animation | Move, in the file. The objects as they are in the bucket. Copied file for file into the model’s folder. |
| Name | Moves (model.json and the folder name) |
| Description | Moves in full (model.json) |
| Tags | Move (model.json) (from the sidecar) |
| Categories | Move (model.json) |
| License | Moves (model.json, as id, label and URL) |
| NoAI | Moves (model.json) |
| Author, source link | Kept (model.json: source provider, id and URL) |
| Collections | Kept (collections.json at the top, and each model.json) |
| Thumbnail | Copied (a thumbnail named in the sidecar, as thumbnail.jpg/png) |
| Visibility | Recorded (model.json) |
| Versions | One file set; there are no versions |
| Comments, likes, views, annotations, viewer settings | None to move |

## Limits

### Sketchfab

| | |
| --- | --- |
| Upload size per file | Basic 100 MB, Pro 200 MB, Premium 500 MB ([plans](https://sketchfab.com/plans)). The app reads your plan from your account and stops an oversized file before downloading it. |
| Name | 48 characters |
| Description | 1024 characters |
| Tags | 42 at most, each up to 48 characters |
| Categories | Sketchfab's own 18; the app sends at most 2 |
| Private models, passwords | Pro and higher. On other plans the app uploads a draft and says so. |
| Publishing | Never automatic: models arrive as drafts unless you choose to publish |
| Processing | Polled until Sketchfab reports it succeeded or failed |
| Download links | Valid about 5 minutes; a new one is requested for each attempt |
| Retries | Uploads take no idempotency key, so a failed upload isn't resent blindly. If an answer was lost, the next run first looks for the model it may have made. |

Sketchfab's API reference says Basic takes 50 MB per file, while the plans page says 100 MB. The app uses the plans page; Sketchfab's own answer always wins.

### Lepoly

| | |
| --- | --- |
| Upload size per file | Free 100 MB, Starter 200 MB, Pro 500 MB, Team 1 GB, Enterprise 2 GB ([pricing](https://lepoly.com/pricing)) |
| Storage | Free 500 MB, Starter 10 GB, Pro 50 GB, Team 100 GB per seat |
| Models per day | Free 10, Starter 50, Pro 100, Team 300 per seat. A move waits at the daily limit and carries on by itself. |
| Name | 200 characters |
| Description | 5000 characters |
| Accepted files | `.glb`, `.gltf`, `.obj`, `.fbx`, `.stl`, `.ply`, `.usdz`, `.usda`, `.usdc`, `.zip`, `.step`, `.stp`, `.iges`, `.igs`, `.blend` |
| Download links | Valid 15 minutes; a new one is requested for each attempt. Files stored brotli-compressed are decoded on the way. |
| GLB exports | Only for published versions; Lepoly prepares them on request |

### S3-compatible storage

| | |
| --- | --- |
| Object size | Up to 5 TiB. The app sends files up to 64 MiB in one request and larger ones as a multipart upload in 16 MiB parts (at most 10,000 parts). |
| Requests | Signed with AWS Signature Version 4. Short "slow down" answers are waited out. |
| Layout | `<prefix>/<model name>/` holding the files, a thumbnail and `model.json`; `model.json` is written last, so a folder without one is unfinished |

### Local folder

No limits beyond the disk. Each model is written to a hidden temporary folder first and renamed into place when complete.

## Getting credentials

Never share these keys, and never paste them anywhere but this app. It keeps them in memory only, and sends each one only to the service it belongs to.

### Sketchfab API token

1. Sign in to Sketchfab and open [Settings → Password & API](https://sketchfab.com/settings/password).
2. Copy the **API token**.

The token can read and upload your models. Generating a new one on the same page retires the old one.

### Lepoly API key

1. In Lepoly, open your space's settings, then **API keys**.
2. Create a key with the **edit** or **manage** preset. A read key can be a source but not a destination; only a manage key can delete.

### AWS S3

1. Open the [IAM console](https://console.aws.amazon.com/iam/home#/users) and create a user for this app (or pick one).
2. Attach a policy limited to your bucket:

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       { "Effect": "Allow", "Action": ["s3:ListBucket"], "Resource": "arn:aws:s3:::YOUR-BUCKET" },
       {
         "Effect": "Allow",
         "Action": ["s3:GetObject", "s3:PutObject", "s3:DeleteObject", "s3:AbortMultipartUpload"],
         "Resource": "arn:aws:s3:::YOUR-BUCKET/*"
       }
     ]
   }
   ```

3. Under the user's **Security credentials**, choose **Create access key** and copy the access key ID and secret access key.
4. In the app, leave **Endpoint** empty and set **Region** to the bucket's region (for example `eu-west-1`).

### Cloudflare R2

1. In the Cloudflare dashboard, open **R2 → Manage R2 API Tokens** ([dash.cloudflare.com/?to=/:account/r2/api-tokens](https://dash.cloudflare.com/?to=/:account/r2/api-tokens)).
2. Create a token with **Object Read & Write**, limited to your bucket.
3. Copy the **Access Key ID** and **Secret Access Key**.
4. In the app, set **Endpoint** to `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` (shown on the same page) and **Region** to `auto`.

### Backblaze B2

1. Open [App Keys](https://secure.backblaze.com/app_keys.htm) in your Backblaze account.
2. Choose **Add a New Application Key**, allow access to your bucket only, with **Read and Write**.
3. Copy the **keyID** (the access key ID) and the **applicationKey** (the secret). The secret is shown once.
4. In the app, set **Endpoint** to the bucket's S3 endpoint from its details page, such as `https://s3.us-west-004.backblazeb2.com`, and **Region** to the part after `s3.` (`us-west-004`).

### Local folder

Nothing to set up. Choose a folder (or a `.zip` to read from). As a destination, the folder is created if it doesn't exist.

## Resuming, retrying, previewing

- Every model that lands is recorded in `transfers.json`, under the source (platform, place, id) and the destination (platform, place). A later run skips models that are still at the destination and picks up models that were still processing.
- Retry sends again only the models that failed.
- A short rate limit puts the model back in the queue and rests every worker, a little longer each time. A plan or key problem stops the queue without failing models.
- A dry run lists, before anything moves, which models would move, be skipped or fail, and what each field becomes on the destination.
