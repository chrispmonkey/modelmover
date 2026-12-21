# Phone remote

Phone remote lets you watch a copy from your phone, and start, pause or stop one, while Model Mover
runs on your computer. The computer does all the work and keeps every key; the phone is only a remote.

It works when the phone and the computer are on the **same Wi-Fi** (or the same office or home
network). It doesn't work over mobile data or from another network.

## What the phone can and can't do

The phone can:

- see which platforms are connected (by name, such as "Sketchfab → lepoly"), the models on the
  source, and which are already copied;
- start a copy of the models you pick, with the same options as the app (format, library, tags,
  collections, publish, private);
- open a model's page: its picture, description, tags, license, size, files, and whether it is
  copied yet (with a link to the copy, such as its lepoly page);
- look at a model in 3D: the same files the app's 3D viewer opens (the original, the optimized
  copy, or the version in lepoly), up to 200 MB each;
- pause, resume or stop a copy, follow its progress live, and **Verify** it (check that what was
  copied is still there);
- see the last 20 copies.

The phone can't:

- see, add or change any key or account, or connect a platform (that stays on the computer);
- change any setting, the folder copies go to, or Phone remote itself (turning it on, pairing,
  removing phones);
- delete anything;
- download a model from Sketchfab. To look at a Sketchfab original in 3D on the phone, open it in 3D
  once in the app on the computer (or copy it): the phone then shows the file on the computer;
- use the Beta option that makes Sketchfab models downloadable for a moment: that one needs its
  confirmation on the computer.

## Turn it on

In the app: open **Accounts** (the gear at the top right; it appears once a platform is connected),
scroll to **Phone remote**, and switch it **On**. From a terminal: `modelmover --remote` (starts the app with it on) or `modelmover remote on`.

It stays on until you turn it off, also after Model Mover restarts. While it's off, nothing listens
for phones.

The first time, Model Mover makes a security certificate for this computer and keeps it in its
settings folder, readable by your user only. Your operating system may ask whether Model Mover (or
Node.js) may accept incoming network connections: allow it on private networks, so the phone can
reach it.

## Pair a phone

1. On the computer, in **Accounts → Phone remote**, choose **Pair a phone**. A QR code appears. (Or
   run `modelmover remote pair` in a terminal while the app runs: the code shows there.)
2. On the phone, open the Model Mover app and scan the code.
3. The phone shows the name of this computer; confirm. It now appears under **Phone remote** on the
   computer.

The code works **once**, for **2 minutes**. If it runs out, choose **Pair a phone** again. Each phone
gets its own access, so you can pair several and remove one without the others.

## Remove a phone

In **Accounts → Phone remote**, choose **Remove** next to the phone. It can't reach this computer any
more, at once, even in the middle of watching a copy. To use it again, pair it again.

From a terminal: `modelmover remote devices` lists them, `modelmover remote revoke <name or id>`
removes one. An AI assistant connected through MCP can list and remove phones too, but never pair
one or turn Phone remote on.

Lost your phone? Remove it here. It never held any of your keys, so there is nothing else to change.

## Keeping it safe

- **Only your network.** Model Mover listens only on this computer's local network address, never
  on the internet, and closes any connection from outside the local network at once.
- **Encrypted, and the phone checks it's this computer.** Everything between the phone and the
  computer is encrypted (TLS 1.3). The QR code carries this computer's certificate fingerprint, and
  the phone refuses to talk to anything else, so another device on the Wi-Fi can't pretend to be
  your computer. The app shows the start of the fingerprint next to the QR code, so you can compare
  it with the phone.
- **A code only you can see.** The pairing code is on your screen, is long and random, works once,
  for two minutes, and is cancelled after three wrong tries. Too many tries from one device make it
  wait. Model Mover keeps only a scrambled copy (a hash) of the code and of each phone's access token.
- **Not from a browser.** Web pages can't use the phone remote, even on the same network.
- **A record.** Every pairing, removal, refused try and action from a phone (start, pause, resume,
  stop) is written to a log on this computer (`remote/audit.log` in the settings folder), without
  any code, token or key.

To stop it completely, turn Phone remote **Off** (or `modelmover remote off`). Paired phones stay
listed, but can't reach the computer until you turn it on again.

## When it doesn't connect

- **Same Wi-Fi?** The phone must be on the same network as the computer, not on mobile data or a
  guest network that keeps devices apart.
- **Firewall.** If your computer asked about incoming connections and you said no, allow Model Mover
  (or Node.js) on private networks in the firewall settings (macOS: System Settings → Network →
  Firewall; Windows: Windows Security → Firewall & network protection → Allow an app).
- **The computer moved to another network.** Its address changed: choose **Pair a phone** again and
  scan the new code; the phone updates the address.
- **"This isn't the computer you paired with."** The computer's certificate changed (its settings
  folder was reset). Remove the phone and pair it again.
- **Port in use.** Model Mover uses port 47470, or the next free one up to 47479. Choose another with
  `modelmover --remote-port <port>`.

For developers, the full protocol (`modelmover-remote/1`) is in `docs/remote-protocol.md` in the
source repository.
