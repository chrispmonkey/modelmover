# Troubleshooting

Every failed model shows what went wrong, in plain words, on its card. **Retry failed only** sends those models again and leaves the rest alone. When a platform gives a request id, the card shows it: quote it to that platform's support.

## Rate limits

A platform that says "slow down" puts the model back in the queue; the app rests a little longer each time and carries on by itself. You don't need to do anything. If it happens while connecting, wait a minute and try again.

## Plan limits

| You see | What to do |
| --- | --- |
| "Over plan limit" on a card | The file is larger than the destination takes. For Sketchfab → Lepoly, choose **Optimized now, full quality later**; otherwise upgrade the destination's plan or leave the model out. |
| The move waits at a daily limit | Nothing to do: it carries on by itself when the platform accepts models again. Leave the app running, or run it again later. |
| The move stops on storage | Upgrade, optimize or remove models in the destination, then **Resume**. Nothing was marked failed. |
| "This space is over its plan" | Lepoly made the space read-only. Remove models or upgrade, then **Check again**. |

See [limits and plans](/help/limits-and-plans) for the numbers.

## Expired links

Sketchfab's download links last about five minutes, and Lepoly's fifteen. The app asks for a fresh link on every attempt, so an expired link only shows up as a failure if the platform refuses again: press **Retry failed only**.

## Failed items

| You see | What it means |
| --- | --- |
| "No download on Sketchfab" | Sketchfab has no processed file for that model, often because its upload failed processing. Re-upload it on Sketchfab, or upload the original by hand. |
| `ingest.*` failures from Lepoly | Lepoly couldn't read the file. Try another format for that model; GLB is the most reliable. |
| Sketchfab processing failed | Sketchfab couldn't read the file. Try another format from the source. |
| "Lepoly is processing" for a long time | Large models take a while. The next run picks it up where it is. |
| A model is skipped | It is already at the destination. Delete it there to copy it again. |

## Connecting

Each connect step checks the key and says which field is wrong. See [Sketchfab](/help/connect-sketchfab#if-it-doesnt-connect), [Lepoly](/help/connect-lepoly#if-it-doesnt-connect), [local folder](/help/connect-local#if-it-doesnt-connect) and [S3](/help/connect-s3#if-it-doesnt-connect).

## Starting over

Everything that arrived is recorded on this computer (`transfers.json`, and `manifest.json` for Sketchfab → Lepoly, in the export folder). Running again skips what is still at the destination. To copy everything again, choose another destination or delete those records.

## The app itself

| You see | What to do |
| --- | --- |
| "Open this app from http://localhost:…" | The page was opened from another address. Use the one the terminal printed. |
| The port is in use | The app tries the next 19 ports and prints the one it got. `--port` chooses another. |
| No 3D buttons | Run `npm install` where the app is, so three.js is installed. |
