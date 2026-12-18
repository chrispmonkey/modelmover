# Connecting Scenario

[Scenario](https://www.scenario.com) keeps generated and uploaded assets in **projects**. The app reads and writes one project's **3D assets**. Its images, videos and audio are left alone.

You need an **API key** and its **API secret**. If the key reaches more than one project, you also need the **project id**, which starts with `proj_`.

1. In [Scenario](https://app.scenario.com), open the project, then its API settings, and create an API key.
2. Copy the key and the secret. The secret is shown once.
3. Paste both into the app. If the app says the key reaches several projects, it lists them with their ids: paste the id of the one you want.

On the command line, set `SCENARIO_API_KEY` and `SCENARIO_API_SECRET`, and add `--scenario-project proj_…` when the key reaches several projects.

## As a source

Every 3D asset of the project that has finished processing is read, whether it was uploaded or generated (image to 3D, text to 3D…). Each one keeps its name, description, tags and collections. The file is the original Scenario holds, usually a GLB.

## As a destination

Each model is uploaded as a new 3D asset in the project, with its name, description and tags. Collections are matched by name in the project, and made when none has that name. Scenario takes GLB, glTF, OBJ, FBX, STL, PLY and VOX files. A model in several files, such as a glTF with separate textures or an OBJ with an MTL, can't go up as one asset, so convert it to GLB first.

Scenario has no field for licenses, categories or the author. Those go in one line at the end of the description, with a link to where the model came from.

## Using it

In the app, pick **Scenario** on **From** or **To**, and fill in **API key**, **API secret** and, if the key reaches several projects, **Project id**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export SCENARIO_API_KEY=… SCENARIO_API_SECRET=…
modelmover migrate --from scenario --scenario-project proj_… --to lepoly --library scenario --dry-run   # copying from Scenario
modelmover migrate --from local --from-dir ~/models --to scenario --scenario-project proj_… --dry-run   # copying to Scenario
```

`SCENARIO_PROJECT_ID` works in place of `--scenario-project`. The command line takes one project, so copy project to project through a local folder.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Scenario didn't accept this key and secret" | Copy both again. If the secret is lost, make a new key. |
| "This key reaches N projects" | Paste the id of the project to use. |
| "This key reaches no project with the id …" | Check the project id; it starts with `proj_`. |
| "This key may not read assets in this project" | Make the key in that project. |
