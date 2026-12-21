# FAQ

## Does it delete anything from the source?

No. Every pair is a copy. Nothing at the source is deleted, changed or unpublished, unless you turn on the Beta option **Make them downloadable just for this copy, then switch back** for Sketchfab models: it makes each one downloadable for a moment and switches it back (see [below](#can-it-copy-models-sketchfab-wont-let-me-download)).

## Can it copy models Sketchfab won't let me download?

Yes, with a **Beta** option you turn on for one copy: **Make them downloadable just for this copy, then switch back** (command line `--temporarily-downloadable`, MCP `temporarily_downloadable: true`). It is the one exception to "nothing on the source is changed", and it is off unless you turn it on.

**Who needs it.** Sketchfab lets owners on **Pro plans and up** download all their own models without making them downloadable ([Sketchfab help](https://help.sketchfab.com/en/articles/16152219-downloading-your-own-3d-models)), and the app always tries that first, so on those plans the option changes nothing. On a free **Basic** plan, Sketchfab only hands out a file for a model that is set to downloadable, so models with downloads turned off show **No download on Sketchfab**.

**Where it is.** In the settings panel beside the catalog, under **Models with no download**, when Sketchfab is the source. On a narrow window the panel folds under **More options**. Nothing turns it on: it shows as soon as one of your models qualifies. If none does (every model with downloads off is private, password-protected, a draft or for sale in the Store) the section says so, with how many of each, and **Re-check Sketchfab** looks again after you change them there.

**What it does, for each selected model with no download, one at a time:**

1. Just before that model's download, checks it is yours, published, public, not for sale in the Store and not already downloadable, and that your account has a view-only credit left (see below). Anything else is never touched.
2. Writes down in `download-window.json`, in the export folder, what the model's settings were (no key is written), then turns **Downloadable** on.
3. Waits for Sketchfab to prepare the file, downloads it, and **switches the model back** straight away, whether the download worked or not. It then reads the model again to check it really is back.

Only one model is downloadable at any moment, usually for a few seconds (longer for a large file). The app shows how long each one was, and the run ends with "N switched back, 0 left downloadable".

**What to know first:**

- **While a model is switched, anyone who can see it on Sketchfab can download it**, under its license. A Creative Commons license can't be taken back from someone who downloaded in that moment.
- Sketchfab needs a license for a downloadable model. A model with none is lent the most restrictive one, CC Attribution-NonCommercial-NoDerivs, for the moment and given its own back after.
- Sketchfab counts turning downloads off as converting a model to view-only, which uses one of your monthly **view-only credits** (Basic 10, Pro 50, Premium 200; [Sketchfab help](https://help.sketchfab.com/en/articles/16152582)). Each switch back can use one. The confirmation reads your credits and says "Switching back uses up to N view-only credits; this account has M left (renews DATE)". With fewer credits than models, only the first M (in copy order) are switched and the rest stay **No download**, because the app couldn't promise to switch them back.
- The model's **visibility is never changed**: it stays public, as it already is. Private, password-protected, draft and Store models are never touched.
- It adds a few seconds per model, and Sketchfab's API doesn't document the downloadable setting as one you can change ([Data API](https://docs.sketchfab.com/data-api/v3/index.html)): if Sketchfab changes it, the option stops working, and the app says so without changing anything.
- Pausing, stopping, Ctrl+C or closing the app switches back whatever is switched. If the computer crashes, the app switches it back the next time it starts with your Sketchfab account (the page, the terminal and an assistant all say so), or run `modelmover restore-downloads`. A model Sketchfab refuses to switch back is shown in red with a link to its edit page.

The option isn't remembered between copies, so it is never on by accident. A practice run counts the models it would switch and changes nothing.

**Afterwards**, the run's summary lists **Changes made to Sketchfab**: each model with its link, what was changed (Download No → Free → No, and any license lent) and when it was switched back. The same record is kept in `sketchfab-changes.csv` and `sketchfab-changes.json` in the export folder and next to the copy records (no keys); the command line prints its path and MCP returns it.

**If anything fails**, the message says what state the model is in now and gives the steps to do it yourself on Sketchfab, with the model's link:

- to switch one back: open its page → **Edit Properties** → **Download**: change **Free** to **No** → **Save Changes** (Sketchfab's [Making your models downloadable](https://help.sketchfab.com/en/articles/16152220));
- to download one yourself: on Pro and up, **Download 3D Model** on its page; on Basic, **Edit Properties** → **Download: Free** → **Save Changes**, download, then set it back to **No**.

All the cases are in [Troubleshooting: Sketchfab, doing it yourself](/help/troubleshooting#sketchfab-doing-it-yourself).

## Can I copy models I bought or liked on Sketchfab?

No. The app copies your own models only. Sketchfab's API doesn't offer purchases or likes for download through your token, and their licenses may not allow it.

## Which pairs work?

Any source to any destination that takes uploads. Sketchfab, lepoly, Scenario, echo3D, Autodesk Platform Services, Hugging Face, Cesium ion, Google Drive, Dropbox, Unity Asset Manager, Thingiverse, MyMiniFactory, a local folder and S3-compatible storage work in every direction. Some can only be read: Polycam, Meshy, Tripo and Hyper3D Rodin, because their APIs can't take finished models; Fab, because it has no API; and a `.zip`. CGTrader can only be written to. Sketchfab → Sketchfab isn't offered, because it would only duplicate the account. Sketchfab → lepoly is the most complete pair: it also optimizes, sends full quality later and checks your lepoly plan in detail. See [what moves](/help/what-moves).

## Which models are copied from Scenario, Polycam and echo3D?

Only 3D models:

- **Scenario:** the project's 3D assets that have finished processing. Images, video and audio are left alone.
- **Polycam:** captures with a mesh. Floor plans and splats have none, so they are left out.
- **echo3D:** the collection's model entries. Videos and images are left alone.

See [Scenario](/help/connect-scenario), [Polycam](/help/connect-polycam) and [echo3D](/help/connect-echo3d).

## Why can't I copy models into Polycam, Meshy, Tripo or Rodin?

Their APIs only make new models: Polycam's from photo sessions, and Meshy's, Tripo's and Rodin's from prompts or images. None of them can take a finished GLB or OBJ. You can copy what they made anywhere else.

## Why are only recent Meshy, Tripo and Rodin models found?

The generators keep the files only for a while: Meshy 3 days (14 for Text to 3D on a Studio team), Tripo and Rodin 7 days. After that there is nothing left to download, so older generations aren't listed. Copy new models soon after making them. Tripo also lists only the tasks of the API key you give it, so use the key you generated with. See [Meshy](/help/connect-meshy), [Tripo](/help/connect-tripo) and [Rodin](/help/connect-rodin).

## Why does CGTrader only make drafts?

So you can check each model before it goes on sale. The app sets the category, tags, license and price you chose, attaches the file and thumbnail, and stops there: you publish each draft on CGTrader yourself. CGTrader can't be a source, because its API can't list the models on your own account. See [CGTrader](/help/connect-cgtrader).

## Why can't I copy out of Cesium ion's 3D Tiles assets?

ion keeps them only as tiles, not as a model file. The app copies glTF assets, as GLB, and skips the rest. See [Cesium ion](/help/connect-cesium).

## Do Thingiverse and MyMiniFactory copies go public?

No. New Thingiverse things stay unpublished unless you pass `--publish` on the command line, and new MyMiniFactory objects are private. See [Thingiverse](/help/connect-thingiverse) and [MyMiniFactory](/help/connect-myminifactory).

## Have all the platforms been tried on real accounts?

Only **Sketchfab** and **lepoly** have been tried with real accounts. Every other platform (local folders, S3-compatible storage, Scenario, Polycam, echo3D, Fab, CGTrader, Autodesk Platform Services, Hugging Face, Cesium ion, Meshy, Tripo, Rodin, Google Drive, Dropbox, Unity Asset Manager, Thingiverse and MyMiniFactory) passes automated tests built from its API documentation, but hasn't been run against a real account yet. For those, start with a practice run, then copy one model and check it.

## What happens to tags and licenses?

They travel wherever the destination has a place for them. lepoly has no tag field, so tags, categories and the license go into the description, where lepoly's search reads them. Folder destinations keep everything in `model.json`. A line at the end of the description says where the model came from, and is read back if the model moves again.

## What if I close the browser?

The program in the terminal does the work; the page only shows it. Open the page again to see where it is.

## What if I stop the program?

If a Sketchfab model was made downloadable for the copy, it is switched back first (or at the next start, if the program couldn't: see [above](#can-it-copy-models-sketchfab-wont-let-me-download)). Run it again: models that arrived are skipped after checking they are still there, and the rest carry on. Where the destination supports it (lepoly's uploads use idempotency keys), a retry can't create a duplicate.

## Can I run two copies at once?

One at a time per program. Pause the copy before changing the source or destination.

## Does it cost anything?

The app is free and open source (Apache 2.0). The platforms' own plans and storage prices apply.

## Can I see what will happen first?

Yes. **Try a practice run** on the Check step, or `--dry-run` in the terminal, lists what would move, be skipped or fail and what each field becomes, without downloading or uploading anything.

## Where do the copies go?

Only where you send them. For Sketchfab → lepoly, a local copy of each file is also kept in the export folder unless you turn **Keep a copy** off.

## How does it know what I already copied?

Two ways. It keeps a record of every copy in one place on this computer (`~/Library/Application Support/Model Mover/records` on a Mac, `%APPDATA%\Model Mover\records` on Windows, `~/.local/state/modelmover/records` on Linux), per source account, destination account and library, with no keys; records from earlier versions' export folders are brought in. And when you open the catalog it looks at the destination: a copy that names its source model is **Already there**, one with the same name (and size, where known) is **Probably there**, for you to confirm with **Same model** or **Not the same**. Both start unchecked; check one to copy it again. [More](/help/troubleshooting#it-doesnt-remember-what-i-already-copied).

## Is it made by any of these platforms?

No. It isn't affiliated with, endorsed by or sponsored by Sketchfab, Epic Games (Fab), lepoly, Scenario, Polycam, echo3D, CGTrader, Autodesk, Hugging Face, Cesium, Meshy, Tripo, Hyper3D (Rodin), Google, Dropbox, Unity, Thingiverse, MyMiniFactory, Amazon Web Services, Cloudflare, Backblaze or MinIO. All product names and trademarks belong to their owners and are used only to say which platforms the app works with.

## Where are the security questions and fixes?

[Security questions](/help/security-faq) covers where keys are kept, the link in your terminal, and who can use the app. [Troubleshooting](/help/troubleshooting#symptoms-causes-and-fixes) lists symptoms, their causes and the fix for each.
