# Phone remote protocol: `modelmover-remote/1`

Status: version 1, implemented in `src/remote.js` (computer side) with machine-readable schemas in
`src/remote-schema.js` (`node src/remote-schema.js` prints them all as one JSON document). This page
is the contract a phone app implements. Where this page and the schemas disagree, the schemas win
and this page is a bug.

The phone remote lets a phone on the same Wi-Fi watch and control copies running in Model Mover on a
computer. The computer does all the work and keeps every key; the phone sees names, numbers,
progress and models (with their files for a 3D viewer), runs the copy panel's controls, and, when
the person allows it on the computer, adds and changes platform accounts.

## 1. Principles

1. **Keys never leave the computer.** No message from the computer carries a platform key, token or
   secret, or where one is kept. A phone given the `accounts` scope (§4.1) may send a key *to* the
   computer; it never comes back, to that phone or any other.
2. **Off by default, narrow when on.** The remote listens only after the person turns it on, only on
   the computer's local network addresses, and answers only the endpoints listed here.
3. **Pairing needs a person at the computer.** A pairing code exists only while the computer shows
   it, for two minutes, once.
4. **The phone can be cut off at once.** Revoking a phone on the computer closes its connections
   immediately.

## 2. Transport

- HTTPS: HTTP/1.1 over **TLS 1.3 only**, on the computer's private IPv4 addresses (10.0.0.0/8,
  172.16.0.0/12, 192.168.0.0/16). Never `0.0.0.0`, never a public address. The default port is
  47470; if it is taken, the next free one up to 47479 is used and kept for next time.
- Connections from addresses that aren't on the local network (private, link-local or loopback) are
  closed before TLS starts.
- The certificate is self-signed (ECDSA P-256, made on first use with Node's own crypto: see
  `src/x509.js`). The phone does **not** validate it against certificate authorities or check the
  host name. It **pins** it: the SHA-256 of the certificate's DER encoding, base64url (no padding),
  which the pairing QR code carries as `fp`.
  - The phone must compare the presented certificate's SHA-256 with the pin **after the handshake
    and before sending any byte** of a request. A mismatch means: stop, say "This isn't the computer
    you paired with", and offer to pair again. Never fall back to an unpinned connection.
  - iOS: in `urlSession(_:didReceive:completionHandler:)`, take the leaf certificate from the
    `SecTrust`, hash `SecCertificateCopyData`, compare, then `.useCredential` or `.cancelAuthenticationChallenge`.
    Android: a custom `X509TrustManager` (or OkHttp `CertificatePinner` is not enough: it pins the
    public key and still needs a trusted chain) that hashes `getEncoded()` of `chain[0]`.
  - The certificate is valid for 10 years from a day before it was made; dates aren't what is
    trusted, the pin is. A new certificate (the key file was deleted) means every phone pairs again.
- Host header and SNI play no part. Requests that carry an `Origin` header or any `Sec-Fetch-*`
  header are refused with `403 FORBIDDEN`: those come from browsers, and the phone app never sends
  them. (This stops a web page on the same network from using the remote through the browser.)
- Limits: request bodies 16 KiB (`413 TOO_LARGE`), headers 8 KiB, the request within 30 s, the
  headers within 10 s, the TLS handshake within 10 s, 64 connections and 16 from one address (more are
  closed before TLS), 3 event streams per phone (a fourth closes the oldest), 32 in all. A stream with
  over 8 MiB waiting to be read is closed; reconnect (§5).
- Every JSON answer has `content-type: application/json; charset=utf-8` and `cache-control: no-store`.
  The model file and thumbnail endpoints (§4) answer bytes instead, with the headers they list.

## 3. Pairing

### 3.1 The offer (on the computer)

The person turns on **Phone remote** (the app's Accounts panel, `modelmover --remote`, or
`modelmover remote on`) and chooses **Pair a phone** (or runs `modelmover remote pair`). The computer
makes an offer:

| Part | Value |
|---|---|
| offer id `o` | 16 random bytes, base64url (22 characters). Not secret. |
| code `c` | 32 random bytes, base64url (43 characters). Secret; the computer keeps only its SHA-256. |
| expiry `e` | 2 minutes from now, Unix seconds. |
| single use | The first correct use consumes it; a new offer cancels any open one. Three wrong codes for the offer cancel it. |

and shows it as a QR code of this URI:

```
modelmover://pair?v=1&h=192.168.1.20&h=10.0.0.5&p=47470&fp=<pin>&c=<code>&o=<offer>&e=<expiry>&n=<computer name>
```

| Key | Meaning |
|---|---|
| `v` | `1`, this protocol's version. A phone that doesn't know the value says "Update the app". |
| `h` | Each of the computer's LAN addresses (IPv4), repeated, in the order to try. Up to 8. |
| `p` | The port. |
| `fp` | The certificate pin (see §2). |
| `c`, `o`, `e` | The code, the offer id, the expiry. |
| `n` | Optional: the computer's name, to show while pairing ("Pair with Studio Mac?"). |

Schema: `pairingUri` (the parsed query; each key once, `h` repeated). The URI is parsed with a URL
parser and form-decoding (`+` is a space). Anything else in it is ignored.

### 3.2 The phone proves the code

The phone connects to `h[0]` (then the next `h` if that fails) on port `p`, checks the pin (§2), and
sends the code **inside that TLS connection**:

```
POST /v1/pair
content-type: application/json

{
  "protocol": "modelmover-remote/1",
  "offer": "<o>",
  "code": "<c>",
  "device": { "name": "Chris’s iPhone", "platform": "ios", "app": "Model Mover 1.0 (42)" },
  "publicKey": "<the phone's X25519 public key, 32 bytes, base64url>"
}
```

Why the code is sent rather than used in a challenge–response (an HMAC over a nonce): the TLS
connection is already authenticated to the computer by the pin, which came from the same QR code,
on the screen, so only the computer can read what the phone sends, and nothing on the network can
replay or change it. A challenge–response would add a round trip and no protection under that
channel. The code is still bound into the envelope keys (§6), so a party that never saw the QR code
can't derive them even if it somehow took part in the exchange.

On success, `201`:

```json
{
  "protocol": "modelmover-remote/1",
  "device": { "id": "<22 characters>", "name": "Chris’s iPhone" },
  "token": "mmr1.<device id>.<43 characters>",
  "computer": { "id": "<22 characters>", "name": "Studio Mac" },
  "envelope": { "alg": "X25519-HKDF-SHA256-A256GCM", "publicKey": "<the computer's X25519 public key>" }
}
```

- `token` is the phone's credential from now on: 32 random bytes after the device id. It is shown
  once; the phone keeps it in the Keychain / Android Keystore-backed storage, never in plain files or
  backups. The computer keeps only its SHA-256.
- `computer.id` is stable for that computer (until its remote folder is deleted): use it to recognise
  the same computer after its address changes.
- Keep `envelope.publicKey` and the code (or the derived keys, §6) if the app will use a relay.

Failures (schema `errorResponse`):

| Status, code | When | The phone says |
|---|---|---|
| `403 PAIRING_FAILED` | No offer with that id and code (wrong code, unknown offer). Counted towards the limits. | "That code didn't work. Make a new one on the computer." |
| `410 PAIRING_EXPIRED` | The code is right but the offer expired or was cancelled (a newer offer, three wrong codes, or Phone remote turned off, from anywhere). | "The code expired. Make a new one." |
| `410 PAIRING_USED` | The code is right but was used already. | "This code was already used." |
| `429 RATE_LIMITED` | Too many tries (below); `retryAfter` and `Retry-After` say how many seconds. | "Too many tries. Wait a minute." |
| `400 UNSUPPORTED_PROTOCOL` | `protocol` isn't one the computer speaks. | "Update Model Mover or this app." |
| `400 BAD_REQUEST` | The body doesn't match `pairRequest`, or the public key can't be used. | — |
| `409 BUSY` | 20 phones are paired already. | "Remove a phone on the computer first." |

