# Connecting Thingiverse

[Thingiverse](https://www.thingiverse.com) keeps 3D printing designs as **things**. Each thing holds any number of files. The app reads and writes only **your own** things. It never touches things you liked, collected, made or downloaded.

You need one thing: a **user access token**. An app's "App Token" is not enough, because it doesn't act as you. It can't see your unpublished things and can't make new ones.

1. Sign in to Thingiverse and [create an app](https://www.thingiverse.com/apps/create). Any name will do. Set its **Redirect URI** to an address you control, or to `https://localhost/`. Copy the app's **Client ID**.
2. In the same browser, open this address with your Client ID in place of `CLIENT_ID`:
   `https://www.thingiverse.com/login/oauth/authorize?client_id=CLIENT_ID&response_type=token`
3. Approve the app. Thingiverse sends you to the redirect address. The address bar now ends with `#access_token=…`. Copy the token, the part after `access_token=` up to the next `&`. The page itself may fail to load, and that's fine.
4. Paste the token into the app. On the command line, set `THINGIVERSE_TOKEN`.

The token acts as you, so it can read and change all your things. To withdraw it, remove the app from your Thingiverse account settings. The app never deletes a thing, except one it made itself during an upload that failed partway.

## As a source

Every thing you designed is copied, **unpublished ones included**, with:

- its name and description, with the instructions added as an "Instructions" section
- its tags and categories
- its license
- its main image
- the date it was added

**Every file** of the thing is copied as it was uploaded, whether STL, 3MF, OBJ, STEP, SCAD or anything else. If the destination takes one file per model and no zip, the app sends the largest model file it takes, and the model's card says so.

## As a destination

Each model becomes a **new, unpublished thing**. It stays private to you until you publish it on Thingiverse. To publish each thing once its files are attached, pass `--publish` on the command line. The app has no field for it.

- **Files**: each file is attached on its own. A file kept in a sub-folder, such as `textures/wood.png`, is attached under its own name.
- **Image**: the model's thumbnail becomes the thing's first image.
- **Tags**: copied, up to 50.
- **Category**: Thingiverse requires one. New things go in **Other**, or the category named with `--thingiverse-category` on the command line, and the model's own categories are listed in the description.
- **License**: Thingiverse offers CC Attribution, Attribution-ShareAlike, Attribution-NoDerivs, Attribution-NonCommercial-ShareAlike, Attribution-NonCommercial-NoDerivs, CC0, GPL, LGPL and BSD. A model with any of these keeps it. Any other license, including CC Attribution-NonCommercial, Sketchfab's Standard and Editorial licenses, or no license at all, becomes **CC Attribution-NonCommercial-NoDerivs**, the most restrictive one Thingiverse offers. The dry run warns you, and the original license is named in the description.

If a file is refused partway through, the half-made thing is deleted, so running the copy again doesn't leave an empty thing behind.

## Using it

In the app, pick **Thingiverse** on **From** or **To**, and paste the token in **User access token**. New things stay unpublished and go in **Other**: publishing them and choosing another category are only on the command line. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export THINGIVERSE_TOKEN=…
modelmover migrate --from thingiverse --to local --to-dir ~/thingiverse-backup --dry-run   # copying from Thingiverse
modelmover migrate --from local --from-dir ~/prints --to thingiverse --thingiverse-category "3D Printing" --dry-run   # copying to Thingiverse (--publish)
```

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Thingiverse did not accept this access token" | Get a new token (steps 2 and 3). If you removed the app from your account, create it again. |
| "This token does not act as a Thingiverse user" | You pasted the App Token. Follow steps 2 and 3 to get a user access token instead. |
| "Thingiverse refused" | The token may belong to another account. Sign in as yourself and get a new one. |
