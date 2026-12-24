# Connecting Dropbox

The app reads and writes one folder of your Dropbox. You connect it with a small Dropbox app of your own, made in a few minutes in the App Console.

## Making the app

1. Open the [Dropbox App Console](https://www.dropbox.com/developers/apps) and click **Create app**. Choose **Scoped access**.
2. Choose the access:
   - **App folder**: the app only sees its own folder, `Apps/<app name>`. Safest, and right for copying models into Dropbox.
   - **Full Dropbox**: needed to read models that are already elsewhere in your Dropbox.
3. On the app's **Permissions** tab, tick `files.metadata.read`, `files.content.read` and `files.content.write`, then click **Submit**.

## Getting a token

**Quick, for a short run:** on the app's **Settings** tab, click **Generate** under *Generated access token*. Paste it into the app. Dropbox makes these tokens last only a few hours.

**For long runs, a refresh token.** Making one needs one command in a terminal (Terminal on a Mac, PowerShell on Windows: type `curl.exe` there); the app has no button for it yet.

1. On the **Settings** tab, copy the **App key** and **App secret**.
2. Open this address in your browser, with your app key in place of `APP_KEY`, and click **Allow**:
   `https://www.dropbox.com/oauth2/authorize?client_id=APP_KEY&response_type=code&token_access_type=offline`
3. Copy the code Dropbox shows, then run this in a terminal within a few minutes:
   `curl https://api.dropboxapi.com/oauth2/token -d code=THE_CODE -d grant_type=authorization_code -u APP_KEY:APP_SECRET`
4. Copy the `refresh_token` from the answer. Paste it into the app with the app key and app secret.

On the command line, set `DROPBOX_REFRESH_TOKEN`, `DROPBOX_APP_KEY` and `DROPBOX_APP_SECRET`, or just `DROPBOX_ACCESS_TOKEN`.

If you tick another permission later, make a new token. Old tokens don't get the new permission.

## Choosing the folder

Give a path such as `/3D/Models`. Leave it empty to use the top of your Dropbox, or of the app folder. On the command line, use `--dropbox-path`. As a destination, the folder is made if it doesn't exist.

Dropbox has no owner per file. Everything under the folder is read, including shared folders you have added to your Dropbox.

## How models are laid out

Each model is a folder: its files, a thumbnail and a `model.json`. `model.json` is written last, so a folder without one is unfinished. As a source, the app reads folders like these, and loose model files too. A loose file can have its details in a `<file name>.json` next to it.

When a model is copied again, the app replaces the files in its folder and deletes the ones the new copy no longer has. Deleted files stay in Dropbox's **Deleted files** for a while and can be restored. Files over 128 MB are sent in parts.

## Using it

In the app, pick **Dropbox** on **From** or **To**. Fill in **Refresh token**, **App key** and **App secret**, or only **Access token** for a short run, and **Folder** (empty for the top). Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export DROPBOX_REFRESH_TOKEN=… DROPBOX_APP_KEY=… DROPBOX_APP_SECRET=…   # or DROPBOX_ACCESS_TOKEN=…
modelmover migrate --from dropbox --dropbox-path /3D/Models --to local --to-dir ~/dropbox-copy --dry-run   # copying from Dropbox
modelmover migrate --from meshy --to dropbox --dropbox-path /Meshy --dry-run                               # copying to Dropbox
```

`DROPBOX_PATH` works in place of `--dropbox-path`.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Dropbox didn't accept this access token" | Copy it again, or generate a new one. |
| "The access token has expired" | Generated tokens last a few hours. Use a refresh token with the app key and secret instead. |
| "The Dropbox app is missing the … permission" | Tick it on the Permissions tab, click Submit, then make a new token. |
| "Dropbox didn't accept this refresh token" | It was revoked or made for another app. Make a new one. |
| "Dropbox didn't accept this app key and secret" | Copy both again from the Settings tab. |
| "There's no folder … in this Dropbox" | Check the path. An App folder app sees only its own folder, so give paths inside it. |
