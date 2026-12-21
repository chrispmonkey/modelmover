# Limits and plans

Each platform limits what it takes. The app checks the limits of both sides before anything moves, so a model that can't fit is named up front instead of failing halfway. The platform's own answer always wins: these numbers are only used to warn early.

## Before a move

The **Check** step and the **practice run** show, for the pair you chose:

- the largest file the destination takes, and which models are over it;
- how many models would move, be skipped (already there) or fail, and why;
- what each field becomes on the destination, and what has no place there.

For lepoly as the destination, the app also knows your plan's storage, size per file and models per day. The lepoly API has no route that reports a plan, so the app announces a file larger than any plan takes, reads lepoly's refusal, and cancels. That announcement moves no bytes and doesn't count as a model.

| Before a move to lepoly | What the app does |
| --- | --- |
| Space over its plan (read-only) | Says so at the top, disables Move, and offers Compare plans and Check again |
| A file over the size per file | Marks the model "Over plan limit" and skips its download; optimizing may bring it under |
| Selection bigger than the storage | Warns, and suggests optimizing or moving fewer |
| More models than the daily allowance | Says how many days it takes |

## During a move

| lepoly answers | What happens |
| --- | --- |
| `PLAN_DAILY_MODEL_UPLOADS_REACHED`, `API_QUOTA_EXCEEDED` | The move waits and carries on by itself when lepoly accepts models again. Nothing is marked failed. |
| `PLAN_STORAGE_QUOTA_EXCEEDED`, `PLAN_SPACE_OVER_PLAN` | The move stops before the next model. Upgrade, optimize or remove models, then Resume. |
| `PLAN_UPLOAD_TOO_LARGE` | That model fails with the limit named; the rest carry on. |

A short "slow down" from any platform puts the model back in the queue and rests for a moment; you don't need to do anything.

## The numbers

| | Sketchfab | lepoly |
| --- | --- | --- |
| Size per file | Basic 100 MB, Pro 200 MB, Premium 500 MB | Free 100 MB, Starter 200 MB, Pro 500 MB, Team 1 GB, Enterprise 2 GB |
| Storage | | Free 500 MB, Starter 10 GB, Pro 50 GB, Team 100 GB per seat |
| Models per day | | Free 10, Starter 50, Pro 100, Team 300 per seat |
| Name | 48 characters | 200 characters |
| Description | 1024 characters | 5000 characters |
| Tags | 42, each up to 48 characters | none (kept in the description) |

S3-compatible storage takes objects up to 5 TiB; a local folder is limited only by the disk.

| Platform | What limits a copy |
| --- | --- |
| CGTrader | No published size or rate limits. Drafts only, with at least 5 tags (the app adds some). |
| Autodesk Platform Services | No published object size. Transient buckets delete files after 24 hours, temporary ones after 30 days. |
| Hugging Face | 500 GB a file. Private repos count toward the account's storage. |
| Cesium ion | Uploads count toward the account's storage; tiling can take up to an hour. |
| Meshy, Tripo, Rodin | Files are kept 3, 7 and 7 days; older generations can't be copied. |
| Google Drive | 5,120 GB a file. A refresh token made while the Google app is in Testing ends after 7 days. |
| Dropbox | 350 GB a file, and the account's free space. |
| Unity Asset Manager | No published size limit. |
| Thingiverse | No published size limit. |
| MyMiniFactory | 100 MB a file; the token lasts about six hours. |
 Scenario and echo3D publish no size limit; they refuse a file that's too big when it's uploaded. Polycam's API needs an Enterprise plan with the API add-on, and echo3D's conversions to GLB or USDZ count toward that account's storage and credits. Sizes are in binary units, as lepoly counts them (500 MB = 500 × 1024² bytes). The full tables are in [what moves](/help/what-moves#limits); lepoly's are on [lepoly.com/pricing](https://lepoly.com/pricing), Sketchfab's on [sketchfab.com/plans](https://sketchfab.com/plans).
