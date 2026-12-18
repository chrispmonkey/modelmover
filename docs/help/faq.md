# FAQ

## Does it delete anything from the source?

No. Every pair is a copy. Nothing at the source is deleted, changed or unpublished.

## Can I copy models I bought or liked on Sketchfab?

No. The app copies your own models only. Sketchfab's API doesn't offer purchases or likes for download through your token, and their licenses may not allow it.

## Which pairs work?

Any source to any destination that takes uploads. Sketchfab, Lepoly, Scenario, echo3D, Autodesk Platform Services, Hugging Face, Cesium ion, Google Drive, Dropbox, Unity Asset Manager, Thingiverse, MyMiniFactory, a local folder and S3-compatible storage work in every direction. Some can only be read: Polycam, Meshy, Tripo and Hyper3D Rodin, because their APIs can't take finished models; Fab, because it has no API; and a `.zip`. CGTrader can only be written to. Sketchfab → Sketchfab isn't offered, because it would only duplicate the account. Sketchfab → Lepoly is the most complete pair: it also optimizes, sends full quality later and checks your Lepoly plan in detail. See [what moves](/help/what-moves).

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

Only **Sketchfab** and **Lepoly** have been tried with real accounts. Every other platform (local folders, S3-compatible storage, Scenario, Polycam, echo3D, Fab, CGTrader, Autodesk Platform Services, Hugging Face, Cesium ion, Meshy, Tripo, Rodin, Google Drive, Dropbox, Unity Asset Manager, Thingiverse and MyMiniFactory) passes automated tests built from its API documentation, but hasn't been run against a real account yet. For those, start with a practice run, then copy one model and check it.

## What happens to tags and licenses?

They travel wherever the destination has a place for them. Lepoly has no tag field, so tags, categories and the license go into the description, where Lepoly's search reads them. Folder destinations keep everything in `model.json`. A line at the end of the description says where the model came from, and is read back if the model moves again.

## What if I close the browser?

The program in the terminal does the work; the page only shows it. Open the page again to see where it is.

## What if I stop the program?

Run it again: models that arrived are skipped after checking they are still there, and the rest carry on. Where the destination supports it (Lepoly's uploads use idempotency keys), a retry can't create a duplicate.

## Can I run two copies at once?

One at a time per program. Pause the copy before changing the source or destination.

## Does it cost anything?

The app is free and open source (Apache 2.0). The platforms' own plans and storage prices apply.

## Can I see what will happen first?

Yes. **Try a practice run** on the Check step, or `--dry-run` in the terminal, lists what would move, be skipped or fail and what each field becomes, without downloading or uploading anything.

## Where do the copies go?

Only where you send them. For Sketchfab → Lepoly, a local copy of each file is also kept in the export folder unless you turn **Keep a copy** off.

## Is it made by any of these platforms?

No. It isn't affiliated with, endorsed by or sponsored by Sketchfab, Epic Games (Fab), Lepoly, Scenario, Polycam, echo3D, CGTrader, Autodesk, Hugging Face, Cesium, Meshy, Tripo, Hyper3D (Rodin), Google, Dropbox, Unity, Thingiverse, MyMiniFactory, Amazon Web Services, Cloudflare, Backblaze or MinIO. All product names and trademarks belong to their owners and are used only to say which platforms the app works with.

## Where are the security questions and fixes?

[Security questions](/help/security-faq) covers where keys are kept, the link in your terminal, and who can use the app. [Troubleshooting](/help/troubleshooting#symptoms-causes-and-fixes) lists symptoms, their causes and the fix for each.
