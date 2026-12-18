# Connecting MyMiniFactory

[MyMiniFactory](https://www.myminifactory.com) keeps 3D printable designs as **objects**. The app reads and writes only **objects you designed**. It never touches what you liked, saved, bought or subscribed to.

You need a **user access token**. A MyMiniFactory **API key** isn't enough: it reads public pages only and gets no download links.

1. In your MyMiniFactory account settings, create an **API client**. Give it a redirect address you control, or `https://localhost/`. Copy its **client id**.
2. In the browser where you're signed in, open this address with your client id and redirect address in place of `CLIENT_ID` and `REDIRECT`:
   `https://auth.myminifactory.com/web/authorize?client_id=CLIENT_ID&redirect_uri=REDIRECT&response_type=token&state=modelmover`
3. Approve. MyMiniFactory sends you to the redirect address. The address bar now holds `#access_token=…`. Copy the token, the part after `access_token=` up to the next `&`. The page itself may fail to load, and that's fine.
4. Paste the token into the app. On the command line, set `MYMINIFACTORY_TOKEN`.

The token **lasts about six hours**. If a long copy stops with "did not accept this access token", get a new token and run the copy again. It carries on where it stopped. The token acts as you. The app never deletes anything on MyMiniFactory, because MyMiniFactory's API has no way to.

## As a source

Every object you designed is copied, private ones included, with:

- its name and description, with the printing details added as a "Printing details" section
- its tags and categories
- its license
- its main image
- its publication date

**Every file** of the object is downloaded as uploaded. If the destination takes one file per model and no zip, the app sends the largest model file it takes, and the model's card says so.

MyMiniFactory limits how many downloads it serves. If it starts refusing, wait half an hour and run the copy again. Sometimes MyMiniFactory answers with its object page instead of a file. The app refuses that page rather than saving it as a model.

## As a destination

Each model becomes a **new private object**. To make it public, change it on MyMiniFactory. MyMiniFactory reviews objects before they are shown publicly.

- **Files**: each file goes up as it is when MyMiniFactory takes its format: STL, OBJ, PLY, FBX, DAE, 3DS, BLEND, SCAD, PDF and other formats listed in its upload guide. A model in several files with sub-folders, such as a glTF with a textures folder, goes as one zip. A single GLB, GLTF, 3MF or USDZ file is refused: convert it to STL or OBJ first. MyMiniFactory only offers **STL** files for download on its site; other files are kept with the object.
- **Size**: at most 100 MB a file.
- **Image**: the model's thumbnail becomes the object's image.
- **Tags**: copied. A comma inside a tag becomes a space.
- **Source**: the model's original address is sent as its source.
- **Categories**: the upload API takes none, so they are listed in the description.
- **License**: MyMiniFactory sets licenses as permissions: credit, remixes, commercial use and sharing. A Creative Commons license is translated into those permissions. Any other license, or no license, asks for credit and allows no remixes, commercial use or sharing. Share-alike has no permission of its own. In every case the license is named in the description, and the dry run warns when it couldn't be matched exactly.

After the files are sent, the app checks MyMiniFactory's upload status and sends any file it calls failed once more.

## Using it

In the app, pick **MyMiniFactory** on **From** or **To**, and paste the token in **User access token**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export MYMINIFACTORY_TOKEN=…
modelmover migrate --from myminifactory --to local --to-dir ~/mmf-backup --dry-run   # copying from MyMiniFactory
modelmover migrate --from thingiverse --to myminifactory --dry-run                  # copying to MyMiniFactory
```

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "MyMiniFactory did not accept this access token" | It has probably expired after six hours. Get a new one (steps 2 and 3). |
| "This token does not act as a MyMiniFactory user" | You pasted an API key. Follow steps 1 to 3 to get a user access token. |
| "MyMiniFactory's firewall is holding requests back" | Wait half an hour, then try again. |
