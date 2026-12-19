# Platforms: what moves where

The app moves your own 3D models between twenty kinds of place. Most can be both a source and a destination. Polycam, Fab, Meshy, Tripo and Hyper3D Rodin can only be sources, and CGTrader only a destination:

| | As a source | As a destination |
| --- | --- | --- |
| **Sketchfab** | Your models (drafts and private ones included; never purchases or likes) and your collections | New models on your account, as drafts |
| **Lepoly** | Every asset of the libraries your key reaches, and their collections | New assets in the library you choose |
| **Local folder** | Every model file under a folder, or inside a .zip | One folder per model, with a `model.json` |
| **S3-compatible storage** (AWS S3, Cloudflare R2, Backblaze B2) | Model folders (or loose model files) under a bucket and prefix | One folder per model under the prefix, with a `model.json` |
| **Scenario** | The 3D assets of a project (not its images, video or audio), and their collections | New 3D assets in the project, with name, description, tags and collections |
| **echo3D** | The 3D models of a collection, as GLB (or the original upload, or USDZ) | New entries in the collection, with `name`, `description` and `tags` metadata |
| **Polycam** (Enterprise API) | Every capture with a mesh, exported as GLB (or OBJ, FBX, USDZ, STL, DAE, PLY) | Not possible: Polycam's API takes no finished models |
| **Fab** (export folder) | Every model file in the folder you exported your Fab assets to | Not possible: Fab has no API to publish with |
| **CGTrader** | Not possible: the API can't list your own models | New drafts in the category you choose, never published, with the file and thumbnail |
| **Autodesk Platform Services** (OSS bucket) | Model folders (or loose model files) under a bucket your APS app owns | One folder per model under the prefix, with a `model.json` |
| **Hugging Face** | Model folders, or loose model files, in a dataset or model repo | One folder per model with a `model.json`, one commit each; a missing repo is made private |
| **Cesium ion** | Your own glTF assets, as GLB | New assets tiled as 3D Tiles (or kept as glTF), with name, description and attribution |
| **Meshy** | Finished Text to 3D, Image to 3D, Multi-Image, Remesh and Retexture tasks, as GLB (or FBX, OBJ, USDZ, STL, 3MF) | Not possible: Meshy's API takes no finished models |
| **Tripo** | The API key's successful tasks with a model file, as made (usually GLB) | Not possible: Tripo's API takes no finished models |
| **Hyper3D Rodin** | Recent API generations that have a model file (GLB preferred) | Not possible: Rodin's API takes no finished models |
| **Google Drive** | Model folders, or loose model files, under a folder you own in My Drive (not Docs, not files shared with you) | One folder per model under the folder, with a `model.json` |
| **Dropbox** | Model folders, or loose model files, under a folder | One folder per model under the folder, with a `model.json` |
| **Unity Asset Manager** | The 3D Model assets of a project, and their collections | New 3D Model assets in the project, with name, description, tags and collections |
| **Thingiverse** | Your own things (unpublished included), every file | New unpublished things with files, image, tags and license |
| **MyMiniFactory** | Your own objects, every file | New private objects with files, image, tags and license |

Only the signed-in owner's models move. A Sketchfab model that belongs to someone else (a purchase, a model in one of your collections) is left out, and so are a Thingiverse thing or MyMiniFactory object by another designer, a Cesium ion asset another member uploaded, and Drive files shared with you.

The adapters for CGTrader, Autodesk Platform Services, Hugging Face, Cesium ion, Meshy, Tripo, Hyper3D Rodin, Google Drive, Dropbox, Unity Asset Manager, Thingiverse and MyMiniFactory have been tested against fake servers only, not yet against live accounts. Start with a practice run, then one model.

## How metadata travels

Every model is read into one canonical record: name, description, tags, categories, license, NoAI, author, source link, collections, thumbnail, visibility and creation date. Each destination keeps what it has a field for. What it has no field for goes in **one line at the end of the description**, the way the original Sketchfab → Lepoly move has always done it:

