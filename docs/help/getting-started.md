# Getting started

This app copies your 3D models from one place to another: Sketchfab, Lepoly, Scenario, echo3D, Autodesk Platform Services, Hugging Face, Cesium ion, Google Drive, Dropbox, Unity Asset Manager, Thingiverse, MyMiniFactory, a folder on this computer, or S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). Polycam, Fab, Meshy, Tripo and Hyper3D Rodin can only be copied from, and CGTrader only copied to. It runs on your computer, and your keys stay in it.

## The six steps

1. **Where models come from.** Pick the source. Each card says what the app reads there.
2. **Where they go.** Pick the destination. Sketchfab → Lepoly is the most complete pair; any source can go to any destination that takes uploads.
3. **Connect each side.** Paste a token or key, or give a folder. Each step says where to get it, which permissions it needs, and checks it before going on. See [Connecting Sketchfab](/help/connect-sketchfab), [Lepoly](/help/connect-lepoly), [Scenario](/help/connect-scenario), [Polycam](/help/connect-polycam), [echo3D](/help/connect-echo3d), [Fab](/help/connect-fab), [CGTrader](/help/connect-cgtrader), [Autodesk Platform Services](/help/connect-aps), [Hugging Face](/help/connect-huggingface), [Cesium ion](/help/connect-cesium), [Meshy](/help/connect-meshy), [Tripo](/help/connect-tripo), [Hyper3D Rodin](/help/connect-rodin), [Google Drive](/help/connect-gdrive), [Dropbox](/help/connect-dropbox), [Unity Asset Manager](/help/connect-unity), [Thingiverse](/help/connect-thingiverse), [MyMiniFactory](/help/connect-myminifactory), [a local folder](/help/connect-local) or [S3-compatible storage](/help/connect-s3). You don't need a password manager: [Keeping your keys](/help/keys) shows the options.
4. **Check before moving.** The app shows the limits of both sides, which fields travel and how, and can do a **practice run**: it lists what would move, be skipped or fail, without downloading or uploading anything.
5. **Pick models and move.** Choose models in the grid, press **Copy**, and watch each card. When it's done, **Verify** checks that everything arrived and lets you retry only the models that failed.
6. **Verify.** The app checks that the counts match at the destination, lists anything that failed with **Retry failed only**, opens a sample in the 3D viewer, and exports the record as CSV.

The newest platforms (CGTrader, Autodesk Platform Services, Hugging Face, Cesium ion, Meshy, Tripo, Rodin, Google Drive, Dropbox, Unity, Thingiverse and MyMiniFactory) haven't been tried against live accounts yet. With those, do a practice run, then copy one model and check it before the rest.

## It's a copy, not a move

Nothing on the source is deleted, changed or unpublished. A model that has already arrived is skipped on the next run, so you can stop and start again at any time.

## Starting from the terminal

You need [Node.js](https://nodejs.org) 20.6 or newer.

```sh
npx github:chrispmonkey/modelmover
```

Your browser opens at `http://localhost:4949`. With `SKETCHFAB_API_TOKEN` and `LEPOLY_API_KEY` set, the app connects both and opens straight on the models; you can change either side from the header. See [the CLI reference](/help/cli) to move models without the browser.

## Getting around

- Press `?` anywhere (outside a text field) to open this help, and `/` to search the models.
- The **?** beside a field or an error opens the article that explains it.
