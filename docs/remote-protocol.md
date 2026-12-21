# Phone remote protocol: `modelmover-remote/1`

Status: version 1, implemented in `src/remote.js` (computer side) with machine-readable schemas in
`src/remote-schema.js` (`node src/remote-schema.js` prints them all as one JSON document). This page
is the contract a phone app implements. Where this page and the schemas disagree, the schemas win
and this page is a bug.

The phone remote lets a phone on the same Wi-Fi watch and control copies running in Model Mover on a
computer. The computer does all the work and keeps every key; the phone only sees names, numbers and
progress, and can start, pause, resume and stop a copy.

## 1. Principles

1. **Keys never leave the computer.** No message carries a platform key, token or secret, or anything
   about one (its field names, where it is kept, its scopes). Platforms are named by display name only.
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
  headers within 10 s, 64 connections, 3 event streams per phone (a fourth closes the oldest), 32 in all.
- Every JSON answer has `content-type: application/json; charset=utf-8` and `cache-control: no-store`.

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
| `410 PAIRING_EXPIRED` | The code is right but the offer expired or was cancelled (a newer offer, three wrong codes, or turned off). | "The code expired. Make a new one." |
| `410 PAIRING_USED` | The code is right but was used already. | "This code was already used." |
| `429 RATE_LIMITED` | Too many tries (below); `retryAfter` and `Retry-After` say how many seconds. | "Too many tries. Wait a minute." |
| `400 UNSUPPORTED_PROTOCOL` | `protocol` isn't one the computer speaks. | "Update Model Mover or this app." |
| `400 BAD_REQUEST` | The body doesn't match `pairRequest`, or the public key can't be used. | — |
| `409 BUSY` | 20 phones are paired already. | "Remove a phone on the computer first." |

Rate limits (sliding one-minute windows; a refused try is answered before the code is looked at):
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
| `GET /v1/events` | yes | — | `200 text/event-stream` (§5) |
| `POST /v1/unpair` | yes | `emptyRequest` (or no body) | `200 unpairResponse` |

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
    "formats": ["original"]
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
- `run` is the current or last run (`run` schema, below), or `null`.

### `GET /v1/catalog`

The source's models, in pages: `page` from 1 (default 1), `perPage` 1–200 (default 50); `refresh=1`
lists the source again. `409 NOT_CONNECTED` when no pair is connected.

```json
{ "models": [ { "id": "…", "name": "Chair", "sizeBytes": 120, "format": "glb", "thumbnail": null, "available": true, "copied": false } ],
  "page": 1, "perPage": 50, "total": 2, "pages": 1 }
```

`thumbnail` is an `https://` image the phone may load, or `null` (thumbnails from the computer's
disk are not served to the phone). `available: false`: the source has no file to give. `copied`: the
computer's records say it is already at this destination.

### `POST /v1/copy/start`

```json
{ "ids": ["…", "…"], "options": { "format": "glb", "libraryId": "…", "quality": "full", "includeTags": true, "mapCollections": true, "publish": false, "private": false } }
```

All options are optional and checked by the computer exactly as for its own page. `libraryId`
defaults to the library chosen on the computer (Sketchfab → lepoly needs one: `400 NO_LIBRARY`).
`quality` applies to Sketchfab → lepoly only; `publish` and `private` to destinations that have them.
The Beta "temporarily downloadable" option is **not** available from the phone: it changes models
on Sketchfab and needs its confirmation on the computer. Answers `copyResponse` (`run` and its
`items`). Errors: `409 NOT_CONNECTED`, `409 BUSY` (a copy runs already), `400 NOTHING_SELECTED`
(none of the ids is a model of the source), `400 NO_LIBRARY`.

### `POST /v1/copy/pause`, `/resume`, `/stop`

Pause lets the models in flight finish, then waits; resume carries on; stop ends the run (what
arrived stays; starting again later skips it). Each answers `{ "run": … }`.

### `GET /v1/copy`, `GET /v1/runs`