> *Imported from [Sketchfab](https://sketchfab.com/3d-models/…) · By Ann · Tags: wood, chair · Categories: Furniture & Home · License: CC Attribution · NoAI*

When the app later reads a description with that line (moving models out of Lepoly, say), it reads the tags, license and the rest back out of it, so a round trip loses nothing.

Folder destinations (Local, S3 and the other storage ones) keep everything in a `model.json` beside the files. Files written by v1.0 say `"schema": "sketchfab-to-lepoly/model@1"` and are still read the same way:

```json
{
  "schema": "modelmover/model@1",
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
  "transferredBy": "modelmover",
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

### To and from Scenario, Polycam and echo3D

What each platform has a field of its own for. The rest goes in the line at the end of the description, and is read back from it when copying out.

| | Scenario | Polycam (source only) | echo3D |
| --- | --- | --- | --- |
| Name | Name (the asset is named after its file first) | Name | `name` metadata key; the uploaded file is named after the model too |
| Description | Description | Description | `description` metadata key, up to 2000 characters |
| Tags | Tags | Tags | `tags` metadata key, comma-separated |
| Collections | Collections of the same name in the project | none | none (echo3D has folders) |
| License, categories, author, NoAI | In the description | In the description | In the description |
| Thumbnail | Scenario makes its own | Copied out with the model | echo3D makes its own |
| Formats out | The original Scenario holds | GLB, OBJ, FBX, USDZ, STL, DAE or PLY, exported on request | GLB (made if missing), the original upload, or USDZ |
| Formats in | GLB, glTF, OBJ, FBX, STL, PLY, VOX | | GLB, glTF, OBJ, FBX, USDZ, STL, DAE |

### To and from folders in the cloud

Autodesk Platform Services, Hugging Face, Google Drive and Dropbox use the same layout as S3: one folder per model under the prefix, folder or path you give, holding its files, a thumbnail and a `model.json` with every field. `model.json` is written last (on Hugging Face, the whole folder is one commit), so a folder without one is unfinished. As a source they read folders like these, and loose model files with an optional `<file>.json` sidecar, the same way as [a local folder](#reading-a-local-folder).

### To and from the other new platforms

| | CGTrader (destination only) | Cesium ion | Unity Asset Manager | Thingiverse | MyMiniFactory |
| --- | --- | --- | --- | --- | --- |
| Name | Title | Name | Name | Name | Name |
| Description | Description | Description (Markdown) | Description | Description (instructions too, when copying out) | Description |
| Tags | Tags, padded to at least 5 | Labels, when copying out | Tags | Tags | Tags |
| Categories | The category and subcategory you choose | In the description | In the description | One category (Other unless you choose) | In the description |
| License | `royalty_free`, `editorial` or `custom`; the original is named in the description | In the description | In the description | Its own licenses; any other becomes CC BY-NC-ND, with a warning | Permission flags, and named in the description |
| Collections | none | none | Collections by path (`Main/Trees`) | none | none |
| Thumbnail | Uploaded as the image | ion makes its own | Unity makes its own | The first image | Uploaded as the image |
| Visibility | Always a draft | — | — | Unpublished unless `--publish` | Private |
| Formats out | | GLB | The files as stored | Every file, as uploaded | Every file, as uploaded |
| Formats in | Model files; several files go as one zip | GLB, glTF, OBJ, FBX, DAE or a zip | Any | Any | STL, OBJ, PLY, FBX, DAE, 3DS, BLEND, SCAD and others, plus ZIP |

Meshy, Tripo and Rodin are sources only. Meshy names a model after its prompt and puts the prompt, texture prompt and AI model in the description. Tripo and Rodin return no prompt, so a model is named by its kind, day and id.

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
| Models with downloads off | Pro and higher download all their own models. On Basic, Sketchfab gives no file for a model with downloads off; the Beta option **Make them downloadable just for this copy, then switch back** (`--temporarily-downloadable`) switches each one on for its own download and back, and each switch back can use a view-only credit ([how](/help/faq#can-it-copy-models-sketchfab-wont-let-me-download)). Otherwise nothing on Sketchfab is changed. |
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

### Scenario

| | |
| --- | --- |
| Upload size | Not published. Files are sent in 16 MiB parts (at most 10,000 of them), and the app waits until Scenario has imported each one. |
| Listing | 100 assets a page. Only finished 3D assets of the project are read. |
| Download links | Signed and short-lived; a new one is requested for each attempt |
| Retries | Uploads take no idempotency key. If an answer was lost, the next run first looks for an uploaded 3D asset of the same name. |

### Polycam

| | |
| --- | --- |
| Plan | Enterprise with the API add-on |
| Exports | Requested per copy and polled until ready, usually under a minute |
| Destination | Not possible: the API takes only photo sessions for reconstruction |

### echo3D

| | |
| --- | --- |
| Upload size | Not published |
| Tokens | An hour each, renewed by the app as needed |
| Conversions | GLB or USDZ made on request; they count toward the account's storage and credits and can take minutes for large models |
| Processing | echo3D waits up to five minutes per upload; after that, the app finds the new entry by its file name |

### Fab

No limits beyond the disk: the app reads the export folder like a local folder. Unreal Engine-only content (`.uasset`) can't be exported from Fab.

### CGTrader

| | |
| --- | --- |
| Direction | Destination only: the API's model listing has no author filter |
| Publishing | Never: every model is a draft you publish on CGTrader yourself |
| Tags | At least 5; the app pads shorter lists from categories, name words and the CGTrader category |
| Category | One category and subcategory per copy, checked against CGTrader's list when connecting |
| Upload size, rate limits | Not published |
| Retries | None for creating a draft (the API has no idempotency key); check your drafts after an interrupted copy. If the file upload fails, the error names the draft to delete. |
| API docs | Old and partly contradictory: start with a practice run, then one model |

### Autodesk Platform Services

| | |
| --- | --- |
| Object size | Not published. Files go to Autodesk's S3 through signed links in 16 MiB parts (at least 5 MiB, at most 10,000 parts), then the upload is completed. |
| Tokens | Two-legged, about an hour each, renewed by the app as needed |
| Access | Only the APS application that owns a bucket can list, read or write it |
| Retention | Persistent buckets keep files; transient ones delete them after 24 hours, temporary ones after 30 days (the app warns) |
| Layout | `<prefix>/<model name>/` holding the files, a thumbnail and `model.json`; `model.json` is written last |
| Not supported | ACC, BIM 360 and Fusion hubs (they need a user sign-in); Model Derivative translation |

### Hugging Face

| | |
| --- | --- |
| Largest file | 500 GB (the Hub's hard limit; it suggests under 200 GB) |
| Upload protocol | Git LFS (single or multipart), moved to Xet by the Hub afterwards; each file is sent whole |
| Storage | Private repos count toward the account's storage |
| Files per folder | 10,000 |
| Fields | Everything goes in `model.json`; visibility belongs to the whole repo |
| Rewrites | One atomic commit per model; stale files in its folder are deleted in the same commit |

### Cesium ion

| | |
| --- | --- |
| Source | glTF assets only, as GLB; 3D Tiles, terrain, imagery and Asset Depot assets have no model file to hand over |
| Upload size | Not published; uploads count toward the account's storage quota |
| Upload formats | GLB, glTF, OBJ, FBX, DAE or a zip; side files (MTL, `.bin`, textures) go with the main file under their own names |
| Description | Markdown; the app keeps it within 5000 characters |
| Processing | Checked every 10 seconds until ion has finished or failed; large models can take up to an hour |
| Location | Not set; place the model with ion's location editor |

### Meshy

| | |
| --- | --- |
| Files kept | 3 days after the task finishes (14 for Text to 3D on a Studio team); Enterprise keeps them |
| Listing | 100 tasks a page, at most 255 pages |
| Formats | The ones the task made: GLB, FBX, OBJ, USDZ, STL, 3MF |
| Destination | Not possible: the API only makes new models |

### Tripo

| | |
| --- | --- |
| Files kept | 7 days, unless an Enterprise agreement says otherwise |
| Listing | Per API key; looks back 9 days by default (`--tripo-days`) |
| Name | No prompt is returned: kind, day and id |
| Destination | Not possible: the API only makes new models |

### Hyper3D Rodin

| | |
| --- | --- |
| Files kept | 7 days |
| Listing | The account's usage history, 20 records a page; looks back 8 days by default (`--rodin-days`). A task under 15 minutes old waits for the next run. |
| Name | No prompt is returned: day and id |
| Destination | Not possible: the API only makes new models |

### Google Drive and Dropbox

| | Google Drive | Dropbox |
| --- | --- | --- |
| Largest file | 5,120 GB (resumable upload in 8 MiB chunks) | 350 GB (an upload session above 128 MiB, in 32 MiB chunks) |
| What is read | Files you own in My Drive under the folder; no Docs, Sheets, shortcuts or shared drives | Everything under the path, including shared folders added to the Dropbox |
| Fields | All in `model.json` | All in `model.json` |
| Replaced files | Moved to the Drive trash | Deleted, and kept in Dropbox's Deleted files, where they can be restored |
| Tokens | About an hour, renewed from the refresh token. Refresh tokens end after 7 days while the Google app is in Testing. | Short-lived tokens last a few hours; renewed from the refresh token |

### Unity Asset Manager

| | |
| --- | --- |
| Upload size per file | Not published. Each file goes up in one request to Unity's storage. |
| Description | Kept to 5000 characters |
| Download links | Valid 10 minutes; a new one is requested for each attempt |
| Search | Can take a moment to list an asset made seconds ago |
| Versions | The submitted version is copied out. New assets are submitted once Unity's previews are made. |
| Retries | Creating an asset takes no idempotency key. If an answer was lost, the next run first looks for an asset of the same name made since. |

### Thingiverse

| | |
| --- | --- |
| Upload size | Not published |
| Files | Each file attached on its own through Thingiverse's storage, then confirmed |
| License | Thingiverse's own licenses; anything else becomes CC BY-NC-ND, the most restrictive, with a warning |
| Category | Required; Other unless `--thingiverse-category` |
| Retries | No idempotency key. A thing whose file failed is deleted; a lost answer is found by name. |

### MyMiniFactory

| | |
| --- | --- |
| Upload size | 100 MB a file |
| Formats | STL, OBJ, PLY, FBX, DAE, 3DS, BLEND, SCAD, PDF and the others in its upload guide, plus ZIP |
| Token | About six hours |
| Downloads | Throttled by MyMiniFactory; wait 30 minutes after refusals |
| Visibility | New objects are private and reviewed before they can go public |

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

### Scenario API key

1. In [Scenario](https://app.scenario.com), open the project, then its API settings, and create an API key.
2. Copy the **API key** and the **API secret**. The secret is shown once.
3. If the key reaches several projects, note the **project id** (`proj_…`) of the one to use.

### Polycam API token

1. Make sure the workspace has an Enterprise plan with the API add-on.
2. In the Polycam dashboard, open **API Keys** and create a token. It starts with `poly_` and is shown once.

### echo3D API key and client

1. In the [echo3D console](https://console.echo3d.com), open **Collections & Sharing**, then the collection's **API details**, and copy its **API key**.
2. Under **API clients**, create a client and copy its **client id** and **client secret**. The secret is shown once.

### Fab export folder

In the Epic Games Launcher, open **Fab**, then settings, and set an **Export Location**. Export your assets there as GLB or glTF (FBX and OBJ work too), then give that folder.

### CGTrader access token

1. Sign in to CGTrader and create an application at [OAuth applications → New](https://www.cgtrader.com/oauth/applications/new).
2. Authorize it with your account and exchange the authorization code for an **access token**, as the [API overview](https://api.cgtrader.com/docs/overview.html) shows.
3. Set `CGTRADER_ACCESS_TOKEN`, or paste the token into the app, and choose the category and subcategory slugs.

The token acts as your account. The app only creates drafts and adds files and images to them.

### Autodesk Platform Services client

1. Open [APS Applications](https://aps.autodesk.com/myapps) and create an app (or pick one) with the **Data Management API**.
2. Copy its **Client ID** and **Client Secret**.
3. Use a bucket that app owns, or let Model Mover create one with `--aps-create-bucket`. Bucket keys are shared across all of APS, so pick a specific one.

### Hugging Face token and repo

1. Open [Access Tokens](https://huggingface.co/settings/tokens) and create a token: **Read** to copy models out, **Write** (or a fine-grained token with write access to the repo) to copy them in.
2. Copy the token (`hf_…`). It is shown once.
3. Name the repo as `owner/name` and choose dataset (the default) or model. A missing repo is made private on the first copy; the branch (default `main`) must exist.

### Cesium ion access token

1. Sign in to [Cesium ion](https://ion.cesium.com) and open **Access Tokens**, then **Create token**.
2. Turn on **assets:list** and **assets:read**, plus **assets:write** to copy models into ion. Leave it on **All assets**.
3. Copy the token. The Default Token won't work, because it can't list assets.

### Meshy API key

1. Open the [API Keys page](https://www.meshy.ai/developers/keys) of Meshy's Developer Platform.
2. Click **Create API Key** and copy it. It starts with `msy_` and is shown once.

### Tripo API key

1. Open **API Keys** in the [Tripo API console](https://developers.tripo3d.ai/en/keys).
2. Copy the key you generated your models with. Each key lists only its own tasks.

### Hyper3D Rodin API key

1. Sign in to [Hyper3D](https://hyper3d.ai) and open the API dashboard.
2. Create an API key and copy it.

### Google Drive client and refresh token

1. In the [Google Cloud console](https://console.cloud.google.com/auth/clients), enable the Google Drive API and add yourself as a test user.
2. Create a **Web application** OAuth client with the redirect URI `https://developers.google.com/oauthplayground`.
3. In the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground), use your own client (the gear icon), authorize `https://www.googleapis.com/auth/drive`, and exchange the code for tokens.
4. Copy the client id, client secret and refresh token.

