# Connecting Sketchfab

Sketchfab needs your **API token**: one long string of letters and digits.

## Get the token

1. Sign in to Sketchfab and open [Settings → Password & API](https://sketchfab.com/settings/password).
2. Under **API token**, copy the token.
3. Paste it in the app.

The token can read your models and upload new ones; there are no narrower tokens. The app only uses it to read, unless Sketchfab is where models go, and it never deletes or unpublishes anything on Sketchfab.

## As a source

The app reads **your own models**, drafts and private ones included, and your collections. Purchases and liked models are not yours to copy and aren't listed. A model Sketchfab won't hand a file out for says "No download on Sketchfab": on a Basic plan, that is every model whose downloads are turned off (Pro plans and up can download all their own models), and on any plan a model whose upload failed processing. For the first kind, the Beta option **Make them downloadable just for this copy, then switch back** makes each selected model downloadable for a few seconds around its own download, then switches it back. While it is switched anyone who can see it can download it, and each switch back can use a view-only credit: read [how it works](/help/faq#can-it-copy-models-sketchfab-wont-let-me-download) before turning it on. On the command line it is `--temporarily-downloadable`.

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
