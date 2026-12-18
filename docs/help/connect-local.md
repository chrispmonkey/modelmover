# Connecting a local folder

A folder on this computer can be a source or a destination. There is nothing to sign in to.

## As a source

Give the full path of a folder, such as `~/Documents/3D` or `C:\Users\you\3D`, or of a `.zip`.

- Every model file under the folder is found: `.glb`, `.gltf`, `.obj`, `.fbx`, `.stl`, `.ply`, `.usdz`, `.blend` and the other formats listed in [what moves](/help/what-moves#reading-a-local-folder).
- A `.gltf` brings the buffers and textures it names; an `.obj` brings its `.mtl` files and their textures.
- A sidecar gives a model its name, description, tags, license and collections: `chair.glb.json`, then `chair.json`, then the `"chair.glb"` entry of a `models.json` at the top. Without one, the file name becomes the name.
- A folder holding a `model.json` (one this app wrote, or your own) is one model, with the thumbnail it names.
- A `.zip` is unpacked to a temporary folder and read the same way. It can only be a source.

## As a destination

Give a folder; it's created if it doesn't exist. Each model gets a folder of its own, holding its files, its thumbnail and a `model.json` with everything the source knew about it. A model is written to a hidden temporary folder first and renamed into place when complete, so a half-copied model never looks finished.

The destination must be outside the source folder, or the copies would be read as new models next time.

## Using it

In the app, pick **Local folder** on **From** or **To**, and type the path in **Folder (or .zip to read from)**.

On the command line:

```sh
modelmover migrate --from local --from-dir ~/models --to lepoly --library imports --dry-run   # copying from a folder
modelmover migrate --from sketchfab --to local --to-dir ~/sketchfab-backup --dry-run        # copying to a folder
```

`~` means your home folder. The other side needs its own key in the environment, here `LEPOLY_API_KEY` or `SKETCHFAB_API_TOKEN`.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "There's no folder or .zip at …" | Check the path. `~` means your home folder. |
| "That's a file" | Give the folder it is in. |
| "A .zip can only be read" | Give a folder to copy into. |
| "This app may not use that folder" | Choose another, or change its permissions. |
