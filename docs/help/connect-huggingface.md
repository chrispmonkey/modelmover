# Connecting Hugging Face

The app reads and writes models in one Hugging Face repo. You need an **access token** (it starts with `hf_`), the **repo** as `owner/name`, and whether it is a **dataset** repo (the default) or a **model** repo. A **prefix** keeps the models in one folder of the repo, and a **branch** other than `main` can be named.

## Make a token

1. Open [Access Tokens](https://huggingface.co/settings/tokens) in your Hugging Face settings and choose **Create new token**.
2. As a source, a **Read** token is enough. As a destination, choose **Write**, or a **fine-grained** token that may write to the repo (and create repos, if it doesn't exist yet).
3. Copy the token. Hugging Face shows it once.

## Choose the repo

- Type it as `owner/name`, such as `ann/3d-models`, or paste its address (`https://huggingface.co/datasets/ann/3d-models`).
- A **dataset** repo is the usual home for a collection of 3D files. Choose **model** only if the files belong in a model repo.
- If the repo doesn't exist, the app makes it on the first copy, as a **private** repo of that owner. The owner must be you, or an organization the token may write to.
- The branch must already exist. New repos have `main`.

## How models are laid out

Each model is a folder under the prefix: its files, a thumbnail and a `model.json`. Every model is one commit, and `model.json` is in it, so a folder is either complete or not there. As a source, the app reads folders like these, and loose model files too (with a `<file>.json` beside one for its name and tags).

When a model is copied again, the app commits the new files and deletes the ones the new copy no longer has. It doesn't touch anything else in the repo. Collections are kept in `collections.json` at the prefix.

## Limits

- Files are sent with Git LFS. Hugging Face moves them to its Xet storage afterwards. The app doesn't speak Xet's own upload protocol, so each file goes whole, even if part of it is already on the Hub. A file the Hub already has (the same bytes) isn't sent again.
- One file can be at most 500 GB. Hugging Face suggests keeping files under 200 GB.
- Private repos count toward your storage: 100 GB on a free account. Public repos are free, within reason.
- A folder holds at most 10,000 files.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Hugging Face didn't accept this token" | Copy it again from Access Tokens, or make a new one. |
| "No repo of that name that this token can see" | Check the owner and name, and whether it is a dataset or a model repo. A fine-grained token must be allowed to read it. |
| "The repo has no branch of that name" | Use `main`, or make the branch on huggingface.co first. |
| "The repo is gated" | Open the repo on huggingface.co and accept its conditions. |
| "Hugging Face refused" when copying | The token can only read. Make a **Write** token, or let the fine-grained token write to this repo. |
| "Name the repo as owner/name" | Type it as `ann/3d-models`, with one slash. |
