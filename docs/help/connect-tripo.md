# Connecting Tripo

The app can copy the models you generated with [Tripo](https://www.tripo3d.ai) through its API to any other destination. It can't copy models **into** Tripo, because Tripo's API only makes new models. It doesn't store finished ones.

1. Sign in to the [Tripo API console](https://developers.tripo3d.ai/en/keys) and open **API Keys**.
2. Create a key and copy it.
3. Paste it into the app. On the command line, set `TRIPO_API_KEY`.

**Use the key you generated with.** Tripo lists the tasks of one API key at a time. Models made with another key, or on the Tripo website, don't appear. To copy those too, connect again with each key.

## What moves

Every successful task that made a model file moves: text to model, image to model, texturing, conversions and the like. Rig checks and other tasks with no file are left out.

**Tripo keeps generated files for 7 days** unless your company has an Enterprise agreement that says otherwise. So the app looks at the last 9 days. If your files are kept longer, set how far back to look with `--tripo-days` (for example `--tripo-days 90`).

Each model comes in the format Tripo made it in, usually GLB, with Tripo's preview image as its thumbnail. Tripo's API returns no prompt or name for a past task, so a model is named after its kind, its day and the start of its id, for example *Tripo text to model 2026-12-17 1a2b3c4d*. Rename it in the destination if you like.

## Using it

In the app, pick **Tripo** on **From** and paste the key in **API key**. Tripo can't be picked on **To**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export TRIPO_API_KEY=…
modelmover migrate --from tripo --to local --to-dir ~/tripo --dry-run   # copying from Tripo
```

`--tripo-days` is only on the command line.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Tripo did not accept this API key" | Copy it again, or make a new one in the API console. |
| "Tripo no longer holds this task's files" | The 7 days passed and Tripo deleted them. Generate the model again. |
| No models found | Check that this is the key you generated with, and that the models are less than 7 days old. |
