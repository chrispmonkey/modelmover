# Getting started

This app copies your 3D models from one place to another: Sketchfab, lepoly, Scenario, echo3D, Autodesk Platform Services, Hugging Face, Cesium ion, Google Drive, Dropbox, Unity Asset Manager, Thingiverse, MyMiniFactory, a folder on this computer, or S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). Polycam, Fab, Meshy, Tripo and Hyper3D Rodin can only be copied from, and CGTrader only copied to. It runs on your computer, and your keys stay in it.

## The five steps

1. **Route.** Pick where your models are now (From) and where the copies go (To), on one screen. Platforms are grouped into marketplaces, 3D platforms, storage and AI generators, and each side has a search box. The To side lists only the platforms that can receive models. **Ready** marks a platform whose keys are already set, and the popular routes at the top fill in both sides with one click. Before you go on, a bar at the bottom shows what is copied and what arrives. Sketchfab → lepoly is the most complete pair.
2. **Connect each side.** Paste a token or key, or give a folder. Each step says where to get it, which permissions it needs, and checks it before going on. The two sides sit side by side at the top: click either to go back to it, or use **Back** (or your browser's Back button). A side already connected shows who it's connected as, with **Continue**, **Change key** and **Use another account**; a new key that doesn't work leaves the old one connected. See [Connecting Sketchfab](/help/connect-sketchfab), [lepoly](/help/connect-lepoly), [Scenario](/help/connect-scenario), [Polycam](/help/connect-polycam), [echo3D](/help/connect-echo3d), [Fab](/help/connect-fab), [CGTrader](/help/connect-cgtrader), [Autodesk Platform Services](/help/connect-aps), [Hugging Face](/help/connect-huggingface), [Cesium ion](/help/connect-cesium), [Meshy](/help/connect-meshy), [Tripo](/help/connect-tripo), [Hyper3D Rodin](/help/connect-rodin), [Google Drive](/help/connect-gdrive), [Dropbox](/help/connect-dropbox), [Unity Asset Manager](/help/connect-unity), [Thingiverse](/help/connect-thingiverse), [MyMiniFactory](/help/connect-myminifactory), [a local folder](/help/connect-local) or [S3-compatible storage](/help/connect-s3). You don't need a password manager: [Keeping your keys](/help/keys) shows the options.
3. **Check before moving.** The app shows the limits of both sides, which fields travel and how, and can do a **practice run**: it lists what would move, be skipped or fail, without downloading or uploading anything.
4. **Pick models and move.** Choose models in the grid, press **Copy**, and watch each card. The app looks at the destination first: models **Already in** it, or **Probably in** it (same name), start unchecked, and the filters above the grid show each group. When it's done, **Verify** checks that everything arrived and lets you retry only the models that failed.
5. **Verify.** The app checks that the counts match at the destination, lists anything that failed with **Retry failed only**, opens a sample in the 3D viewer, and exports the record as CSV.

Only Sketchfab and lepoly have been tried with real accounts. The other platforms pass tests against fake servers built from their API documentation, so with those, do a practice run, then copy one model and check it before the rest.

## The same steps for other pairs

Every pair goes through the same five steps. Only the connect step changes, because each platform asks for its own key or folder. A few examples:

- **A folder → Google Drive.** From: **Local folder**, and give the folder or a `.zip`. To: **Google Drive**, and paste the OAuth client id, the client secret and the refresh token, then type a folder such as `3D/Models` (it is made if it doesn't exist). Each model lands in its own folder with a `model.json`. See [a local folder](/help/connect-local) and [Google Drive](/help/connect-gdrive).
- **Meshy generations → lepoly.** From: **Meshy**, and paste the API key (`msy_…`). To: **lepoly**, and paste a key with the edit or manage preset. When you pick models, choose the library or make a new one. Meshy keeps files for 3 days, so copy new models soon. See [Meshy](/help/connect-meshy) and [lepoly](/help/connect-lepoly).
- **Thingiverse → a backup on this computer.** From: **Thingiverse**, and paste the user access token from your browser's address bar. To: **Local folder**, and give a folder. Every file of each thing comes along, unpublished things included. See [Thingiverse](/help/connect-thingiverse) and [a local folder](/help/connect-local).
- **Polycam → Cloudflare R2.** From: **Polycam**, and paste the API token (`poly_…`). To: **S3-compatible storage**, choose **Cloudflare R2**, then give the access key ID, the secret, the endpoint, the bucket and a prefix if you want one; the region is `auto`. Choose GLB or another format when you pick models. See [Polycam](/help/connect-polycam) and [S3-compatible storage](/help/connect-s3).
- **Sketchfab → CGTrader drafts.** From: **Sketchfab**, and paste the API token. To: **CGTrader**, and give the access token, the category and subcategory slugs, the license and the price. Do a practice run, copy one model, check the draft on CGTrader, then copy the rest. See [Sketchfab](/help/connect-sketchfab) and [CGTrader](/help/connect-cgtrader).

The other platforms work the same way: [Scenario](/help/connect-scenario), [echo3D](/help/connect-echo3d), [Fab](/help/connect-fab), [Autodesk Platform Services](/help/connect-aps), [Hugging Face](/help/connect-huggingface), [Cesium ion](/help/connect-cesium), [Tripo](/help/connect-tripo), [Hyper3D Rodin](/help/connect-rodin), [Dropbox](/help/connect-dropbox), [Unity Asset Manager](/help/connect-unity) and [MyMiniFactory](/help/connect-myminifactory). Each guide ends with what to do when the app refuses a key.

A few settings have no field in the app and are only on [the command line](/help/cli): keeping Cesium ion models as glTF (`--cesium-gltf`), publishing new Thingiverse things and choosing their category (`--publish`, `--thingiverse-category`), creating an APS bucket (`--aps-create-bucket`, `--aps-region`), Meshy's refined previews (`--meshy-previews`), looking further back on Tripo and Rodin (`--tripo-days`, `--rodin-days`), and reading only some Unity collections (`--unity-collection`).

## It's a copy, not a move

Nothing on the source is deleted, changed or unpublished, unless you turn on the Beta option for Sketchfab models with downloads off, which makes each downloadable for a moment and switches it back ([how](/help/faq#can-it-copy-models-sketchfab-wont-let-me-download)). A model that has already arrived is skipped on the next run, so you can stop and start again at any time.

## The desktop app

Model Mover is also a desktop app for macOS, Windows and Linux: the same steps in its own window, with no terminal and no link to open. Install it from the [Releases page](https://github.com/chrispmonkey/modelmover/releases) once a desktop release is published. It keeps your remembered keys and its records of what was copied in the same places as the terminal version, so both know what the other copied. Closing its window while models are being copied asks first, and can keep copying from the menu bar or tray until the copy ends. The first time, it shows what your system may ask about, and why: see [Permissions in the desktop app](/help/desktop-permissions).

## Starting from the terminal

You need [Node.js](https://nodejs.org) 22 or newer.

```sh
npx github:chrispmonkey/modelmover
```

Your browser opens at `http://localhost:4949`. Keys set in the environment, or in a `.env` file, are held for each platform's connect step, so you don't paste them again: leave the key fields empty to use them. With `SKETCHFAB_API_TOKEN` and `LEPOLY_API_KEY` both set, the app connects Sketchfab → lepoly and opens straight on the models; you can change either side from the header: the **From** and **To** switchers pick another account at once, ⇄ swaps them, and **Accounts** adds, renames or forgets accounts. Run `modelmover` again while it runs and it opens the same app instead of a second one (`--new` starts another). If a page says to open the link from your terminal, paste that link into its **Or paste your link** field. See [the CLI reference](/help/cli) to move models without the browser.

## Getting around

- Press `?` anywhere (outside a text field) to open this help, and `/` to search the models.
- The **?** beside a field or an error opens the article that explains it.
