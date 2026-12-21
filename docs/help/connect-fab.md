# Copying from Fab

[Fab](https://www.fab.com) is Epic Games' marketplace. It has **no API** for your library, so the app can't download from Fab directly. You export the assets from the Epic Games Launcher first, and the app reads the folder they land in.

Fab can only be a source. Nothing can be copied into Fab: publishing happens on fab.com, and there's no API for it.

## Export your assets

1. In the Epic Games Launcher, open the **Fab** tab, then settings (the gear). Under **Export Location**, choose a folder.
2. In your Fab library, select the assets. Ctrl+click (Cmd+click on a Mac) selects several.
3. Choose **Custom (disk location)** as the export target, and a format: **GLB** or **glTF** travel best, and FBX and OBJ work too. Then click **Export**.
4. In the app, choose **Fab (export folder)** and type that folder. On the command line, use `--from fab --from-dir <folder>`.

Unreal Engine-only content (`.uasset`, `.uproject`) can't be exported this way, and Fab doesn't export bundles as a whole. Epic's guide has the details: [Exporting assets from Fab in Launcher](https://dev.epicgames.com/documentation/fab/exporting-assets-from-fab-in-launcher).

## What comes along

Every model file in the folder is found, with the textures beside it, the same way as [a local folder](/help/connect-local). Fab writes no names, tags or licenses next to the files, so each model is named after its file or folder.

## Licenses

Most of a Fab library is other people's work. Fab's licenses let you use those assets in your own projects, but generally not share or sell the files themselves. Copying them to your own storage, such as a local folder, a private bucket or a private lepoly library, is a backup. Uploading them to a public profile or another marketplace may break the license. Every model copied from Fab carries a note saying so.

## Using it

In the app, pick **Fab (export folder)** on **From** and type the folder in **Fab export folder**. Fab isn't listed under **To**, since it can't receive models.

On the command line:

```sh
modelmover migrate --from fab --from-dir ~/FabExports --to local --to-dir ~/fab-backup --dry-run   # copying from Fab
```

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`. A destination other than a folder needs its own key in the environment.

## If it doesn't work

| The app says | What to do |
| --- | --- |
| "There's no folder or .zip at …" | Check the Export Location in Fab's settings, and type it exactly. |
| No models are found | Export the assets in an exchange format (GLB, glTF, FBX, OBJ, USD), not for Unreal Engine. |
| "This app may not use that folder" | Choose another folder, or change its permissions. |
