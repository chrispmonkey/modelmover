# Privacy and security

## Everything runs on your computer

The app is a small program on this computer and a page in your browser. There is no server of ours in between: the program talks to the platforms you connect (Sketchfab, lepoly, CGTrader, Hugging Face, Google Drive and the rest) or your storage directly, and to nothing else.

## Your keys never leave this machine

- Tokens and keys are held **in the program's memory only**. They are never written to a file, never sent back to the page, and forgotten when you disconnect or stop the program, unless you tick **Remember on this computer**: then, once the connection works, they are saved in the operating system's keychain (macOS Keychain, Windows Credential Manager, Linux Secret Service), handed to its tool on standard input rather than on a command line, and listed by name only. [Keeping your keys](/help/keys#remember-on-this-computer) has the details.
- They go only to the service they belong to: the Sketchfab token to Sketchfab, the lepoly key to lepoly, the S3 keys to the endpoint you gave, and so on for every platform. Where a platform hands files over through another store, the key isn't sent on:
  - Autodesk Platform Services: the client id and secret go to Autodesk; files move through signed links to Autodesk's S3, without the token.
  - Cesium ion: the token goes to ion; uploads use the temporary storage credentials ion gives for each asset.
  - Hugging Face: the token goes to huggingface.co, and is dropped when a download is redirected elsewhere.
  - Google Drive: the client and refresh token go to Google's sign-in and the Drive API only.
  - Dropbox: the tokens go to Dropbox's API only.
  - Unity: the service account key goes to Unity's API; files go through signed upload and download links.
  - Thingiverse and MyMiniFactory: the token goes to their APIs, never to the storage files are uploaded to or downloaded from.
- The page never sees them. It asks the program, which adds the key on the way out. Anything the program sends to the page is checked so that no key can slip into it, even inside an error message.
- Keys from environment variables (`SKETCHFAB_API_TOKEN`, `LEPOLY_API_KEY`, `S3_ACCESS_KEY_ID` and the rest) are read the same way. You can paste them in the app each time, keep them in a `.env` file that only you can read, or pass them from a password manager. [Keeping your keys](/help/keys) shows each way.

## The local server only answers this browser

- It listens on `127.0.0.1`, so other computers can't reach it.
- It only answers the browser that opened the link printed in the terminal. Each start makes a new random secret (32 bytes) and puts it in that link, `http://localhost:4949/?token=…`. Opening the link turns the secret into a cookie that only this browser sends (`HttpOnly`, `SameSite=Strict`, named after the port), and takes it out of the address bar and the history. Every API request without it is refused, so other programs or other people on the computer can't use the app, and an old bookmark stops working when the app restarts. A script can send the secret as `Authorization: Bearer <secret>`. The secret is printed only in that link, and kept in one file only you can read (`running.json` in the per-user Model Mover folder, mode 0600, removed when the app stops), so that running `modelmover` again opens the app that runs instead of a second one. The desktop app hands its secret to its own window directly, and writes it nowhere. For automation, `MODELMOVER_TOKEN` sets a fixed secret: make it long and random, since anyone with it can use the app. [Security questions](/help/security-faq) answers the common questions.
- It refuses requests whose `Host` or `Origin` isn't its own, which stops other websites, and DNS rebinding, from using it.
- Every request that changes something must be JSON (or carry the app's own header), which a page on another site can't send without asking first, and the app never says yes.

## The page loads nothing from other sites

The page is served with a strict Content Security Policy: scripts, styles and connections come from this program only. Thumbnails from Sketchfab and lepoly are the only outside content, and they are pictures. Help articles are rendered by a small renderer that shows any HTML in them as text, and links only to web addresses and to the help itself.

## What is written to disk

In the export folder you choose (`./modelmover-export` by default): copies of the models you moved, if you keep them; `transfers.json` and `manifest.json`, which record what moved where (ids and links, no keys); `download-window.json`, if you used **Make them downloadable just for this copy**, which records which Sketchfab models were switched and their settings before (no keys); and temporary files while a model is in flight. Delete the folder whenever you like.

## Copy, not move

Nothing at the source is deleted, changed or unpublished, unless you turn on the Beta option **Make them downloadable just for this copy, then switch back**. It changes one setting, for a moment, on Sketchfab models you select that have downloads turned off: each is made downloadable just before its download and switched back right after, and while it is switched anyone who can see it can download it. A record of what was switched, with no key, is kept in `download-window.json` in the export folder until each is back. [How it works](/help/faq#can-it-copy-models-sketchfab-wont-let-me-download).

Deletions at a destination are limited to:

- ones you ask for in the lepoly library tab, after a confirmation that names what goes;
- files the app itself wrote, when it copies a model again into the same folder of a bucket, repo or drive (S3, Autodesk Platform Services, Hugging Face, Google Drive, Dropbox) and a file from the last copy is no longer part of the model. Google Drive moves them to the trash, and Dropbox keeps them in Deleted files;
- a half-made item from a copy that failed: a Thingiverse thing whose file didn't upload, or a Cesium ion asset whose upload failed.

CGTrader, Unity Asset Manager and MyMiniFactory are never deleted from. If a CGTrader file upload fails after the draft is made, the error names the draft for you to delete.
