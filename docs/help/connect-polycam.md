# Connecting Polycam

The app can copy your [Polycam](https://poly.cam) captures to any other destination. It can't copy models **into** Polycam, because Polycam's API doesn't accept finished models. It only accepts photo sessions for Polycam to reconstruct.

Polycam's API needs an **Enterprise plan with the API add-on**. If you get "API access is not enabled for this workspace", ask Polycam to turn it on.

1. In the Polycam dashboard, open **API Keys** and create a token.
2. Copy the token. It starts with `poly_`, and Polycam shows it only once.
3. Paste it into the app. On the command line, set `POLYCAM_API_TOKEN`.

A token belongs to one workspace, either yours or your organization's. The app reads the captures of that workspace.

## What moves

Every capture that has finished processing and has a mesh moves. Floor plans and Gaussian splats have no mesh, so they are left out.

Polycam converts each capture when it is moved, which usually takes under a minute. The default format is **GLB**. Choose another with `--format`: `obj`, `fbx`, `usdz`, `stl`, `dae` or `ply`. If the destination doesn't take the chosen format, the next one it does take is sent, and the model's card says so.

A capture keeps its name, description and tags. Polycam has no collections. Its link, `poly.cam/capture/…`, goes in the line at the end of the description.

## If it doesn't connect

| The app says | What to do |
| --- | --- |
| "Polycam did not accept this token" | Copy it again, or make a new one. A revoked or expired token stops working. |
| "API access is not enabled for this Polycam workspace" | The workspace needs an Enterprise plan with the API add-on. |
