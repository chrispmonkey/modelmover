# Security questions

Short answers about your keys, your files and who can use the app. [Privacy and security](/help/privacy-security) has the full picture, and [Keeping your keys](/help/keys) shows every way to give the app a key.

## Where are my keys kept?

In the program's memory, while it runs. Nothing else, unless you ask:

- With **Remember on this computer** ticked, an account's key is saved in the operating system's keychain once its connection has worked: macOS Keychain, Windows Credential Manager, or the Linux Secret Service (GNOME Keyring, KWallet). Each account is saved on its own, and only when you tick it.
- Keys are never written to a file by the app, and never sent back to the browser page. The page only sees an account's name, its platform and whether its key works.
- Keys you put in environment variables or a `.env` file stay where you put them. The app reads them; it doesn't copy them anywhere.
- A key sent from a paired phone (only one you allowed to change accounts, in Accounts → Phone remote) arrives over the phone remote's TLS 1.3 connection to this computer's pinned certificate, optionally sealed again end to end, and is then kept like a pasted one: in memory, or the keychain if asked. No answer, event, log or file of the phone remote ever holds it.

## Are my keys encrypted?

- **Saved keys** are encrypted by the operating system's keychain, which unlocks with your login.
- **To the platforms**, every key travels over HTTPS, to that platform only: the Sketchfab token to Sketchfab, the lepoly key to lepoly, and so on.
- **Between your browser and the app**, keys don't travel at all: you type a key into the page once, and it goes over the loopback connection (`127.0.0.1`) to the program on the same computer, which keeps it. Loopback traffic never leaves the computer and never touches a network card, so there is nothing on the wire to intercept. That is why local tools such as Jupyter and code-server use plain `http://localhost` too: a certificate for `localhost` can't be issued by a public authority, and a self-signed one would only train you to click through browser warnings.

## Can other websites use the app?

No. The app checks every request before reading it:

- The `Host` must be `localhost` or `127.0.0.1` with the app's port, which stops DNS rebinding.
- The browser's `Origin` and `Sec-Fetch-Site` headers must say the request comes from the app's own page (or from the address bar). Another site may link to the app, but it can't call it, not even with a hidden image or script.
- Anything that changes something must be JSON or carry the app's own header, which another site can't send without asking the app first, and the app never says yes.

## Can other programs or people on my computer use it?

Not without the link. Each time it starts, Model Mover makes a new random secret (32 bytes) and prints a link with it in the terminal, such as `http://localhost:4949/?token=…`. Opening that link stores the secret in a cookie that only this browser sends (`HttpOnly`, `SameSite=Strict`, one per port), and the secret is removed from the address bar and the history at once. Every API request without it is refused. Scripts can send it as `Authorization: Bearer <secret>`.

The secret is never printed anywhere else, never written to a file and never put in an error message. For automation you can fix it with the `MODELMOVER_TOKEN` environment variable; make it long and random (`openssl rand -base64 32`), since anyone who has it can use the app.

## Why does an old bookmark say "Open Model Mover from the link in your terminal"?

Because the secret is new every launch, so a bookmark, an old tab or a restarted app no longer matches. Open the link the terminal printed this time, or paste it (or just the part after `token=`) into the page's **Or paste your link** field. Running `modelmover` again also works: while the app runs, it opens the running app with the right link instead of starting another. The app opens the right link by itself unless you started it with `--no-open`. The desktop app never asks: it signs its own window in. See [troubleshooting](/help/troubleshooting#symptoms-causes-and-fixes).

## Does the app send my data anywhere else?

No. The program talks only to the platforms you connect, and to your own folders and buckets. There is no server of ours, no analytics and no tracking. The page loads scripts and styles from the program only; thumbnails from the platforms are the only outside pictures.

## What does the MCP server see?

The [MCP server](/help/mcp) reads keys from its environment or from accounts saved in the keychain, never from the assistant: no tool takes a key, so keys never pass through the conversation. If a key ever turned up in a result, it would be replaced by `[redacted]`. It runs over standard input and output, not over the web, so it doesn't need the session link.

## How do I remove saved keys?

Any of these:

- In the app, **Accounts**, then **Forget** next to an account, or **Forget all saved keys**.
- On the command line: `modelmover keys forget <account-id>` (or a platform name for all its accounts), or `modelmover keys forget-all`.
- In the operating system: Keychain Access on macOS, Credential Manager on Windows, Seahorse (Passwords and Keys) on Linux; the items are under the name "Model Mover".

Revoking the key on the platform itself also works, and stops it everywhere.

## What happens to my files?

Every pair is a copy: nothing at the source is deleted, changed or unpublished, unless you turn on the Beta option that makes Sketchfab models downloadable for a moment each and switches them back. On the destination, new models arrive as drafts, unpublished or private where the platform has that choice (Sketchfab, Thingiverse, CGTrader), unless you ask otherwise. The app deletes only what you ask for in the lepoly library, and files it wrote itself when a model is copied again into the same folder. [Privacy and security](/help/privacy-security#copy-not-move) lists every case.

## Environment variables or saved keys: which wins?

The environment. A key set in an environment variable or a `.env` file is used over a saved account for that platform, in the app, on the command line and in the MCP server. It shows in **Accounts** as **Env**, read-only: to change it, change the variable and start the app again.
