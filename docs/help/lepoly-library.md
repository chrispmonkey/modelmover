# Your Lepoly library

The **Lepoly library** tab works on everything your Lepoly key reaches, through the [Lepoly API](https://api.lepoly.com/v1/quickstart). It appears whenever Lepoly is connected, as the source or the destination.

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
