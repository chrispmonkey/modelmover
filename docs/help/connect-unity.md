# Connecting Unity Asset Manager

[Unity Asset Manager](https://unity.com/products/asset-manager) is part of Unity Cloud. It keeps assets in **projects** of an **organization**, and groups them in **collections**. The app reads and writes the **3D models** of one project. Its audio, video, images and scripts are left alone.

You need a **service account** key: its **key id** and **secret key**. You also need the **organization id**. If the service account reaches more than one project, you need the **project id** too.

1. In the [Unity Cloud dashboard](https://cloud.unity.com), open **Administration → Service accounts** and create one.
2. Under **Keys**, add a key. Copy the key id and the secret key. The secret is shown once.
3. Give the service account a role in the project. To read, **Asset Management Viewer** is enough. To copy models into the project, give it **Asset Management Contributor**, or the organization role **Asset Manager Admin**.
4. Copy the organization id. It is in **Administration → Organization**.
5. Paste the key id, the secret key and the organization id into the app. If the app says the service account reaches several projects, it lists them with their ids: paste the id of the one you want. A project id is also in the project's address in the dashboard.

On the command line, set `UNITY_KEY_ID`, `UNITY_SECRET_KEY` and `UNITY_ORGANIZATION_ID`. Add `--unity-project <id>` (or `UNITY_PROJECT_ID`) when the service account reaches several projects.

## As a source

Every asset of type **3D Model** in the project is read. So is any other asset whose files include a 3D model. Assets linked in from another project are left to that project. When an asset has a submitted version and a newer draft, the submitted version is copied.

Each model keeps its name, description, tags and collections. Collections inside others keep their full path, such as `Environment/Trees`. The files come from the asset's source dataset, with their folders kept, so a glTF arrives with its .bin and textures. Unity's own preview image comes along as the thumbnail.

To read only some collections, add `--unity-collection "Environment/Trees"` (repeat it, or separate paths with commas).

## As a destination

Each model becomes a new asset of type **3D Model** in the project, with its name, description and tags. All of its files go into the asset's source dataset, so a model in several files is kept as it is. Each file is sent to Unity's storage through a signed link, then finalized. The new version is then submitted. If Unity is still making previews, it is submitted when they are done.

Collections are matched by path in the project. A missing one is made, along with any collection it sits inside.

Asset Manager has no field for licenses, categories or the author. Those go in one line at the end of the description, with a link to where the model came from. Unity makes its own preview when the asset has one 3D file.

## Using it

In the app, pick **Unity Asset Manager** on **From** or **To**, and fill in **Service account key id**, **Secret key**, **Organization id** and, if the account reaches several projects, **Project id**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export UNITY_KEY_ID=… UNITY_SECRET_KEY=… UNITY_ORGANIZATION_ID=…
modelmover migrate --from unity --unity-project <id> --to local --to-dir ~/unity --dry-run              # copying from Unity
modelmover migrate --from fab --from-dir ~/FabExports --to unity --unity-project <id> --dry-run       # copying to Unity
```

`--unity-collection` (reading only some collections) is only on the command line.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Unity didn't accept this key id and secret key" | Copy both again. If the secret is lost, add a new key to the service account. |
| "Unity knows no organization …" | Check the organization id, and that the service account belongs to that organization. |
| "This service account reaches N projects" | Paste the id of the project to use. |
| "This service account reaches no project with the id …" | Check the project id, and give the service account a role in that project. |
| "This service account has no Asset Manager role in this project" | Give it Asset Management Viewer to read, or Contributor to copy models in. |
