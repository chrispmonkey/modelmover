# FAQ

## Does it delete anything from Sketchfab?

No. Every pair is a copy. Nothing at the source is deleted, changed or unpublished.

## Can I copy models I bought or liked on Sketchfab?

No. The app copies your own models only. Sketchfab's API doesn't offer purchases or likes for download through your token, and their licenses may not allow it.

## Which pairs work?

Any source to any destination that takes uploads: Sketchfab, Lepoly, a local folder and S3-compatible storage, in every direction except a `.zip`, which can only be read. Sketchfab → Lepoly is the most complete pair: it also optimizes, sends full quality later and checks your Lepoly plan in detail. See [what moves](/help/what-moves).

## What happens to tags and licenses?

They travel wherever the destination has a place for them. Lepoly has no tag field, so tags, categories and the license go into the description, where Lepoly's search reads them. Folder destinations keep everything in `model.json`. A line at the end of the description says where the model came from, and is read back if the model moves again.

## What if I close the browser?

The program in the terminal does the work; the page only shows it. Open the page again to see where it is.

## What if I stop the program?

Run it again: models that arrived are skipped after checking they are still there, and the rest carry on. Uploads to Lepoly use idempotency keys, so a retry can't create a duplicate.

## Can I run two moves at once?

One at a time per program. Pause the move before changing the source or destination.

## Does it cost anything?

The app is free and open source (Apache 2.0). The platforms' own plans and storage prices apply.

## Can I see what will happen first?

Yes. **Try a practice run** on the Check step, or `--dry-run` in the terminal, lists what would move, be skipped or fail and what each field becomes, without downloading or uploading anything.

## Where do the copies go?

Only where you send them. For Sketchfab → Lepoly, a local copy of each file is also kept in the export folder unless you turn **Keep a copy** off.

## Is it made by Sketchfab or Lepoly?

No. It isn't affiliated with Sketchfab, Epic Games or Lepoly.
