# Connecting Hyper3D Rodin

The app can copy the models you generated with [Hyper3D Rodin](https://hyper3d.ai) through its API to any other destination. It can't copy models **into** Rodin, because Rodin's API only makes new models. It doesn't store finished ones.

1. Sign in to Hyper3D and open the API dashboard.
2. Create an API key and copy it.
3. Paste it into the app. On the command line, set `RODIN_API_KEY`.

The app finds your models through your account's usage history, so any key of the account works.

## What moves

Every task in your recent usage that still has a model file moves. A task less than 15 minutes old is left for next time, since it may still be generating.

**Rodin keeps generated models for 7 days.** So the app looks at the last 8 days. If an agreement with Hyper3D keeps them longer, set how far back to look with `--rodin-days`.

Each model comes in the format you generated it in. When a task has a GLB, the GLB is sent. An OBJ or FBX comes with its textures. Rodin's preview image becomes the thumbnail when there is one. Rodin's API returns no prompt or name for a past task, so a model is named after its day and the start of its id, for example *Rodin 2026-12-18 1a2b3c4d*.

Rodin's documentation doesn't say whether models made on the Hyper3D website appear in the API's usage history. If yours don't, the app can't see them.

## Using it

In the app, pick **Hyper3D Rodin** on **From** and paste the key in **API key**. Rodin can't be picked on **To**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export RODIN_API_KEY=…
modelmover migrate --from rodin --to local --to-dir ~/rodin --dry-run   # copying from Rodin
```

`--rodin-days` is only on the command line.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Rodin did not accept this API key" | Copy it again, or make a new one in the API dashboard. |
| "Rodin no longer has files for this task" | The 7 days passed and Rodin deleted them. Generate the model again. |
| No models found | Check that the models were made through the API in the last 7 days. |
