# Connecting Sketchfab

Sketchfab needs your **API token**: one long string of letters and digits.

## Get the token

1. Sign in to Sketchfab and open [Settings → Password & API](https://sketchfab.com/settings/password).
2. Under **API token**, copy the token.
3. Paste it in the app.

The token can read your models and upload new ones; there are no narrower tokens. The app only uses it to read, unless Sketchfab is where models go, and it never deletes or unpublishes anything on Sketchfab.

## As a source

The app reads **your own models**, drafts and private ones included, and your collections. Purchases and liked models are not yours to copy and aren't listed. A model whose upload failed processing on Sketchfab has no file to download; its card says "No download on Sketchfab".

Choose the file to copy:

| Format | What you get |
| --- | --- |
| **GLB** (default) | One file with its textures inside. The most reliable choice. |
| **Original upload** | The file you gave Sketchfab, often a zip. Highest fidelity. |
| **glTF** | glTF with separate textures, in one zip. |
| **USDZ** | For Apple's AR Quick Look, when Sketchfab made one. |

## As a destination

Models arrive as **drafts** unless you tick **Publish once processed**. **Private** needs a Pro plan or higher; on other plans the app uploads a draft and says so. Sketchfab's upload size per file depends on your plan: see [limits and plans](/help/limits-and-plans).

## Using it

In the app, pick **Sketchfab** on **From** or **To**, and paste the token in **API token**. As a destination the connect step also has **Publish once processed** and **Private (Pro plans and up)**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export SKETCHFAB_API_TOKEN=…
modelmover migrate --from sketchfab --to local --to-dir ~/sketchfab-backup --dry-run   # copying from Sketchfab
modelmover migrate --from lepoly --to sketchfab --dry-run                              # copying to Sketchfab (--publish, --private)
```

Sketchfab → Lepoly is the original pair: `modelmover migrate --from sketchfab --to lepoly --library <name>` (with neither `--from` nor `--to` it is used too, as in 1.0). It doesn't ask before copying.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Sketchfab didn't accept this token" | Copy it again. Generating a new token on Sketchfab stops the old one working. |
| "Sketchfab asked to slow down" | Wait a minute and try again. |
| "Couldn't reach Sketchfab" | Check this computer is online. |
