# Privacy and security

## Everything runs on your computer

The app is a small program on this computer and a page in your browser. There is no server of ours in between: the program talks to Sketchfab, Lepoly or your storage directly, and to nothing else.

## Your keys never leave this machine

- Tokens and keys are held **in the program's memory only**. They are never written to disk, never sent back to the page, and forgotten when you disconnect or stop the program.
- They go only to the service they belong to: the Sketchfab token to Sketchfab, the Lepoly key to Lepoly, the S3 keys to the endpoint you gave.
- The page never sees them. It asks the program, which adds the key on the way out. Anything the program sends to the page is checked so that no key can slip into it, even inside an error message.
- Keys from environment variables (`SKETCHFAB_API_TOKEN`, `LEPOLY_API_KEY`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY`) are read the same way. Keep them in a password manager such as 1Password and pass them with `op run`, rather than in a file.

## The local server only answers this browser

- It listens on `127.0.0.1`, so other computers can't reach it.
- It refuses requests whose `Host` or `Origin` isn't its own, which stops other websites, and DNS rebinding, from using it.
- Every request that changes something must be JSON (or carry the app's own header), which a page on another site can't send without asking first, and the app never says yes.

## The page loads nothing from other sites

The page is served with a strict Content Security Policy: scripts, styles and connections come from this program only. Thumbnails from Sketchfab and Lepoly are the only outside content, and they are pictures. Help articles are rendered by a small renderer that shows any HTML in them as text, and links only to web addresses and to the help itself.

## What is written to disk

In the export folder you choose (`./modelmover-export` by default): copies of the models you moved, if you keep them; `transfers.json` and `manifest.json`, which record what moved where (ids and links, no keys); and temporary files while a model is in flight. Delete the folder whenever you like.

## Copy, not move

Nothing at the source is deleted, changed or unpublished. The only deletions the app makes are ones you ask for in the Lepoly library tab, after a confirmation that names what goes.
