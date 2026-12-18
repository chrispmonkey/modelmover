# Your Lepoly library

The **Lepoly library** tab works on everything your Lepoly key reaches, through the [Lepoly API](https://api.lepoly.com/v1/quickstart). It appears whenever you have a Lepoly account, whatever the pair: the Lepoly destination's account, else the Lepoly source's, else your default Lepoly account. With several Lepoly accounts the tab is named after the one it shows (**Library · Studio**); switch accounts in the header or the Accounts panel to see another. Without a Lepoly account there is no tab, and if the last one goes while you are on it, the app goes back to **Copy**.

## What you can do

- Browse and search libraries, assets and collections.
- Create libraries, and delete empty ones.
- Upload new models from your computer.
- Rename assets and edit their descriptions.
- List an asset's versions, upload a new one, publish a draft, make a version current, delete one, and download any version's GLB or original file.
- Create, rename and delete collections, and add or take out assets.
- Delete assets.

Anything that deletes asks first, names what goes, and says it can't be undone. A **manage** key can do all of it; an **edit** key can't delete; a **read** key can only look.

Deleting an asset here also forgets it on the Move tab, so the model can be copied again.

## How it reaches Lepoly

The page never sees your key. It asks this app at `/api/lepoly/…`, which allows only the API's documented routes and adds the key on the way out.
