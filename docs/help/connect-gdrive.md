# Connecting Google Drive

The app reads and writes one folder of your **My Drive**. It only reads files you own. Files that others shared with you, Google Docs, Sheets and shortcuts are left out. Shared drives aren't supported.

Google has no simple API key for Drive. You need three things, all made in your own Google Cloud project:

- an **OAuth client id**
- its **client secret**
- a **refresh token** made with that client, allowed to use Drive

## Making them

1. In the [Google Cloud console](https://console.cloud.google.com/apis/library/drive.googleapis.com), choose or create a project and **enable the Google Drive API**.
2. Open [Google Auth Platform → Audience](https://console.cloud.google.com/auth/audience). Add your Google account as a **test user**, or publish the app.
3. Open [Clients](https://console.cloud.google.com/auth/clients) and create a client of type **Web application**. Under **Authorized redirect URIs**, add `https://developers.google.com/oauthplayground`. Copy the **client id** and **client secret**.
4. Open the [OAuth 2.0 Playground](https://developers.google.com/oauthplayground). Click the gear icon, tick **Use your own OAuth credentials**, and paste the client id and secret.
5. In the list of scopes, type `https://www.googleapis.com/auth/drive` and click **Authorize APIs**. Sign in with the account that has the models.
6. Click **Exchange authorization code for tokens** and copy the **refresh token**.
7. Paste all three into the app. On the command line, set `GDRIVE_CLIENT_ID`, `GDRIVE_CLIENT_SECRET` and `GDRIVE_REFRESH_TOKEN`.

The `drive` scope lets the token read and write your whole Drive. The app only works inside the folder you give it. It never deletes anything for good: files it replaces or removes go to the Drive trash.

While the app's audience is set to **Testing**, Google lets a refresh token work for 7 days. After that, make a new one in the Playground, or publish the app.

## Choosing the folder

Give a path such as `3D/Models`, or paste the folder's link from Drive. Leave it empty to use the top of My Drive. On the command line, use `--gdrive-folder`.

As a destination, the folder is made if it doesn't exist.

## How models are laid out

Each model is a folder: its files, a thumbnail and a `model.json`. `model.json` is written last, so a folder without one is unfinished. As a source, the app reads folders like these, and loose model files too. A loose file can have its details in a `<file name>.json` next to it.

When a model is copied again, the app replaces the files in its folder and moves the ones the new copy no longer has to the trash.

## Using it

In the app, pick **Google Drive** on **From** or **To**, and fill in **OAuth client id**, **OAuth client secret**, **Refresh token** and **Folder path or link** (empty for the top of My Drive). Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export GDRIVE_CLIENT_ID=… GDRIVE_CLIENT_SECRET=… GDRIVE_REFRESH_TOKEN=…
modelmover migrate --from gdrive --gdrive-folder 3D/Models --to lepoly --library drive --dry-run   # copying from Drive
modelmover migrate --from local --from-dir ~/models --to gdrive --gdrive-folder 3D/Models --dry-run   # copying to Drive
```

`GDRIVE_FOLDER` works in place of `--gdrive-folder`. The command line takes one Drive folder, so copy folder to folder through a local folder.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Google didn't accept this refresh token" | It was revoked, expired after 7 days in Testing, or was made with another client. Make a new one in the Playground with this client. |
| "Google didn't accept this client id and secret" | Copy both again from the Clients page. |
| "The refresh token was made without access to Drive files" | Make it again with the `https://www.googleapis.com/auth/drive` scope. |
| "The Google Drive API is not turned on" | Enable the Google Drive API in the client's Cloud project. |
| "There's no folder … in your Drive" | Check the path or link. As a source, the folder must exist. |
