# Connecting echo3D

[echo3D](https://www.echo3d.com) keeps 3D content in **collections**. The app reads and writes one collection's **3D models**. Its videos and images are left alone.

You need three things from the echo3D console:

- the collection's **API key**, a few words and digits such as `quiet-hill-1234`
- an **API client id**
- the **API client secret**

1. In the [echo3D console](https://console.echo3d.com), open **Collections & Sharing**, then the collection's **API details**. Copy the **API key**.
2. In the same place, open **API clients** and create one. Copy the **client id** and the **client secret**. The secret is shown only once.
3. Paste all three into the app. On the command line, set `ECHO3D_API_KEY`, `ECHO3D_CLIENT_ID` and `ECHO3D_CLIENT_SECRET`.

An API client acts as the echo3D account that created it, in every collection that account can reach. echo3D has no read-only clients, so if you want to limit what a client can do, create it with an account that only has access to this collection. The app only works in the collection whose API key you give it. It never deletes anything there.

## As a source

Every 3D model in the collection is copied, with its name, tags, creation date and share link. echo3D has no name field, so the app uses the `name` metadata key it writes when it uploads, or the file name if there isn't one.

The default format is **GLB**. echo3D usually makes a GLB of every upload. If it hasn't, it converts the model when you copy it, which can take a few minutes for a large model. Choose another format with `--format`:

- `original`: the file as it was uploaded. An OBJ comes with its MTL and textures, and goes to the destination as a zip.
- `usdz`

If the destination doesn't take the format you chose, the app sends the next one it does take, and the model's card says so.

## As a destination

Each model is uploaded as a new entry in the collection. The app names the uploaded file after the model, then sets three metadata keys:

- `name`: the model's full name
- `description`: its description, with a line at the end naming where it came from and the license
- `tags`: its tags, separated by commas

echo3D takes GLB, glTF, OBJ, FBX, USDZ, STL and DAE files, one file per model. A model made of several files, such as a glTF with separate textures, should be converted to GLB first.

echo3D processes each upload. If processing takes longer than five minutes, the app finds the new entry by its file name and carries on.

## Using it

In the app, pick **echo3D** on **From** or **To**, and fill in **Collection API key**, **API client id** and **API client secret**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export ECHO3D_API_KEY=… ECHO3D_CLIENT_ID=… ECHO3D_CLIENT_SECRET=…
modelmover migrate --from echo3d --to local --to-dir ~/echo3d-backup --dry-run   # copying from echo3D (--format original, usdz)
modelmover migrate --from sketchfab --to echo3d --dry-run                        # copying to echo3D
```

The command line takes one collection, so copy collection to collection through a local folder.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "echo3D didn't accept this client id and secret" | Copy both again. If the secret is lost, create a new API client. |
| "echo3D knows no collection with this API key" | Copy the API key again from the collection's API details. |
| "This API client's account may not use this collection" | Create the API client with an account that has access to the collection. |
