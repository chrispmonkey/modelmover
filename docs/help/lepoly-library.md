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

## Browsing a big library

The models are shown as on the **Copy** tab: a sticky toolbar, **Grid** or **List**, a sort menu (recently updated, newest, name, size, faces, versions) that the list's column headers also drive, and pages of 24, 48, 96 or 200. The layout, page size and sort are remembered on this computer, separately from the Copy tab's.

- **Search** filters by name as you type, then adds what Lepoly's own search finds (descriptions, similar meaning), marked *matched by …*.
- **Filters**: the current version's state (Ready, Processing, Failed, and Has drafts when Lepoly says), format, file size, when it was last updated, and how many versions. They combine with the search and with the collection picked on the left. The list shows version, format, size, faces, the collections a model is in (read when the library has 30 collections or fewer) and when it was updated.
- **Select all** takes everything the search and filters let through, on every page; **Select this page** only the page; **Select none** clears everything, hidden or not. Shift-click (or Shift+Space) selects a range. If filters hide some of the selection, the toolbar says so, with **Show**. Adding to a collection, taking out and deleting act on the whole selection, across pages.

Lepoly lists a library 100 models at a time with no total and no way to jump to a page, so the app reads the whole library or collection when you open it, up to 5,000 models, and shows the first page as soon as it arrives. Search, filters, sorting and pages then work at once, on all of them. A library with more says how many it read and offers to read the rest.

## How it reaches Lepoly

The page never sees your key. It asks this app at `/api/lepoly/…`, which allows only the API's documented routes and adds the key on the way out.
