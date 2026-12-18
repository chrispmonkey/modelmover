# Connecting Cesium ion

[Cesium ion](https://ion.cesium.com) hosts 3D data and streams it to globes and maps. Each thing you upload becomes an **asset**. The app reads and makes assets in your ion account with one **access token**.

1. Sign in to [Cesium ion](https://ion.cesium.com) and open **Access Tokens**.
2. Click **Create token**. Give it a name, such as `Model Mover`.
3. Under scopes, turn on **assets:list**, **assets:read** and, to copy models into ion, **assets:write**. Leave the token's assets set to **All assets**.
4. Click **Create**, copy the token, and paste it into the app. On the command line, set `CESIUM_ION_TOKEN`.

The **Default Token** won't work: it can't list assets. A token with `assets:write` can change and delete your assets, so keep it private. The app never deletes or changes an asset that is already in ion. It only deletes an asset it has just made itself when the upload of its files fails.

## As a source

Only **glTF assets** can be copied out of ion. These are the assets made with **3D Model (convert to glTF)**. ion keeps each one as a single GLB, and the app copies that file with the asset's name, description, attribution, labels (as tags) and date.

Everything else stays where it is:

- **3D Tiles assets**, including models you uploaded with **3D Model (tile as 3D Tiles)**, scans and photogrammetry. ion stores these only as tiles, and it has no way to get a model file back out of them. Its archives download the tiles, not your original file. If you still have the original, copy it from where it is, such as a local folder.
- Terrain, imagery, KML, CZML and GeoJSON assets.
- Assets from the **Asset Depot**, such as Cesium World Terrain, and assets that other people in a shared account uploaded.
- Assets still being processed, or that failed.

The only format is `glb`.

## As a destination

Each model becomes a new asset, made from your file with the **3D Model** source type. ion takes GLB, glTF, OBJ, FBX and COLLADA (DAE) files, or a zip of them. An OBJ goes with its MTL and textures, and a glTF goes with its `.bin` and textures. The files keep their names, so the model still finds its textures.

By default, ion **tiles the model as 3D Tiles**, ready to stream on a globe. To keep it as a single glTF model instead, add `--cesium-gltf` on the command line. The app has no field for it, so it always tiles. A glTF asset can also be copied out of ion again later.

The app sets these fields on the new asset:

- **name**: the model's name
- **description**: its description, followed by a line that says where it came from, its tags and its license
- **attribution**: the author credit, which ion shows wherever the asset is displayed

ion processes each upload, which can take from a minute to an hour for a large model. The app follows each one until it's ready. If ion can't read the file, the model's card says so, and the asset is left in ion with its error so that you can look at it.

New assets are private to your account. Share them with ion access tokens. Uploads count toward your ion storage quota. When the quota is full, ion refuses new assets until you free up space or upgrade your plan.

ion doesn't place the model on the globe. Set its location in ion's location editor.

## Using it

In the app, pick **Cesium ion** on **From** or **To**, and paste the token in **Access token**. As a destination, models are tiled as 3D Tiles; keeping them as glTF is only on the command line. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export CESIUM_ION_TOKEN=…
modelmover migrate --from cesium --to local --to-dir ~/ion-backup --dry-run                # copying from Cesium ion
modelmover migrate --from local --from-dir ~/models --to cesium --cesium-gltf --dry-run   # copying to Cesium ion, kept as glTF
```

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Cesium ion did not accept this access token" | Copy the token again. If it was deleted, make a new one. |
| "This token lacks assets:list" | You may have pasted the Default Token. Make a new token with assets:list, assets:read and assets:write. |
| "This token lacks assets:write" | The token can read but not upload. Make a token with assets:write to copy models into ion. |
| "Cesium ion needs a plan upgrade" | Your account is over its storage quota. Delete some assets or upgrade your plan. |
