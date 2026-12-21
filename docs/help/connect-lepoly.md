# Connecting lepoly

lepoly needs an **API key** from your space. Keys start with `lp_`.

## Get a key

1. In [lepoly](https://lepoly.com/app), open your space's settings, then **API keys**.
2. Create a key and choose its preset:
   - **read** is enough to copy models *out of* lepoly;
   - **edit** or **manage** is needed to copy models *into* lepoly (they can upload). **manage** can also delete, which only the lepoly library tab uses, and only when you ask.
3. Copy the key: lepoly shows it **once**. Paste it in the app.

## As a source

The app reads every asset in the libraries the key reaches, with their collections. On the command line, `--library` reads only the libraries you name. It downloads each asset's current version in its original file; when lepoly has no original, it asks lepoly for a GLB export.

## As a destination

Choose the library models go into, or create one. Each model becomes a new asset there. Tags, categories and the license go into the description, because lepoly has no tag field and its search reads descriptions. Collections of the same name are created and filled at the end.

The app checks your plan before anything moves (storage, size per file, models per day) and says what won't fit. See [limits and plans](/help/limits-and-plans).

## Using it

In the app, pick **lepoly** on **From** or **To**, and paste the key in **API key**. As a destination, you choose the library, or **New library…**, when you pick models. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export LEPOLY_API_KEY=lp_…
modelmover migrate --from lepoly --library props --to local --to-dir ~/lepoly-backup --dry-run   # copying from lepoly
modelmover migrate --from local --from-dir ~/models --to lepoly --library imports --dry-run     # copying to lepoly
```

As a source, `--library` takes library slugs or ids, separated by commas; without it, every library the key reaches is read. As a destination, it names one library, which is made if none has that name.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "lepoly didn't accept this key" | It may be mistyped, expired or revoked. Make a new one. |
| "This key can only read" | To copy into lepoly, make a key with the edit or manage preset. |
| "A lepoly API key starts with lp_" | Copy the whole key, including `lp_`. |
