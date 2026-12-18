# Connecting Meshy

The app can copy the models you generated with [Meshy](https://www.meshy.ai) through its API to any other destination. It can't copy models **into** Meshy, because Meshy's API only makes new models. It doesn't store finished ones.

1. Sign in to Meshy and open the [API Keys page](https://www.meshy.ai/developers/keys) of the Developer Platform.
2. Click **Create API Key**, give it a name, and copy the key. It starts with `msy_`, and Meshy shows it only once.
3. Paste it into the app. On the command line, set `MESHY_API_KEY`.

The key reads the tasks of the account that made it. If you set an IP allowlist on the key, the computer running the app must be on it.

## What moves

Every finished Text to 3D, Image to 3D, Multi-Image to 3D, Remesh and Retexture task moves. Unfinished and failed tasks, images, animations and rigs are left out. A Text to 3D preview that you later refined is left out too, because the refined model is the same shape with textures.

**Meshy keeps generated files for 3 days** (14 days for Text to 3D on a Studio team; Enterprise keeps them). Older tasks are gone from Meshy, so the app can't find them. Copy your models soon after you make them.

The default format is **GLB**. Choose another with `--format`: `fbx`, `obj`, `usdz`, `stl` or `3mf`. A task only has the formats you asked Meshy for. If it lacks the chosen one, or the destination doesn't take it, the next one that works is sent, and the model's card says so. An OBJ comes with its `.mtl` and textures.

Meshy's API gives a task no name, so the model is named after the start of its prompt. The full prompt goes in the description. Meshy has no tags or collections.

## Using it

In the app, pick **Meshy** on **From** and paste the key in **API key**. Meshy can't be picked on **To**. Choose the format when you pick models. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export MESHY_API_KEY=msy_…
modelmover migrate --from meshy --to lepoly --library meshy --dry-run   # copying from Meshy
```

Add `--meshy-previews` to also copy Text to 3D previews that you later refined. It is only on the command line.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Meshy did not accept this API key" | Copy it again, or make a new one. A revoked key stops working. |
| "This Meshy API key may not read tasks" | The key's IP allowlist doesn't include this computer, or the key can't read tasks. Change the allowlist or make another key. |
| "Meshy no longer has this task" | Meshy deleted the files when the task expired. Generate the model again. |
