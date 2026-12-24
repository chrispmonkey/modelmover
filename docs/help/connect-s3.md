# Connecting S3-compatible storage

Any storage that speaks the S3 API works: AWS S3, Cloudflare R2, Backblaze B2, MinIO and others. You need an **access key ID**, its **secret access key**, the **bucket**, and for anything but AWS the **endpoint** and **region**. A **prefix** keeps the models in one folder of the bucket.

Make a key that reaches **one bucket**, with read and write. As a source the key only needs to list and read.

## AWS S3

1. In the [IAM console](https://console.aws.amazon.com/iam/home#/users), create a user, then an access key for it.
2. Give the user a policy that allows `s3:ListBucket` on the bucket and `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`, `s3:AbortMultipartUpload` on its objects.
3. Leave the endpoint empty and set the region to the bucket's region, such as `eu-west-1`.

## Cloudflare R2

1. Open [R2 API tokens](https://dash.cloudflare.com/?to=/:account/r2/api-tokens) and create a token with **Object Read & Write**, limited to the bucket.
2. Copy the access key ID and secret access key.
3. The endpoint is `https://<ACCOUNT_ID>.r2.cloudflarestorage.com` (your account id is on the same page). The region is `auto`.

## Backblaze B2

1. Open [App Keys](https://secure.backblaze.com/app_keys.htm) and add an application key with **Read and Write**, limited to the bucket.
2. The key ID is the access key ID; the application key is the secret.
3. The endpoint is on the bucket's details page, such as `https://s3.us-west-004.backblazeb2.com`. The region is the part after `s3.`: `us-west-004`.

## How models are laid out

Each model is a folder under the prefix: its files, a thumbnail and a `model.json`. `model.json` is written last, so a folder without one is unfinished. As a source, the app reads folders like these, and loose model files too.

When a model is copied again, the app replaces the files in its folder and removes the ones the new copy no longer has. It doesn't touch anything else in the bucket.

## Using it

In the app, pick **S3-compatible storage** on **From** or **To**, choose the **Storage service** (it fills in what it can), then fill in **Access key ID**, **Secret access key**, **Endpoint (empty for AWS)**, **Region (auto for R2)**, **Bucket** and **Folder prefix (optional)**. Keys already in the environment are used when you leave their fields empty.

On the command line:

```sh
export S3_ACCESS_KEY_ID=… S3_SECRET_ACCESS_KEY=…
modelmover migrate --from s3 --s3-bucket models --s3-region eu-west-1 --to local --to-dir ~/s3-copy --dry-run   # copying from AWS S3
modelmover migrate --from local --from-dir ~/models --to s3 \
  --s3-endpoint https://<ACCOUNT_ID>.r2.cloudflarestorage.com --s3-region auto --s3-bucket models --s3-prefix 3d/ --dry-run   # copying to R2
```

The command line takes one bucket, so to copy bucket to bucket use the app, or go through a local folder.

Leave out `--dry-run` to copy. The command asks before copying unless you add `--yes`.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "This storage doesn't know this access key ID" | Copy it again, and check the endpoint is the one the key was made for. |
| "The secret doesn't match" | Copy the secret again; if it is right, the region may be wrong. |
| "There is no bucket of that name" | Check the spelling, and the endpoint or region. |
| "The bucket is in another region" | Set the region to the bucket's. |
| "These keys may not list this bucket" | Give the key read and write access to the bucket. |
| "Couldn't reach the storage" | Check the endpoint address, and that this computer is online. |
| "The endpoint changed: type the secret access key again" | A saved secret is only sent to the endpoint it was typed for. Type it again to move the account to the new one. |