### Dropbox app and token

1. In the [App Console](https://www.dropbox.com/developers/apps), create an app with **Scoped access** (App folder, or Full Dropbox to read models already elsewhere).
2. Tick `files.metadata.read`, `files.content.read` and `files.content.write`.
3. For a long run, get a refresh token and use it with the app key and secret. For a short one, generate an access token on the Settings tab. The help article on connecting Dropbox has the exact steps.

### Unity service account

1. In the [Unity Cloud dashboard](https://cloud.unity.com), open **Administration → Service accounts**, create one and add a key.
2. Copy the key id and the secret key. The secret is shown once.
3. Give the account an Asset Manager role in the project: a viewer role to read, Contributor to copy models in.
4. Copy the organization id from **Administration → Organization**, and the project id if the account reaches several projects.

### Thingiverse user access token

1. [Create an app](https://www.thingiverse.com/apps/create) with the redirect URI `https://localhost/` and copy its Client ID.
2. Open `https://www.thingiverse.com/login/oauth/authorize?client_id=CLIENT_ID&response_type=token` and approve.
3. Copy the value after `access_token=` in the address bar. The App Token won't work.

### MyMiniFactory user access token

1. In your account settings, create an API client with the redirect `https://localhost/` and copy its client id.
2. Open `https://auth.myminifactory.com/web/authorize?client_id=CLIENT_ID&redirect_uri=https://localhost/&response_type=token&state=x` and approve.
3. Copy the value after `access_token=`. It lasts about six hours.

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
