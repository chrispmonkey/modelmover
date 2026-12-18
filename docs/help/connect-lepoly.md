# Connecting Lepoly

Lepoly needs an **API key** from your space. Keys start with `lp_`.

## Get a key

1. In [Lepoly](https://lepoly.com/app), open your space's settings, then **API keys**.
2. Create a key and choose its preset:
   - **read** is enough to copy models *out of* Lepoly;
   - **edit** or **manage** is needed to copy models *into* Lepoly (they can upload). **manage** can also delete, which only the Lepoly library tab uses, and only when you ask.
3. Copy the key: Lepoly shows it **once**. Paste it in the app.

## As a source

The app reads every asset in the libraries the key reaches, or only the libraries you choose, with their collections. It downloads each asset's current version in its original file; when Lepoly has no original, it asks Lepoly for a GLB export.

## As a destination

Choose the library models go into, or create one. Each model becomes a new asset there. Tags, categories and the license go into the description, because Lepoly has no tag field and its search reads descriptions. Collections of the same name are created and filled at the end.

The app checks your plan before anything moves (storage, size per file, models per day) and says what won't fit. See [limits and plans](/help/limits-and-plans).

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Lepoly didn't accept this key" | It may be mistyped, expired or revoked. Make a new one. |
| "This key can only read" | To copy into Lepoly, make a key with the edit or manage preset. |
| "A Lepoly API key starts with lp_" | Copy the whole key, including `lp_`. |
