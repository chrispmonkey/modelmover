# Connecting Autodesk Platform Services (APS)

[Autodesk Platform Services](https://aps.autodesk.com) (APS, once called Forge) stores files in **buckets** in its Object Storage Service (OSS). The app reads and writes one bucket that belongs to **your own APS application**, the same way it uses an S3 bucket.

You need:

- your APS application's **client id**
- its **client secret**
- the **bucket key**: the bucket's name, 3 to 128 lower-case letters, digits, hyphens, underscores and dots
- a **prefix** (optional) to keep the models in one folder of the bucket

## Getting the client id and secret

1. Sign in to the [APS developer portal](https://aps.autodesk.com/myapps) and open **Applications**.
2. Create an application (a **Server-to-Server** or **Traditional Web App** both work) or pick an existing one. Make sure it has the **Data Management API** turned on.
3. Copy the **Client ID** and the **Client Secret**.
4. Paste them into the app with the bucket key. On the command line, set `APS_CLIENT_ID` and `APS_CLIENT_SECRET` and name the bucket with `--aps-bucket`.

The app signs in as the application itself (two-legged OAuth). It asks for the scopes `bucket:read bucket:create data:read data:write data:create`.

## The bucket

In OSS, only the application that **owns** a bucket can list it or read and write its files. Use a bucket your application created, or let the app create one with `--aps-create-bucket` on the command line. The app's connect step has no field for it, so there the bucket must already exist. Bucket keys are shared by every APS application in the world, so a common name may already be taken. Put something of your own in it, such as `yourcompany-models`.

A bucket the app creates keeps its files until they are deleted (the **persistent** policy). You can choose where it is stored with `--aps-region`: US (the default), EMEA, AUS, CAN, DEU, IND, JPN or GBR.

A bucket with the **transient** policy deletes its files after 24 hours, and **temporary** after 30 days. The app warns you before copying into one.

## How models are laid out

Each model is a folder under the prefix: its files, a thumbnail and a `model.json`. `model.json` is written last, so a folder without one is unfinished. As a source, the app reads folders like these, and loose model files too.

When a model is copied again, the app replaces the files in its folder and removes the ones the new copy no longer has. It doesn't touch anything else in the bucket.

Files are uploaded straight to Autodesk's storage through signed links, in parts of 16 MB or more, and downloaded the same way.

## What isn't supported

- **Autodesk Construction Cloud, BIM 360, Fusion Team and Docs** projects and folders. Reaching them needs you to sign in as a user (three-legged OAuth), which the app doesn't do. Use a bucket that your application owns instead.
- **Model Derivative.** The app copies files as they are. It doesn't translate them or make viewables, so they don't appear in the APS Viewer until you translate them yourself.

## Using it

In the app, pick **Autodesk Platform Services** on **From** or **To**, and fill in **Client ID**, **Client secret**, **Bucket key** and, if you want one, **Folder prefix**. In the app the bucket must already exist. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export APS_CLIENT_ID=… APS_CLIENT_SECRET=…
modelmover migrate --from aps --aps-bucket yourcompany-models --to local --to-dir ~/aps-copy --dry-run   # copying from APS
modelmover migrate --from lepoly --to aps --aps-bucket yourcompany-models --aps-create-bucket --aps-region EMEA --dry-run   # copying to APS
```

`--aps-prefix` keeps the models in one folder of the bucket. `--aps-create-bucket` and `--aps-region` are only on the command line.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "APS didn't accept this client id and secret" | Copy both again from the developer portal. If you changed the secret there, use the new one. |
| "There is no bucket with this key" | Check the spelling, or create it with `--aps-create-bucket` on the command line. |
| "Only the application that owns this bucket can use it" | The bucket was created by another APS application. Use that application's id and secret, or another bucket. |
| "That bucket key is already taken" | Bucket keys are shared across all of APS. Choose a more specific one. |
| "APS refused the scopes this app needs" | Turn on the Data Management API for the application in the developer portal. |
| "Couldn't reach APS" | Check that this computer is online. |
