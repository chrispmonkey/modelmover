# Getting started

This app copies your 3D models from one place to another: Sketchfab, Lepoly, a folder on this computer, or S3-compatible storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO). It runs on your computer, and your keys stay in it.

## The six steps

1. **Where models come from.** Pick the source. Each card says what the app reads there.
2. **Where they go.** Pick the destination. Sketchfab → Lepoly is the most complete pair; any source can go to any destination that takes uploads.
3. **Connect each side.** Paste a token or key, or give a folder. Each step says where to get it, which permissions it needs, and checks it before going on. See [Connecting Sketchfab](/help/connect-sketchfab), [Lepoly](/help/connect-lepoly), [a local folder](/help/connect-local) or [S3-compatible storage](/help/connect-s3).
4. **Check before moving.** The app shows the limits of both sides, which fields travel and how, and can do a **practice run**: it lists what would move, be skipped or fail, without downloading or uploading anything.
5. **Pick models and move.** Choose models in the grid, press **Copy**, and watch each card. When it's done, **Verify** checks that everything arrived and lets you retry only the models that failed.
6. **Verify.** The app checks that the counts match at the destination, lists anything that failed with **Retry failed only**, opens a sample in the 3D viewer, and exports the record as CSV.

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