`/v1/copy`: the current run and its items (`copyResponse`). `/v1/runs`: the last 20 runs, newest
first, each as the `run` schema (kept on the computer in the remote's `runs.json`).

### Shared shapes

- `run`: `id` (the run's start time; stable for a run), `status` (`idle`, `running`, `pausing`,
  `paused`, `organizing`, `done`, `blocked`; show an unknown one as it is), `total`, `counts`
  (`queued`, `downloading`, `uploading`, `processing`, `done`, `failed`, `skipped`), `totalBytes`,
  `downloadedBytes`, `uploadedBytes`, `startedAt`, `finishedAt`, `blocked` (`{ code, message }` when a
  platform's limit stopped it), `source`, `destination`.
- `item`: `id`, `name`, `stage` (as the counts), `progress` (0–1 within the stage), `sizeBytes`,
  `error` (`{ code, message }`).
- `error`: `{ "error": { "code": "…", "message": "…", "retryAfter": 30 } }`. `message` is plain
  words for a person. Unknown codes are handled by their HTTP status.

### Error codes

| Code | Status | Meaning |
|---|---|---|
| `BAD_REQUEST` | 400 | Not JSON, or doesn't match the request's schema. |
| `UNSUPPORTED_PROTOCOL` | 400 | Pairing named a protocol version the computer doesn't speak. |
| `NO_LIBRARY` | 400 | The copy needs a lepoly library and none is chosen. |
| `NOTHING_SELECTED` | 400 | None of the ids is a model of the source. |
| `UNAUTHORIZED` | 401 | No token, or one that isn't (or is no longer) paired. |
| `PAIRING_FAILED` | 403 | No offer has that id and code. |
| `FORBIDDEN` | 403 | From a browser (`Origin` / `Sec-Fetch-*`). |
| `NOT_FOUND` | 404 | Not an endpoint of this protocol. |
| `METHOD_NOT_ALLOWED` | 405 | The endpoint takes another method (`Allow` says which). |
| `NOT_CONNECTED` | 409 | No source and destination are connected on the computer. |
| `BUSY` | 409 | A copy is already running; or, when pairing, 20 phones are paired already. |
| `PAIRING_EXPIRED`, `PAIRING_USED` | 410 | The code is right but expired / cancelled, or used. |
| `TOO_LARGE` | 413 | The body is over 16 KiB. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | A body that isn't `application/json`. |
| `RATE_LIMITED` | 429 | Too many tries; wait `retryAfter` seconds. |
| `ERROR` | 500 | Anything else; the message says what. |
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
| Someone else on the Wi-Fi reads or changes traffic | TLS 1.3 to a pinned certificate; the pin comes from the QR code on the computer's screen, out of band. |
| Someone else on the Wi-Fi pairs their own phone | Needs the 256-bit code from the screen within 2 minutes, before the owner uses it; single use; 3 wrong tries cancel it; rate limits; every try is audited. |
| A stolen or lost phone | Revoke it on the computer: its token stops working and its connections close at once. The phone never held a platform key, so none needs changing. |
| A token copied from the phone | Same as above; tokens are long random values, stored on the computer only as SHA-256, compared in constant time. |
| Guessing tokens | 256-bit secrets; 20 wrong tries per minute per address, then a wait. |
| A web page in a browser on the LAN, or DNS rebinding to the computer's address | Requests with `Origin` or `Sec-Fetch-*` are refused; the certificate isn't trusted by browsers anyway; the app's own server stays on 127.0.0.1 with its session secret and is not reachable from the remote. |
| The internet | Listens on private LAN addresses only; peers outside the local network are disconnected before TLS. |
| A phone (or its app) that turns hostile | It can only do what the endpoints allow: see platform names, model names and progress; start, pause, resume, stop copies with checked options. It can't read, add or change keys or accounts, connect platforms, change settings or the export folder, enable wider access, make models temporarily downloadable, delete anything, or reach any other route. Bodies are size-limited and schema-checked. |
| A relay (future) | Sees only sealed envelopes; keys come from X25519 at pairing, bound to the pairing code. |
| Leaking keys through error text | Every answer and event passes the app's key scrubber (every key value the app holds is replaced by `[hidden]`), on top of the field-level filtering. |

What it does not defend against: someone who controls the computer's user account (they can read
the state folder and the keys in memory), or the unlocked phone in someone else's hands before it is
revoked (they can start and stop copies, nothing more).

## 9. What the remote can never do

These are fixed by the list of endpoints, not by settings:

- Read, add, change, test, save or forget any key or account; see which accounts exist, their
  names, where their keys come from, or anything about a key.
- Connect or disconnect a platform, or choose which account a side uses.
- Change any setting: the export folder, the records folder, the keychain, the phone remote itself
  (turn it on or off, pair, list or revoke devices, change its port or addresses).
- Delete anything, anywhere (no remove, no "forget", no lepoly deletes).
- Use the Beta "temporarily downloadable" option.
- Reach the app's `/api/...` routes, its web pages, the 3D viewer, files on the computer, or the
  lepoly API passthrough.

## 10. Files on the computer

In `<state folder>/remote/` (folder mode 0700, files 0600; the state folder is
`~/Library/Application Support/Model Mover` on a Mac, `%APPDATA%\Model Mover` on Windows,
`~/.local/state/modelmover` on Linux, or `MODELMOVER_STATE_DIR`):

| File | Holds |
|---|---|
| `config.json` | `enabled`, `port`, `computerId` |
| `key.pem`, `cert.pem` | the TLS key and certificate |
| `devices.json` | paired phones: id, name, platform, app, SHA-256 of the token, when paired and last seen, envelope keys |
| `offers.json` | pairing offers: id, SHA-256 of the code, expiry, tries, used or cancelled (dropped 10 minutes after they expire) |
| `listener.json` | while listening: process id, port, addresses, pin (so the CLI can make an offer) |
| `runs.json` | the last 20 runs, as the phone sees them |
| `audit.log` | one JSON line per event: turned on/off, offer made or cancelled, paired, pairing refused, rate limited, each start/pause/resume/stop with the device, revoked, unpaired. Never a code, token or key. Rotated at 1 MB. |

## 11. Reference implementations

- Computer: `src/remote.js` (listener, pairing, API, events), `src/remote-envelope.js` (envelope),
  `src/x509.js` (certificate), `src/remote-schema.js` (schemas).
- Phone stand-in: `test/remote-phone.js` pins the certificate the way a phone must and pairs, calls
  and follows events; `node test/remote-phone.js '<pairing URI>'` tries it against a running app.