Rate limits (sliding one-minute windows; the per-address ones are applied before the code is looked at,
the one across all addresses to wrong codes only, so others' guesses never refuse the right code):
10 pairing requests per phone address, 5 wrong codes per address, 20 wrong codes from all addresses
together. With a 256-bit code, a 2-minute life and 3 wrong tries per offer, guessing is not a
practical attack; the limits keep a noisy device from wearing the computer down and leave a trail in
the audit log.

### 3.3 Paired devices

The computer lists each paired phone (name, platform, app, when paired, when last seen, connected
now) and can **revoke** it: the device is removed and every connection it has is closed at once
(an open event stream first gets `event: revoked`). The phone can also unpair itself
(`POST /v1/unpair`). A revoked phone's token answers `401 UNAUTHORIZED`; it pairs again with a new code.

## 4. The remote API

Every endpoint below except `hello` and `pair` needs the token:

```
authorization: Bearer mmr1.<device id>.<secret>
```

A missing, malformed, unknown or revoked token is `401 UNAUTHORIZED`. 20 wrong tokens from one
address in a minute make that address wait (`429 RATE_LIMITED`), whatever token it sends next.

Paths are exact. Query strings are only those listed. **Every other path is `404 NOT_FOUND`**,
including all of the app's own `/api/...` routes, before the token is even looked at. A known path
with another method is `405 METHOD_NOT_ALLOWED` with an `Allow` header. Request bodies are JSON
(`415 UNSUPPORTED_MEDIA_TYPE` otherwise) and strict: an unknown field is `400 BAD_REQUEST`.

| Method, path | Token | Request | Response |
|---|---|---|---|
| `GET /v1/hello` | no | — | `200 helloResponse` |
| `POST /v1/pair` | no | `pairRequest` | `201 pairResponse` |
| `GET /v1/status` | yes | — | `200 statusResponse` |
| `GET /v1/catalog?page=&perPage=&refresh=1` | yes | — | `200 catalogResponse` |
| `GET /v1/copy` | yes | — | `200 copyResponse` |
| `POST /v1/copy/start` | yes | `copyStartRequest` | `200 copyResponse` |
| `POST /v1/copy/pause` | yes | `emptyRequest` (or no body) | `200 controlResponse` |
| `POST /v1/copy/resume` | yes | `emptyRequest` (or no body) | `200 controlResponse` |
| `POST /v1/copy/stop` | yes | `emptyRequest` (or no body) | `200 controlResponse` |
| `GET /v1/runs` | yes | — | `200 runsResponse` |
| `POST /v1/copy/verify` | yes | `emptyRequest` (or no body) | `200 verifyResponse` |
| `GET /v1/model?id=` | yes | — | `200 modelDetailResponse` |
| `GET /v1/model/file?id=&file=` | yes | — | `200` / `206` / `304` model bytes |
| `GET /v1/model/thumbnail?id=&size=` | yes | — | `200` / `304` image bytes |
| `GET /v1/model/scene?id=&file=` | yes | — | `200 sceneResponse` |
| `GET /v1/env?preset=` | yes | — | `200` / `304` HDR image bytes |
| `GET /v1/events` | yes | — | `200 text/event-stream` (§5) |
| `POST /v1/unpair` | yes | `emptyRequest` (or no body) | `200 unpairResponse` |
| `POST /v1/copy/retry` | yes | `copyRetryRequest` | `200 controlResponse` |
| `POST /v1/copy/reset` | yes | `emptyRequest` (or no body) | `200 copyResponse` |
| `POST /v1/copy/practice` | yes | `copyPracticeRequest` | `200 practiceResponse` |
| `GET /v1/destination/check` | yes | — | `200 checkResponse` |
| `POST /v1/destination/check` | yes | `checkStartRequest` | `200 checkResponse` |
| `POST /v1/destination/check/cancel` | yes | `emptyRequest` (or no body) | `200 checkResponse` |
| `POST /v1/destination/match` | yes | `matchRequest` | `200 matchResponse` |
| `GET /v1/plan?libraryId=&refresh=1` | yes | — | `200 planResponse` |
| `GET /v1/help` | yes | — | `200 helpIndexResponse` |
| `GET /v1/help/article?slug=` | yes | — | `200 helpArticleResponse` |
| `GET /v1/window` | yes | — | `200 windowResponse` |
| `POST /v1/window/plan` | yes | `windowPlanRequest` | `200 windowPlanResponse` |
| `POST /v1/window/restore` | yes | `emptyRequest` (or no body) | `200 windowRestoreResponse` |
| `POST /v1/accounts/request` | yes | `emptyRequest` (or no body) | `200 scopeRequestResponse` |
| `GET /v1/accounts` | `accounts` scope | — | `200 accountsResponse` |
| `POST /v1/accounts/add` | `accounts` scope | `accountAddRequest` | `200 accountResultResponse` |
| `POST /v1/accounts/update` | `accounts` scope | `accountUpdateRequest` | `200 accountResultResponse` |
| `POST /v1/accounts/test` | `accounts` scope | `accountRequest` | `200 accountResultResponse` |
| `POST /v1/accounts/forget` | `accounts` scope | `accountRequest` | `200 accountResultResponse` |
| `POST /v1/accounts/use` | `accounts` scope | `accountUseRequest` | `200 accountResultResponse` |
| `POST /v1/accounts/route` | `accounts` scope | `accountRouteRequest` | `200 accountResultResponse` |
| `POST /v1/accounts/swap` | `accounts` scope | `emptyRequest` (or no body) | `200 accountResultResponse` |
| `POST /v1/accounts/disconnect` | `accounts` scope | `disconnectRequest` | `200 accountResultResponse` |

### 4.1 Scopes

Every paired phone can do everything above but the `/v1/accounts` endpoints (except
`/v1/accounts/request`). Those need the **`accounts` scope**, which only the person at the computer
gives, phone by phone: **Accounts → Phone remote → Can change accounts** (the app's route
`POST /api/remote/scope { device, scope: "accounts", on }`, on 127.0.0.1 behind the session secret;
not reachable from a phone, the CLI or MCP). It is off at pairing. Turning it off (or removing the
phone) takes effect on the next request. Without it, an `accounts` endpoint answers
`403 SCOPE_REQUIRED`, before its body is read.

- `GET /v1/status` → `device.scopes` lists what the phone has (`[]` or `["accounts"]`).
- `POST /v1/accounts/request` asks for it: the computer shows **Asks to** next to the phone until the
  person answers. Answer: `{ "scopes": [], "requested": ["accounts"] }` (or `{ "scopes": ["accounts"],
  "requested": [] }` when it has it already). Poll `GET /v1/status` to see it granted.
- `POST` endpoints with the scope are limited to **10 a minute per phone** (`429 RATE_LIMITED`,
  `retryAfter`). Reading the list isn't limited.

### `GET /v1/hello`

`{ "protocol": "modelmover-remote/1", "protocols": ["modelmover-remote/1"], "app": "Model Mover" }`.
Nothing about the computer, its accounts or its copies. Use it to check the address and the pin.

### `GET /v1/status`

```json
{
  "protocol": "modelmover-remote/1",
  "computer": { "id": "…", "name": "Studio Mac" },
  "device": { "id": "…", "name": "Chris’s iPhone" },
  "pair": {
    "kind": "transfer",
    "source": { "provider": "local", "name": "Local folder" },
    "destination": { "provider": "s3", "name": "S3-compatible storage" },
    "libraryId": null,
    "libraries": [],
    "formats": ["original"],
    "accounts": { "source": "acct-…", "destination": "acct-…" },
    "summary": "A copy, not a move: nothing on Local folder is deleted, changed or unpublished."
  },
  "busy": false,
  "run": null
}
```

- `pair` is `null` until both sides are connected on the computer (connecting happens there: it
  needs keys). `kind` is `migrator` for Sketchfab → lepoly (with its extra options) and `transfer`
  for any other pair. `source` and `destination` are platforms by id and display name only.
- `libraries` (a lepoly destination) are the libraries the computer has listed, `libraryId` the one
  chosen there; `formats` the formats the source can give.
- `accounts` names which account each side uses (ids, as in `GET /v1/accounts`, readable without the
  `accounts` scope so a phone can tell when the route changed), and `summary` is the Route step's one
  line about what the route does. Both are optional: older computers leave them out.
- `run` is the current or last run (`run` schema, below), or `null`.

### `GET /v1/catalog`

The source's models, in pages: `page` from 1 (default 1), `perPage` 1–200 (default 50); `refresh=1`
lists the source again. `409 NOT_CONNECTED` when no pair is connected.

```json
{ "models": [ { "id": "…", "name": "Chair", "sizeBytes": 120, "format": "glb", "thumbnail": null, "available": true, "copied": false, "switchable": false, "hasThumbnail": true } ],
  "page": 1, "perPage": 50, "total": 2, "pages": 1 }
```

`thumbnail` is an `https://` image the phone may load, or `null` (thumbnails from the computer's
disk are not linked here). `hasThumbnail: true`: there is one at `GET /v1/model/thumbnail?id=`, local
ones included. `available: false`: the source has no file to give. `switchable: true` (Sketchfab
sources): downloads are off, but the Beta option can switch them on for this copy, so the model may be
picked while the option is on. `copied`: the computer's records say it is already at this destination.
`switchable` and `hasThumbnail` are newer: older computers leave them out, so read a missing one as
`false`.

### `POST /v1/copy/start`

```json
{ "ids": ["…", "…"], "options": { "format": "glb", "libraryId": "…", "quality": "full", "includeTags": true, "mapCollections": true, "publish": false, "private": false } }
```

All options are optional and checked by the computer exactly as for its own page. `libraryId`
defaults to the library chosen on the computer (Sketchfab → lepoly needs one: `400 NO_LIBRARY`).
`quality` applies to Sketchfab → lepoly only; `publish` and `private` to destinations that have them.
`temporarilyDownloadable` (default `false`) is the Beta option for Sketchfab sources, passed exactly
as the app's page passes it. The phone sends `true` only after showing the app's confirmation
(`POST /v1/window/plan`, below) and the person choosing its action button; the computer ignores it
for other sources and still switches only models it can (public, published, not for sale, owned). Answers `copyResponse` (`run` and its
`items`). Errors: `409 NOT_CONNECTED`, `409 BUSY` (a copy runs already), `400 NOTHING_SELECTED`
(none of the ids is a model of the source), `400 NO_LIBRARY`.

### `POST /v1/copy/pause`, `/resume`, `/stop`

Pause lets the models in flight finish, then waits; resume carries on; stop ends the run (what
arrived stays; starting again later skips it). Each answers `{ "run": … }`.

### `GET /v1/copy`, `GET /v1/runs`

`/v1/copy`: the current run and its items (`copyResponse`). `/v1/runs`: the last 20 runs, newest
first, each as the `run` schema (kept on the computer in the remote's `runs.json`).

### `POST /v1/copy/verify`

The app's **Verify** (the run panel on the computer): checks that every model of the current or last
run that landed is still at the destination. It only reads; it may take a while for a large run (it
asks the destination about each one, four at a time).

```json
{ "total": 12, "landed": 11, "present": 10, "waiting": 0,
  "missing": [ { "id": "…", "name": "Chair" } ],
  "unchecked": [],
  "failed": [ { "id": "…", "name": "Lamp", "code": "FILE_TOO_LARGE", "message": "File too large for your plan" } ],
  "checkedAt": "2026-12-21T10:00:00.000Z" }
```

`missing`: landed but no longer there. `unchecked`: the destination couldn't be asked (`message`
says why). `failed`: the run's failed items. Lists hold 500 at most. `409 NOT_CONNECTED` without a
pair; a run must exist on the computer (else `ERROR` with the app's message).

Per-item outcomes of the current or last run are `GET /v1/copy`'s `items` (stage, error, and `url`
once copied). Older runs keep their totals only (`GET /v1/runs`).

### `GET /v1/model?id=<catalog id>`

One model's page: everything the computer's Move tab shows of it (its card, its copy's status, the
files its 3D viewer can open) plus the source's own metadata. `id` is a catalog item's `id`
(`GET /v1/catalog` → `models[].id`), sent URL-encoded; it is looked up among the source's models,
never used as a path. `404 NOT_FOUND` when no model has it (list the catalog again), `400
BAD_REQUEST` when it is missing, empty, over 256 characters or has control characters, `409
NOT_CONNECTED` without a pair. The source's list is the one `GET /v1/catalog` last read
(`refresh=1` there reads it again).

```json
{ "model": {
  "id": "table", "kind": "transfer", "name": "Table",
  "source": { "provider": "local", "name": "Local folder" },
  "destination": { "provider": "lepoly", "name": "lepoly" },
  "description": "…", "author": "Ana (https://example.com/ana)", "url": null,
  "createdAt": "2025-05-05T00:00:00Z", "publishedAt": null, "visibility": "public",
  "faceCount": 12000, "vertexCount": 6400,
  "license": { "label": "CC Attribution", "url": "https://creativecommons.org/licenses/by/4.0/" },
  "tags": ["wood"], "categories": [], "collections": ["Kitchen"],
  "available": true, "sizeBytes": 80, "format": "glb",
  "files": [ { "format": "glb", "sizeBytes": 80, "name": "table.glb" } ],
  "thumbnails": [ { "size": "small", "url": "/v1/model/thumbnail?id=table" } ],
  "switchable": false, "noSwitch": null,
  "copy": { "status": "copied", "url": "https://lepoly.com/…", "copiedAt": "2026-12-21T09:58:00.000Z", "quality": null, "markedByHand": false, "error": null },
  "viewable": [
    { "id": "original", "label": "Original", "detail": "In the source folder", "format": "glb", "sizeBytes": 80, "onComputer": true, "version": null, "url": "/v1/model/file?id=table&file=original", "scene": null },
    { "id": "copy", "label": "On lepoly v3", "detail": "The copy, its current version", "format": "glb", "sizeBytes": null, "onComputer": false, "version": 3, "url": "/v1/model/file?id=table&file=copy", "scene": null }
  ] } }
```

- `kind`: `migrator` (Sketchfab → lepoly) or `transfer`, as in `status.pair.kind`.
- `author` is the credit the model's own metadata carries, never an account of the computer. `url`
  is the model on its platform (`https://` only; a local folder has none).
- `files`: what the source holds or can hand over: a Sketchfab model's archives (`glb`, `gltf`,
  `source`, `usdz`, with sizes), or a folder model's files (`name` is a name inside the model's
  folder, never a path on the computer).
- `thumbnails`: paths on this remote (relative: prefix `https://<host>:<port>`). The catalog's
  `thumbnail` stays an `https://` platform link; these work for local thumbnails too.
- `switchable` / `noSwitch`: Sketchfab sources only: not downloadable now but the Beta option could
  make it downloadable for its own copy, or why it can't (the app's words).
- `copy`: the model at the connected destination. `status`: `not-copied`, `queued`, `downloading`,
  `uploading`, `processing`, `copied` (also "already there") or `failed` (with `error`). `url`: the
  copy's page there (its lepoly page, for lepoly; `https://` only), to open in a browser. `quality`:
  `optimized` or `full` for Sketchfab → lepoly. `markedByHand`: someone marked it as already copied.
- `viewable`: the files the computer's 3D viewer can show, in its order. `id`:

  | id | label | When |
  |---|---|---|
  | `original` | `Sketchfab original` | Sketchfab → lepoly. `onComputer: false` until the GLB is on the computer (it was copied, or opened once in 3D on the computer): asking for it then answers `409 NOT_ON_COMPUTER`. |
  | `held-back` | `Full quality` | Sketchfab → lepoly, optimized copies: the full file kept on the computer. |
  | `optimized` | `Optimized` | Sketchfab → lepoly: the optimized file that was sent. |
  | `lepoly` | `On lepoly v<n>` | Sketchfab → lepoly, once copied: lepoly's current version. |
  | `original` | `Original` / `On lepoly v<n>` | Other pairs: a GLB/glTF in a local (or Fab) source folder; a lepoly source's current version. |
  | `copy` | `The copy` / `On lepoly v<n>` | Other pairs, once copied: the copy in a local destination folder; lepoly's current version of it. |

  `version` is the lepoly version number when lepoly says it (the label is `On lepoly` without one).
  `sizeBytes` is `null` when only lepoly knows it. `url` is the file's path on this remote.
  `scene` is the path of the file's own look (`GET /v1/model/scene`), for exactly the files the
  computer's viewer draws with one: the `Sketchfab original` of Sketchfab → lepoly. It is `null` for
  every other file (lepoly's copies are drawn with the normal look). Added in this version: a computer
  that predates it leaves `scene` out; treat that as `null`.

### `GET /v1/model/file?id=<catalog id>&file=<viewable id>`

The file, for the phone's 3D viewer: GLB (`model/gltf-binary`) or glTF (`model/gltf+json`) only,
picked exactly as the computer's viewer picks it, streamed (never read whole). Headers:

| Header | Value |
|---|---|
| `Content-Type` | `model/gltf-binary` or `model/gltf+json`, from the file's extension (never sniffed) |
| `Content-Length` | the bytes in this answer (absent for a lepoly file stored compressed, below) |
| `Accept-Ranges` | `bytes` (or `none` when ranges can't be served) |
| `X-Expected-Bytes` | when there is no `Content-Length` but the size is known ahead (a lepoly file stored compressed: the size lepoly listed; a zipped original: the zip entry's size when the zip states it), for progress only |
| `Content-Range` | with 206: `bytes <first>-<last>/<size>`; with 416: `bytes */<size>` |
| `ETag` | files on the computer: `"<size base36>-<mtime base36>"`; lepoly: `"lepoly-<version id>-<glb\|original>"` |
| `Last-Modified` | files on the computer |
| `Cache-Control` | `private, no-cache` (keep it, but ask again with `If-None-Match`) |
| `X-Content-Type-Options` | `nosniff`; and `Content-Security-Policy: default-src 'none'; sandbox` |

- **Ranges.** One range (`Range: bytes=0-1048575`, `bytes=1048576-`, `bytes=-1024`) answers `206`.
  Several ranges, or a malformed header, are ignored (`200`, the whole file), as HTTP allows. A range
  starting at or past the end answers `416 RANGE_NOT_SATISFIABLE` (`Content-Range: bytes */<size>`,
  `error.sizeBytes`). `If-Range` with another validator than the current `ETag` sends the whole file.
- **Conditional.** `If-None-Match: <ETag>` answers `304` with no body when unchanged.
- **Cap: 200 MB.** A file over it answers `413 TOO_LARGE` with `error.sizeBytes` (the file's size)
  and `error.maxBytes` (209715200), ranges or not: the phone says "This model is 340 MB; open it on
  the computer." `viewable[].sizeBytes` lets it say so before asking. A lepoly file whose size is
  only known as it arrives is cut off at the cap.
- **lepoly files** come through the computer (the phone never gets a storage link or a key). A
  `Range` is passed on to lepoly's storage and its `206` passed back. A file lepoly stored compressed
  arrives decoded: it is sent whole (`200`), without `Content-Length`, with `Accept-Ranges: none`,
  and with `X-Expected-Bytes` when lepoly listed its size.
  When lepoly has no GLB of the version yet and its original isn't a plain GLB/glTF:
  `409 EXPORT_NOT_READY`.
- **No platform downloads from the phone.** The computer's viewer downloads a Sketchfab original
  the first time it is opened (spending one of Sketchfab's download links) and keeps it. The phone
  can't start that: it would spend the owner's Sketchfab downloads from a phone, and the download
  can't honour ranges, a size check before sending, or an `ETag`. Until the GLB is on the computer,
  `original` answers `409 NOT_ON_COMPUTER` ("open it once in 3D on the computer, or copy it").
- Errors: `400 BAD_REQUEST` (no or bad `id` / `file`: ids are `[a-z-]`, 32 at most), `404
  NOT_FOUND` (no such model, or the model has no such viewable file), `404 FILE_MISSING` (the file
  was moved away), `409 NOT_ON_COMPUTER`, `409 EXPORT_NOT_READY`, `413 TOO_LARGE`, `415
  NOT_VIEWABLE`, `416 RANGE_NOT_SATISFIABLE`, `502 BAD_GATEWAY` (lepoly or its storage failed).
  Error answers are JSON (`errorResponse`).

### `GET /v1/model/scene?id=<catalog id>&file=<viewable id>`

The look the computer's viewer draws a file with: the model's Sketchfab viewer settings ("Sketchfab
settings": camera, light, effects, colour, background, a few material changes), already turned into
the viewer's scene format, `modelmover/scene@1` (`docs/viewer-scene.md`), on the computer, by the
same `fromSketchfabOptions()` its own viewer uses. Ask for it with a `viewable[].scene` path; the
file itself still comes from `GET /v1/model/file`. Read-only: every paired phone may ask.

```json
{ "scene": { "format": "modelmover/scene@1", "source": { "kind": "sketchfab" },
             "camera": { "fov": 45, "position": [0, 1.2, 3], "target": [0, 0.4, 0] },
             "environment": { "preset": "hdri-studio", "rotation": 90, "intensity": 1.2 },
             "lights": [ … ], "effects": { … }, "colour": { … }, "materials": [ … ] },
  "reason": null, "none": false }
```

Always `200` once the model and file are good, as on the computer: when there is no look,
`scene` is `null` and `reason` says why, in the computer viewer's words. Draw the normal look then,
with the reason as a small note unless `none` is `true`.

| `scene` | `reason` | `none` |
|---|---|---|
| the look | `null` | `false` |
| `null` | `Sketchfab has no settings for this model.` | `true`: show no note |
| `null` | `Sketchfab is not connected.` | `false` |
| `null` | `Sketchfab didn’t send this model’s settings.` (it failed, or took over 8 s) | `false` |
| `null` | `Sketchfab’s settings for this model couldn’t be read.` (they didn't convert) | `false` |
| `null` | `This model’s Sketchfab settings are too large to send to the phone.` | `false` |

- **One read of Sketchfab for both.** The computer asks Sketchfab once per model per 10 minutes and
  keeps the answer (settings, "none" or a failure alike) for its own viewer and the phone: a phone
  asking again within that time costs Sketchfab nothing. "Not connected" isn't kept.
- **What reaches the phone.** Only the scene: never Sketchfab's own answer, a key or a link. Before it
  is sent the computer leaves out `source.uid` (Sketchfab's model id; `source` stays as
  `{ "kind": "sketchfab" }`) and `extras.sketchfab.environmentUid` (Sketchfab's HDRI id), then every
  string, anywhere in the scene, that is a link (`scheme://…` or `//host…`) or holds a key the
  computer has; a material left without its name goes too. What stays: `format`, `source.kind`,
  `camera`, `background`, `ground`, `environment`, `lights`, `effects`, `colour`, `shading`,
  `wireframe`, `model.orientation`, `materials` (by name: factors, colours, alpha, `textured`) and
  the rest of `extras.sketchfab` (notes the viewer never reads: lights skipped, the AO radius, the
  environment's light strength). Everything the scene names is either a number, a colour, a material
  name or a preset: nothing in it needs a download from Sketchfab (its textures stay the file's own).
- **Cap: 256 KiB** of JSON. A bigger scene is `scene: null` with a reason, not an error.
- Errors: `400 BAD_REQUEST` (no or bad `id` / `file`), `404 NOT_FOUND` (no such model, or this file
  has no scene: its `scene` is `null`), `409 NOT_CONNECTED` without a pair.

### `GET /v1/env?preset=hdri-studio|hdri-overcast|hdri-interior`

A scene's `environment.preset` names one of the viewer's lighting environments. The procedural ones
(`room`, `studio`, `contrast`, `outdoor`, `overcast`, `sunset`) the phone makes itself, as the
computer's viewer does; the three photographed ones (`hdri-…`) are files that ship with the app, and
this sends them, so the phone lights a model as the computer does. A Sketchfab scene with an
environment always names `hdri-studio` (Sketchfab's own HDRI can't be matched; this one stands in).

| preset | file | size |
|---|---|---|
| `hdri-studio` | `studio_small_09_1k.hdr` | 1.6 MB |
| `hdri-overcast` | `kloofendal_overcast_puresky_1k.hdr` | 1.2 MB |
| `hdri-interior` | `lebombo_1k.hdr` | 1.5 MB |

Radiance HDR (`image/vnd.radiance`), 1k, CC0 (Poly Haven). Only these three names: there is no path
or file name in the request. Headers as for a model file on the computer (`Content-Length`, `ETag`,
`Last-Modified`, `Cache-Control: private, no-cache`, `X-Content-Type-Options: nosniff`); no ranges.
`If-None-Match` answers `304`: the files change only with an update of the app, so keep them. **Cap:
4 MB** (`413 TOO_LARGE`). `400 BAD_REQUEST` for any other preset.

### `GET /v1/model/thumbnail?id=<catalog id>&size=small|large`

The image the computer shows for the model. `size` defaults to `small` (Sketchfab's ~480 px);
`large` is Sketchfab's ~1920 px (other sources have one size: `large` gives the same). A thumbnail
in a local source folder is streamed from the computer (PNG, JPEG, WebP or GIF by extension); a
platform's (`https://` only) is fetched by the computer and passed on when the platform says it is
`image/png`, `image/jpeg`, `image/webp` or `image/gif` (else `502 BAD_GATEWAY`; never sniffed).
Headers: `Content-Type`, `Content-Length` (when known), `X-Content-Type-Options: nosniff`, `ETag`
and `Last-Modified` for local ones, `Cache-Control: private, max-age=3600` for platform ones. **Cap:
10 MB** (`413 TOO_LARGE` with `sizeBytes` / `maxBytes`). No ranges. `404 NOT_FOUND` when the model
has no thumbnail.

### `POST /v1/copy/retry`, `/v1/copy/reset`

Retry: `{ "ids": [...] }` retries those items, `{}` every failed one (the app's **Retry** and
**Retry failed only**); answers `{ "run": … }`. Reset: the app's **Choose other models**: the run is
cleared so a new selection can start (what arrived stays, and the records keep it); `409 BUSY` while
a copy runs; answers `copyResponse` (empty `items`).

### `POST /v1/copy/practice`

The app's practice run: what a copy of `ids` with `options` (the `copyStartRequest` options) would
do, changing nothing.

```json
{ "kind": "transfer",
  "totals": { "models": 2, "transfer": 1, "skip": 1, "fail": 0, "bytes": 80, "temporary": null },
  "models": [ { "id": "table", "name": "Table", "sizeBytes": 80, "action": "skip", "reason": "Already in Local folder from an earlier run.", "temporary": false,
                "copied": { "how": "record", "destName": "Table", "url": null }, "warnings": [] } ],
  "dropped": ["tags"],
  "limits": { "source": { "provider": "local", "name": "Local folder", "maxFileBytes": null, "planName": null, "plan": null }, "destination": { … } } }
```

`action`: `transfer`, `skip` (with why: already there, marked, probably there) or `fail` (with why:
too large, no file, private…). `temporary`: would be made downloadable for a moment (Beta option;
`totals.temporary` is `null` when the source can't). `dropped`: fields the destination has no place for.

### `GET /v1/destination/check`, `POST /v1/destination/check`, `/cancel`

What is already at the destination (the app does this when its catalog opens). `POST` starts a
check (`{ "libraryId": "…", "refresh": true }`, both optional; Sketchfab → lepoly needs a library:
`400 NO_LIBRARY`) or returns the one running or fresh (10 minutes). Each answers `checkResponse`:

```json
{ "status": "done", "destination": { "provider": "lepoly", "name": "lepoly" }, "libraryId": "L1",
  "text": null, "looked": 240, "capped": false, "at": "…", "error": null,
  "counts": { "exact": 3, "probable": 1 },
  "matches": [ { "id": "<source model>", "kind": "probable", "strength": "strong", "destId": "A9", "destName": "Chair", "url": "https://…", "reason": "Same name, same size." } ] }
```

`status`: `idle`, `checking` (poll every second or two; `text` says how far), `done`, `failed`
(`error`), `cancelled`, `unavailable` (the destination can't be listed). `kind`: `exact` (the copy
names this model as its origin: "Already in") or `probable` (same name and size: "Probably in").

### `POST /v1/destination/match`

The answer to a match: `{ "id": "<source model>", "verdict": "copied", "destId": "A9", "destName":
"Chair", "destUrl": "https://…" }` is **Same model** (it is recorded as already copied there);
`"not-same"` with `destId` is **Not the same** (remembered; another candidate may take its place);
`"undo"` takes back either. Answers `{ "id", "match": <the match now, or null>, "copied": true|false }`.
`404 NOT_FOUND` when the source has no such model.

### `GET /v1/plan`

The limits the app shows: each side's file size limit and plan, and lepoly's plan when lepoly is
connected (read as the app reads it; `refresh=1` asks lepoly again, `libraryId` picks the library to
ask about). Read only: no upgrade action.

```json
{ "source": { "provider": "sketchfab", "name": "Sketchfab", "maxFileBytes": null, "planName": "Basic", "plan": null },
  "destination": { "provider": "lepoly", "name": "lepoly", "maxFileBytes": 104857600, "planName": "Starter",
                   "plan": { "name": "Starter", "tier": "starter", "storageBytes": 5368709120, "maxUploadBytes": 104857600, "modelsPerDay": 50, "overPlan": false, "unlimited": false } },
  "lepoly": { … the same plan shape, or null } }
```

### `GET /v1/help`, `GET /v1/help/article?slug=`

The app's help: `{ "articles": [ { "slug", "title", "group", "summary" } ] }`, and one article as
`{ "slug", "title", "group", "markdown" }` (links inside are app paths such as `/help/keys`: map them
to `slug=keys`). `slug` is `[a-z0-9-]`, 64 at most (`400`); unknown: `404 NOT_FOUND`.

### `GET /v1/window`, `POST /v1/window/plan`, `POST /v1/window/restore`

The Beta option "make them downloadable just for this copy, then switch back".

`GET /v1/window` (`windowResponse`): what an earlier copy may have left downloadable, and the option's
words exactly as the app shows them:

```json
{ "pending": [ { "id": "<uid>", "name": "Boat", "editUrl": "https://sketchfab.com/models/<uid>/edit" } ],
  "restoring": false,
  "lastRecovery": null,
  "disclosure": [ "What this changes on your Sketchfab account, for each selected model with downloads off:", "- Download: No → Free, then back to No. …", "…" ],
  "texts": {
    "heading": "Models with no download",
    "title": "Make them downloadable just for this copy, then switch back",
    "badge": "Beta",
    "detail": [ { "text": "3 models on Sketchfab have downloads turned off. With this on, …" }, { "text": "While it is switched, anyone who can see the model on Sketchfab can download it", "bold": true }, { "text": " under its license. …" } ],
    "switchable": 3,
    "noSwitch": "Another model has downloads turned off and can’t be switched: 1 private. The app never changes a model’s visibility and never touches Store models, so these are left out. To copy them, turn on Download for each on Sketchfab (Edit Properties → Download), or make it public, then re-check.",
    "disclosureSummary": "What this changes on your Sketchfab account",
    "confirm": { "body": [ [ { "text": "Each of these Sketchfab models is made downloadable …" } ], [ { "text": "While a model is switched, …", "bold": true }, { "text": ", under its license. …" } ] ],
                 "note": "Beta. Every change is recorded in sketchfab-changes.csv in the export folder. " } } }
```

How the phone shows it, as the app does:

- **When to show the option:** the source is Sketchfab (`status.pair.source.provider`) and
  `texts.switchable > 0`. Show `heading`, then a switch labelled `title` with the `badge`, `detail`
  under it (runs; `bold` ones bold), then a collapsible `disclosureSummary` holding `disclosure`
  (its first line is the intro; each `- Topic: rest` line shows **Topic:** bold). Off by default.
- **When to show `noSwitch`:** whenever it isn't `null` (the source is Sketchfab and some models
  with downloads off are private, drafts or for sale). With `switchable` 0, show the `heading` and
  `noSwitch` alone: the option itself isn't offered. The catalog model page's `switchable` /
  `noSwitch` (`private`, `draft`, `forSale`) say it per model.
- **A model with downloads off** (`available: false`) is selectable only while the option is on and
  the model is `switchable`.
- **The confirmation,** before `POST /v1/copy/start` with `temporarilyDownloadable: true` when the
  selection holds such models: `POST /v1/window/plan` with the selected ids answers
  `windowPlanResponse`: `count` (the selected models it would switch), `title` ("Make up to 3 models
  downloadable for a moment?"), `action` (the confirm button: "Copy, switching them back after"),
  `body` (two paragraphs of runs), `lines` (read from Sketchfab now: view-only credits, models left
  out, licenses lent: show each as a paragraph), `disclosure`, `note`; plus `switching`, `leftOut`,
  `unlicensed`, `credits`. Show `title`, `body`, the first six names, "and N more", `lines`, the
  `disclosure` collapsed, `note`, and two buttons: Cancel and `action`. Only `action` sends the copy
  with the option on. With `count` 0 no confirmation is needed.
- `POST /v1/window/restore` is **Switch them back now** (for `pending` models): answers `{ restored,
  failed: [{ id, name, editUrl, error }], needsSketchfab, wrongAccount, state }`.

### Accounts (`accounts` scope)

`GET /v1/accounts` (`accountsResponse`): what the app's Accounts panel lists, and what each platform's
form asks for:

```json
{ "accounts": [ { "id": "acct-3f9a1c2b4d5e", "provider": "lepoly", "name": "lepoly", "label": "Studio", "who": "Studio space",
                  "status": "ready", "problem": null, "connected": ["destination"], "saved": true, "fromEnvironment": false,
                  "canSave": true, "canSource": true, "canDestination": true, "models": 120, "changeable": true } ],
  "keychain": { "available": true },
  "sides": { "source": "acct-…", "destination": "acct-3f9a1c2b4d5e" },
  "recentRoutes": [ { "source": "acct-…", "destination": "acct-…" } ],
  "platforms": [ { "provider": "lepoly", "name": "lepoly", "summary": "…", "canSource": true, "canDestination": true, "fromPhone": true,
                   "fields": [ { "name": "key", "label": "API key", "secret": true, "required": true, "pattern": "^lp_\\S+$", "problem": "A lepoly API key starts with lp_. …", "placeholder": "lp_…" } ],
                   "steps": [ { "text": "…", "link": { "url": "https://…", "label": "…" } } ], "scope": "…", "help": "connect-lepoly" } ] }
```

Never a key, a key's value or length, an environment variable's name, or a folder: `who` is `null`
for folder accounts (`local`, `fab`); `changeable` is false for them and for accounts read from the
computer's environment. `platforms[].fromPhone` is false for folders: they are added on the computer only.
`recentRoutes` are the routes used lately on this computer (from the app, the command line's app
session or a phone), newest first, five at most, other than the one in use, and only those whose two
accounts are still here (optional: older computers leave it out). `POST /v1/accounts/route` uses one.

Actions, each answering `accountResultResponse`: `{ "ok": true|false, "account": "<id>"|null, "error":
"…"|null, "errors": { "<field or side>": "…" }|null, "help": "<help slug>"|null }` plus the list as it
is now (`accounts`, `keychain`, `sides`, `platforms`). A refused key is `200` with `ok: false` and
`errors`/`error` in the app's words (as the app's form shows them), not an HTTP error.

| Endpoint | Body | Does |
|---|---|---|
| `add` | `{ provider, credentials, label?, remember? }` | Tests the key; adds the account (or updates the one with the same identity). `remember: true` keeps it in the keychain. `403 FORBIDDEN` for `local` and `fab`. |
| `update` | `{ account, credentials?, label?, remember? }` | New keys (tested first; a field left out keeps its value; a side using it reconnects), a new name, keychain on/off. |
| `test` | `{ account }` | Tests its keys as they are. |
| `forget` | `{ account }` | Forgets it (and its keychain copy). Not one in use, not one from the environment (`ok: false`, `error`). |
| `use` | `{ side, account, options? }` | Connects it as the source or destination (`options`: `libraryId`, `libraryIds`, `publish`, `private`). |
| `route` | `{ source, destination }` | Both at once (a recent route: the phone keeps its own list of pairs of ids). |
| `swap` | — | Swaps the sides. |
| `disconnect` | `{ side? }` | Disconnects one side, or both. `409 BUSY` while a copy runs. |

`404 NOT_FOUND` for an unknown account id. `credentials` holds the platform form's fields by name
(strings, 4096 characters each). Instead of (or as well as) `credentials`, the phone may send
`sealed`: an envelope (§6, direction `p2d`, its next `seq`) whose plaintext is `sealedCredentials`
(`{ "credentials": { … } }`), so the key is encrypted end to end on top of TLS. The computer keeps the
last `seq` it accepted (`devices.json`, `p2dSeq`); a replayed, reordered or changed envelope is
`400 BAD_REQUEST` (the message names `REPLAY` or `TAMPERED`).

**Storage endpoints** (the `endpoint` field, S3). A saved secret is used only with the endpoint it
was typed for: `update` with another `endpoint` needs the account's secret fields
(`secretAccessKey`) in the same request. A new `endpoint` from a phone, in `add` or `update`, must
start with `https://` and must not name this computer or its local network (`localhost`, a private,
loopback or link-local address, a single-label name, `.local`, `.lan`, `.internal`, `.home.arpa`,
`.localhost`); storage there is set up on the computer. The check reads the name as written: a public
name that resolves to a local address is not caught. Both refusals are `200` with `ok: false` and
`errors.endpoint` or `errors.secretAccessKey`, like any other field error. An endpoint sent
unchanged is not a move. `region` is letters, digits and hyphens, and `bucket` letters, digits, dots,
hyphens and underscores.

A phone with the scope can still point an account at a public server of its choosing (with a secret
of its own), and later copies go there: give the scope only to a phone you trust.

Where the key goes and where it never goes: the computer handles it exactly as a key typed into its
own Accounts panel (the same route, checks and test; in memory, or the keychain with `remember`).
In every answer to the request that carried it, the key's value is replaced by `[hidden]` wherever it
appears in a text value, and every later answer passes the app's key scrubber, which knows the
platform's own fields from then on (other field names are ignored and not remembered). Only values
are rewritten, never field names or the JSON's shape. The audit log records the action, the platform, the account id and whether it worked, never a
value. Events (§5) never carry accounts.

### Shared shapes

- `run`: `id` (the run's start time; stable for a run), `status` (`idle`, `running`, `pausing`,
  `paused`, `organizing`, `done`, `blocked`; show an unknown one as it is), `total`, `counts`
  (`queued`, `downloading`, `uploading`, `processing`, `done`, `failed`, `skipped`), `totalBytes`,
  `downloadedBytes`, `uploadedBytes`, `startedAt`, `finishedAt`, `blocked` (`{ code, message }` when a
  platform's limit stopped it), `source`, `destination`.
- `item`: `id`, `name`, `stage` (as the counts), `progress` (0–1 within the stage), `sizeBytes`,
  `error` (`{ code, message }`), `url` (the copy's page at the destination, such as its lepoly
  page, once it landed; `https://` only, else `null`).
- `error`: `{ "error": { "code": "…", "message": "…", "retryAfter": 30 } }`. `message` is plain
  words for a person. Unknown codes are handled by their HTTP status. `retryAfter` comes with
  `RATE_LIMITED`; `sizeBytes` with `TOO_LARGE` and `RANGE_NOT_SATISFIABLE`; `maxBytes` with `TOO_LARGE`.

### Error codes

| Code | Status | Meaning |
|---|---|---|
| `BAD_REQUEST` | 400 | Not JSON, or doesn't match the request's schema. |
| `UNSUPPORTED_PROTOCOL` | 400 | Pairing named a protocol version the computer doesn't speak. |
| `NO_LIBRARY` | 400 | The copy needs a lepoly library and none is chosen. |
| `NOTHING_SELECTED` | 400 | None of the ids is a model of the source. |
| `UNAUTHORIZED` | 401 | No token, or one that isn't (or is no longer) paired. |
| `PAIRING_FAILED` | 403 | No offer has that id and code. |
| `FORBIDDEN` | 403 | From a browser (`Origin` / `Sec-Fetch-*`); or what a phone may never do (add a folder account). |
| `SCOPE_REQUIRED` | 403 | An `accounts` endpoint, and the person hasn't given this phone that scope (§4.1). |
| `NOT_FOUND` | 404 | Not an endpoint of this protocol; or no such model, viewable file or thumbnail. |
| `FILE_MISSING` | 404 | The model's file is no longer where the computer kept it. |
| `METHOD_NOT_ALLOWED` | 405 | The endpoint takes another method (`Allow` says which). |
| `NOT_CONNECTED` | 409 | No source and destination are connected on the computer. |
| `BUSY` | 409 | A copy is already running; or, when pairing, 20 phones are paired already. |
| `NOT_ON_COMPUTER` | 409 | The Sketchfab original isn't on the computer yet; the phone never starts that download. |
| `EXPORT_NOT_READY` | 409 | lepoly has no GLB of the version yet, and its original can't be shown. |
| `PAIRING_EXPIRED`, `PAIRING_USED` | 410 | The code is right but expired / cancelled, or used. |
| `TOO_LARGE` | 413 | The body is over 16 KiB; or a model file over 200 MB, a thumbnail over 10 MB (`sizeBytes`, `maxBytes`). |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | A body that isn't `application/json`. |
| `NOT_VIEWABLE` | 415 | The file is not GLB or glTF. |
| `RANGE_NOT_SATISFIABLE` | 416 | The `Range` starts at or past the end; `Content-Range: bytes */<size>`. |
| `RATE_LIMITED` | 429 | Too many tries; wait `retryAfter` seconds. |
| `ERROR` | 500 | Anything else; the message says what. |
| `BAD_GATEWAY` | 502 | A platform (lepoly, its storage, a thumbnail host) failed or refused. |
| `UNAVAILABLE` | 503 | Too many event streams are open, or the remote is turning off. |

A platform's own refusal (a key that stopped working, a full plan) never comes back as 401 or 403:
to the phone those mean its own token. It shows in the run (`blocked`) or an item's `error`.

## 5. Progress events

`GET /v1/events` is a server-sent event stream (`text/event-stream`). Each message is
`event: <name>` and one `data: <JSON>` line, then a blank line; a `: ping` comment comes every 20 s.

| Event | Data schema | When |
|---|---|---|
| `hello` | `helloEvent` (`{ run, items }`) | First, on connecting. |
| `run` | `runEvent` | The run's status or totals changed. |
| `items` | `itemsEvent` (array of `item`) | Those items changed. |
| `revoked` | `revokedEvent` (`{ reason: "revoked" \| "remote-off" }`) | Just before the computer closes the stream: the phone was revoked, or Phone remote was turned off. |

The phone reconnects after a dropped stream with a back-off (1 s, 2 s, 5 s, then every 15 s), and
reads `GET /v1/copy` for anything it missed. After `revoked` with `reason: "revoked"`, it stops and
forgets the pairing.

## 6. Envelope (for a relay; not used on the LAN)

A relay could carry the same requests, responses and events between a phone and a computer that
aren't on one network, without being able to read or change them. Each message travels sealed:

```json
{ "v": 1, "kid": "<device id>", "dir": "p2d", "seq": 7, "iv": "<12 bytes>", "ct": "<ciphertext + 16-byte tag>" }
```

- **Keys.** At pairing the phone sends an X25519 public key and the computer answers with its own
  (one key pair per paired phone, kept in the remote's `devices.json`, mode 0600). Each side computes
  the X25519 shared secret (refusing an all-zero result, RFC 7748 §6.1) and derives two 32-byte keys
  with HKDF-SHA256:
  - `salt` = SHA-256( `"modelmover-remote/1 pairing"` ‖ 0x00 ‖ the pairing code as UTF-8 )
  - `info` = `"modelmover-remote/1 envelope "` ‖ dir ‖ 0x00 ‖ device id ‖ 0x00 ‖ computer public key (32 bytes) ‖ phone public key (32 bytes)
  - `dir` is `d2p` (computer → phone) or `p2d` (phone → computer): one key per direction.
- **Cipher.** AES-256-GCM, a fresh random 96-bit `iv` per message, 128-bit tag appended to `ct`.
  Additional data: `"modelmover-remote/1\n" + kid + "\n" + dir + "\n" + seq` (UTF-8), so a relay
  can't move a message to another device, send it back the other way, or renumber it.
- **Order.** Each sender numbers its messages from 1 (`seq`), and keeps the counter across restarts;
  a receiver drops any `seq` not above the last it accepted in that direction (`REPLAY`).
- **Inside.** The plaintext is JSON: `envelopeRequest` (`{ type: "request", id, method, path, body? }`),
  `envelopeResponse` (`{ type: "response", id, status, body }`) or `envelopeEvent`
  (`{ type: "event", event, data }`), with the same paths, bodies and events as above.
- **Test vector.** With RFC 7748 §6.1's keys (computer = Alice, phone = Bob), code `pairing-code`
  and device id `device-id-0001`: shared secret `4a5d9d5b…1e161742`, salt
  `9844895129714114d90bc674b451c21575dd0328d19abd950e58d7d8fdfa6a10`, `d2p` key
  `7bfecaca3ce51addbc903b3d4feea8cfdd586e77fd707b555ebc8ceab93c723c`, `p2d` key
  `9597dedc867b6fc3717e49951636642630d1d4a510ddc15e5c5103fccd906ecf`
  (`test/remote-envelope.test.js`).

The relay itself (how phone and computer find each other, store-and-forward, push wake-ups) is not
part of version 1. The relay would see only: that a phone and a computer talk, when, how much, and
the device id.

## 7. Versioning and compatibility

- The version is in three places that move together: the protocol name (`modelmover-remote/1`), the
  path prefix (`/v1/`) and the URI's `v=1`.
- **Within version 1** the computer may add: response fields, events, endpoints, error codes, run
  statuses and item stages. It never removes or changes the meaning of anything. So a phone must
  ignore response fields and events it doesn't know, treat unknown error codes by their HTTP status,
  and show unknown statuses as they are.
- Requests stay strict (`additionalProperties: false`): a phone sending a field the computer doesn't
  know gets `400 BAD_REQUEST`, not a silent no-op. A new request field therefore needs a phone to
  check the computer supports it first (a later `hello` will list features); until then, don't send
  fields this page doesn't name.
- **A version 2** would get `/v2/` paths, a new protocol name and `v=2` URIs; a computer that speaks
  both lists both in `hello.protocols`. A phone picks the highest it shares; pairing says which
  (`pairRequest.protocol`) and gets `UNSUPPORTED_PROTOCOL` when the computer doesn't speak it.
- Tokens and device ids are opaque to the phone, except that a token starts with `mmr1.`.

## 8. Threat model

What it defends against, and how:

| Threat | Defence |
|---|---|
| Someone else on the Wi-Fi holds connections open or floods pairing | 16 connections per address and 10 s for the handshake; the limit on wrong codes from anywhere never refuses the right code. Several addresses can still fill the 64 connections for as long as they keep at it. |
| Someone else on the Wi-Fi reads or changes traffic | TLS 1.3 to a pinned certificate; the pin comes from the QR code on the computer's screen, out of band. |
| Someone else on the Wi-Fi pairs their own phone | Needs the 256-bit code from the screen within 2 minutes, before the owner uses it; single use; 3 wrong tries cancel it; rate limits; every try is audited. |
| A stolen or lost phone | Revoke it on the computer: its token stops working and its connections close at once. The phone never held a platform key, so none needs changing. |
| A token copied from the phone | Same as above; tokens are long random values, stored on the computer only as SHA-256, compared in constant time. |
| Guessing tokens | 256-bit secrets; 20 wrong tries per minute per address, then a wait. |
| A web page in a browser on the LAN, or DNS rebinding to the computer's address | Requests with `Origin` or `Sec-Fetch-*` are refused; the certificate isn't trusted by browsers anyway; the app's own server stays on 127.0.0.1 with its session secret and is not reachable from the remote. |
| The internet | Listens on private LAN addresses only; peers outside the local network are disconnected before TLS. |
| A phone (or its app) that turns hostile | It can only do what the endpoints allow: see platform names, the source's models (their metadata, thumbnails, and the GLB/glTF files the computer's 3D viewer shows, up to 200 MB) and progress; start, pause, resume, stop, retry, reset, practise and verify copies with checked options; answer matches; switch Beta-option models back; use the Beta option (only on what the app itself would switch). With the `accounts` scope, which only the person at the computer gives: send keys and change accounts, 10 times a minute, never read a key back. Without that scope it can't see, add or change accounts or connect platforms; with it or without it, it can't read a key back, change settings or the export folder, give itself wider access, switch a model the app itself wouldn't switch, delete or publish anything, or reach any other route. Bodies are size-limited and schema-checked. |
| A relay (future) | Sees only sealed envelopes; keys come from X25519 at pairing, bound to the pairing code. |
| A phone given the accounts scope, stolen | It can add, change or forget accounts, never read a key, and a saved secret is never sent to another endpoint (it can point an account at a public server with a secret of its own, where later copies would go); take the scope back (or remove the phone) on the computer. Keys it sent travel only to the computer, inside pinned TLS (and sealed, if the app seals them). |
| Leaking keys through error text | Every answer and event passes the app's key scrubber (every key value the app holds is replaced by `[hidden]` in text values), on top of the field-level filtering. |

What it does not defend against: someone who controls the computer's user account (they can read
the state folder and the keys in memory), or the unlocked phone in someone else's hands before it is
revoked (they can start and stop copies, nothing more).

## 9. What the remote can never do

These are fixed by the list of endpoints, not by settings:

- Read a key, ever, or where a key is kept (environment variable names, keychain entries).
- Without the `accounts` scope given on the computer: see, add, change, test or forget accounts,
  connect or disconnect a platform, or choose which account a side uses.
- Choose a folder on the computer (a local folder or Fab export account), even with the scope.
- Change any setting: the export folder, the records folder, the keychain, the phone remote itself
  (turn it on or off, pair, list or revoke devices, change its port or addresses).
- Delete anything on a platform, publish, unpublish, send the full-quality file, create or change
  lepoly libraries, upload outside a copy, or export the CSV records. ("Forget" an account, with the
  scope, only forgets it on the computer.)
- Reach the app's `/api/...` routes, its web pages or the lepoly API passthrough. Of the files on
  the computer it reaches only what the app's own 3D viewer and thumbnails show: a source model's
  GLB/glTF and thumbnail, the copy in a local destination, the files a Sketchfab → lepoly move kept
  in the export folder. They are found by the model's id among the source's models, resolved through
  links and must stay inside their folder; a path is never taken from the phone.
- Start a download from a platform (Sketchfab's limited download links): it streams only what is on
  the computer, or a lepoly version's file.

## 10. Files on the computer

In `<state folder>/remote/` (folder mode 0700, files 0600; the state folder is
`~/Library/Application Support/Model Mover` on a Mac, `%APPDATA%\Model Mover` on Windows,
`~/.local/state/modelmover` on Linux, or `MODELMOVER_STATE_DIR`):

| File | Holds |
|---|---|
| `config.json` | `enabled`, `port`, `computerId` |
| `key.pem`, `cert.pem` | the TLS key and certificate |
| `devices.json` | paired phones: id, name, platform, app, SHA-256 of the token, when paired and last seen, envelope keys, `scopes` given, scopes `requested`, the last sealed `seq` accepted (`p2dSeq`) |
| `offers.json` | pairing offers: id, SHA-256 of the code, expiry, tries, used or cancelled (dropped 10 minutes after they expire) |
| `listener.json` | while listening: process id, port, addresses, pin (so the CLI can make an offer) |
| `runs.json` | the last 20 runs, as the phone sees them |
| `audit.log` | one JSON line per event: turned on/off, offer made or cancelled, paired, pairing refused, rate limited, each start/pause/resume/stop/retry/reset/verify with the device, match verdicts, switch-backs, scopes requested / granted / removed, each account action (platform, account id, ok), revoked, unpaired. Never a code, token or key. Rotated at 1 MB. |

## 11. Reference implementations

- Computer: `src/remote.js` (listener, pairing, API, events), `src/remote-envelope.js` (envelope),
  `src/x509.js` (certificate), `src/remote-schema.js` (schemas).
- Phone stand-in: `test/remote-phone.js` pins the certificate the way a phone must and pairs, calls
  and follows events; `node test/remote-phone.js '<pairing URI>'` tries it against a running app.
