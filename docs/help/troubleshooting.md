# Troubleshooting

Every failed model shows what went wrong, in plain words, on its card. **Retry failed only** sends those models again and leaves the rest alone. When a platform gives a request id, the card shows it: quote it to that platform's support.

## Rate limits

A platform that says "slow down" puts the model back in the queue; the app rests a little longer each time and carries on by itself. You don't need to do anything. If it happens while connecting, wait a minute and try again.

## Plan limits

| You see | What to do |
| --- | --- |
| "Over plan limit" on a card | The file is larger than the destination takes. For Sketchfab → lepoly, choose **Optimized now, full quality later**; otherwise upgrade the destination's plan or leave the model out. |
| The move waits at a daily limit | Nothing to do: it carries on by itself when the platform accepts models again. Leave the app running, or run it again later. |
| The move stops on storage | Upgrade, optimize or remove models in the destination, then **Resume**. Nothing was marked failed. |
| "This space is over its plan" | lepoly made the space read-only. Remove models or upgrade, then **Check again**. |

See [limits and plans](/help/limits-and-plans) for the numbers.

## Expired links

Sketchfab's download links last about five minutes, and lepoly's fifteen. The app asks for a fresh link on every attempt, so an expired link only shows up as a failure if the platform refuses again: press **Retry failed only**.

## Failed items

| You see | What it means |
| --- | --- |
| "No download on Sketchfab" | Sketchfab won't hand out a file for that model: its downloads are turned off and your plan is Basic (Pro plans and up can download their own models), or its upload failed processing. Turn on the Beta option **Make them downloadable just for this copy, then switch back** ([how](/help/faq#can-it-copy-models-sketchfab-wont-let-me-download)), make it downloadable yourself, or re-upload it. |
| "No view-only credits left" | Switching a model back uses a Sketchfab view-only credit, and none is left this month, so the app didn't switch it. | Wait for the date given, when Sketchfab renews them, and retry. |
| "Can't make it downloadable: …" (Store, private, draft, still processing) | The Beta option only switches your published, public models that aren't for sale. Nothing was changed. | Download it on Sketchfab yourself, if you can. |
| "Sketchfab is still preparing the file" | The model was switched and back, but Sketchfab hadn't made the file within two minutes. | Retry later: it is switched again just for its download. |
| `ingest.*` failures from lepoly | lepoly couldn't read the file. Try another format for that model; GLB is the most reliable. |
| Sketchfab processing failed | Sketchfab couldn't read the file. Try another format from the source. |
| "lepoly is processing" for a long time | Large models take a while. The next run picks it up where it is. |
| A model is skipped | It is already at the destination. Delete it there to copy it again. |

## A Sketchfab model is still downloadable

When the Beta option **Make them downloadable just for this copy** can't switch a model back (Sketchfab refused five times, the network went, the computer crashed), the app says so in red at the top of the page, in the terminal and to an assistant, with a link to the model's edit page. It keeps a record in `download-window.json` with the copy records (`~/Library/Application Support/Model Mover/records` on a Mac, `%APPDATA%\Model Mover\records` on Windows, `~/.local/state/modelmover/records` on Linux), so it is found whatever folder the app starts from, and switches the model back by itself the next time it starts with that Sketchfab account. A `download-window.json` an earlier version left in an export folder is picked up too.

To switch it back now: press **Switch them back now** in the app, run `modelmover restore-downloads` (with the same `--out`), or do it on Sketchfab: see [doing it yourself](#sketchfab-doing-it-yourself) below.

## Sketchfab: doing it yourself

Every message about **Make them downloadable just for this copy** says what state the model is in now and links here. These are the steps on Sketchfab itself; the menu names come from Sketchfab's help, [Making your models downloadable](https://help.sketchfab.com/en/articles/16152220). The message gives each model's own page, `https://sketchfab.com/3d-models/<id>`.

**To switch a model back (Download: No):**

1. Open the model's page on Sketchfab.
2. Click **Edit Properties**.
3. Under **Download**, change **Free** back to **No**.
4. If the change record says its license was **lent** (it had none), set **License** back to none if Sketchfab lets you. If it doesn't, leave it: once Download is No, the license grants nothing.
5. Click **Save Changes**.

Setting Download back to No uses one view-only credit ([Sketchfab's credit system](https://help.sketchfab.com/en/articles/16152582)). With none left, Sketchfab won't take the change until your credits renew; the model stays downloadable until then. Or press **Switch them back now** in the app, or run `modelmover restore-downloads`; both read the model first and change only what differs.

**To download a model yourself** (one Model Mover left as it was):

- **Pro and up:** open the model's page and use **Download 3D Model**. Sketchfab lets owners on these plans download all their own models ([Downloading your own 3D models](https://help.sketchfab.com/en/articles/16152219)).
- **Basic:** open the model's page → **Edit Properties** → **Download: Free** (choose a license) → **Save Changes**, download it, then **Edit Properties** → **Download: No** → **Save Changes** (that uses a view-only credit).
- **Private or password-protected** models can be downloaded only on Pro and up. **Drafts** must be published first. **Store** models: as the seller you can download your own.

**What each message means:**

| The message says | Now | What to do |
| --- | --- | --- |
| "No view-only credits left" or "already switched N models, one per view-only credit" | Unchanged, not downloadable | Wait for the renewal date it gives and retry, or download it yourself (above) |
| "Couldn't read how many view-only credits" | Unchanged, not downloadable | Retry; check you're online and the token works |
| "Private", "Password-protected", "draft", "for sale on the Sketchfab Store" | Unchanged: Model Mover never changes visibility or Store models | Download it yourself as above |
| "Sketchfab wouldn't…" / "didn't have the file ready" … "Now: switched back" | Switched back, as before | Retry later, or download it yourself |
| "Now: STILL DOWNLOADABLE" | Downloadable by anyone signed in who can see it | Switch it back now: steps above |


## Connecting

Each connect step checks the key and says which field is wrong. See [Sketchfab](/help/connect-sketchfab#if-it-doesnt-connect), [lepoly](/help/connect-lepoly#if-it-doesnt-connect), [Scenario](/help/connect-scenario#if-it-doesnt-connect), [Polycam](/help/connect-polycam#if-it-doesnt-connect), [echo3D](/help/connect-echo3d#if-it-doesnt-connect), [Fab](/help/connect-fab#if-it-doesnt-work), [CGTrader](/help/connect-cgtrader#if-something-goes-wrong), [Autodesk Platform Services](/help/connect-aps#if-it-doesnt-connect), [Hugging Face](/help/connect-huggingface#if-it-doesnt-connect), [Cesium ion](/help/connect-cesium#if-it-doesnt-connect), [Meshy](/help/connect-meshy#if-it-doesnt-connect), [Tripo](/help/connect-tripo#if-it-doesnt-connect), [Rodin](/help/connect-rodin#if-it-doesnt-connect), [Google Drive](/help/connect-gdrive#if-it-doesnt-connect), [Dropbox](/help/connect-dropbox#if-it-doesnt-connect), [Unity](/help/connect-unity#if-it-doesnt-connect), [Thingiverse](/help/connect-thingiverse#if-it-doesnt-connect), [MyMiniFactory](/help/connect-myminifactory#if-it-doesnt-connect), [local folder](/help/connect-local#if-it-doesnt-connect) and [S3](/help/connect-s3#if-it-doesnt-connect).

Common ones with the newer platforms:

| You see | What to do |
| --- | --- |
| A token that worked yesterday is refused | MyMiniFactory tokens last about six hours, Dropbox access tokens a few hours, and Google refresh tokens 7 days while the Google app is in Testing. Make a new one, or use a Dropbox refresh token. |
| Thingiverse says it isn't a user token | That's the App Token. Open your app's authorize link and copy `access_token` from the address bar. |
| Cesium ion can't list assets | The Default Token can't. Make a token with `assets:list` and `assets:read` (and `assets:write` to copy in). |
| Meshy, Tripo or Rodin lists nothing | Their files are kept only 3 or 7 days, and Tripo lists only the key's own tasks. Generate again, or use the key you generated with. |
| A CGTrader copy failed after making a draft | The error names the draft. Delete it on CGTrader before trying again. |

## Starting over

Everything that arrived is recorded on this computer, in one place for you whatever folder the app starts from and wherever local copies go: `~/Library/Application Support/Model Mover/records` on a Mac, `%APPDATA%\Model Mover\records` on Windows, `~/.local/state/modelmover/records` on Linux (`MODELMOVER_STATE_DIR` moves it). The records name both accounts and the library, never a key. Running again skips what is still at the destination. To copy something again, check it in the catalog (models already there start unchecked), or give `--copy-again` on the command line (`copy_again` for MCP).

## It doesn't remember what I already copied

Since this version the app also **looks at the destination** when the catalog opens ("Checking what's already in lepoly…"), so copies made before, from another folder or by hand are found too:

- **Already in lepoly**: the copy there says which model it came from (the *Imported from* line Model Mover writes in a lepoly description, a folder's `model.json`, echo3D's `sourceId`). These start unchecked.
- **Probably in lepoly**: same name (ignoring case, spacing, punctuation and an id at the end) and, where both sides know it, the same size within 5 %. A guess, so it says which copy it means: **Same model** records it as copied, **Not the same** stops offering that copy for it.

**Re-check** looks again (a check is kept for ten minutes). Records from earlier versions, kept in `modelmover-export` or `sketchfab-export` next to where the app was started (or in your home, Downloads, Desktop or Documents folder), are brought in automatically the first time. The desktop app on a Mac leaves Downloads, Desktop and Documents alone until you press **Look in these folders** on its [setup page](/help/desktop-permissions) (**Help → Permissions and Setup…**).

## The app itself

| You see | What to do |
| --- | --- |
| "Open this app from http://localhost:…" | The page was opened from another address. Use the one the terminal printed. |
| No 3D buttons | Desktop app: reinstall it. Command line: run `npm install` where the app is, so three.js is installed. |

## Symptoms, causes and fixes

| Symptom | Cause | Fix |
| --- | --- | --- |
| "Open Model Mover from the link in your terminal" | The page has no session: it was opened from a bookmark, an old tab, or after the app restarted. Each start makes a new secret link ([why](/help/security-faq#can-other-programs-or-people-on-my-computer-use-it)). | Open the link the terminal printed this time (`http://localhost:4949/?token=…`), or paste it into the page's **Or paste your link** field. If the terminal is closed, run `modelmover` again: it opens the app that is running. |
| An account shows **Key not working** | The platform refused its key: it was revoked, expired or replaced by a newer one. | **Accounts**, then **Update key** on that account, and paste a new key. Each platform's connect article says where to make one: [Sketchfab](/help/connect-sketchfab), [lepoly](/help/connect-lepoly), [Dropbox](/help/connect-dropbox), [Google Drive](/help/connect-gdrive) and the rest under Connecting. A key from the environment shows **Env**: change the variable and restart. |
| **Remember on this computer** is missing | The app found no keychain it can use. On Linux that means `secret-tool` or a Secret Service isn't there, which is common on servers and minimal desktops. | Install libsecret's tool (`sudo apt install libsecret-tools` on Debian and Ubuntu, `sudo dnf install libsecret` on Fedora) and run a Secret Service such as GNOME Keyring or KWallet, then restart the app. Or keep keys in a `.env` file or a password manager: see [Keeping your keys](/help/keys). |
| macOS asks for your password, or asks to allow `security` | macOS protects the login keychain, and asks when it is locked or when a program first reads an item. | Enter your login password. **Always Allow** stops it asking for that item; **Allow** asks again next time; **Deny** keeps the key in memory only, for this run. |
| "This key is too long for the keychain" | The keychain holds about 1,900 characters per key on macOS and 1,280 on Windows; some tokens are longer. | Nothing is lost: the key is used from memory until the app stops. To keep it between runs, put it in a `.env` file or pass it from a password manager ([how](/help/keys)). |
| "A copy is using this account. Pause or finish it first." | An account's key or Remember setting can't change while a copy runs on it. | **Pause** the copy, or wait until it finishes, then change the account. |
| The From or To switcher shows nothing, or an error says "No such route" | The app was updated, but the program in the terminal is still the older one, which doesn't know the page's newer requests. | Stop the app (Ctrl+C in its terminal) and start it again, then open the new link. |
| The port is in use | Another program, or a second Model Mover, has port 4949. | The app tries the next 19 ports and prints the one it got. To choose, start it with `--port 5050`. |
| A platform isn't listed under **To** | It can't receive models: Polycam, Fab, Meshy, Tripo and Hyper3D Rodin have no way to take finished models, and a `.zip` can only be read. | Pick another destination. [Which pairs work](/help/faq#which-pairs-work) lists them. |
| The viewer says "Couldn't load this model's Sketchfab settings; showing the default look" | Sketchfab didn't answer for that model's viewer settings (lighting, background, materials), often a time-out or a private model. | Nothing is wrong with the model or the copy: it only looks plainer. Close and open the viewer to try again. See [the 3D viewer](/help/viewer). |
| The viewer is blank, or slow on a big model | Very large models (millions of triangles) take a while to read and draw. Over about 3 million triangles the viewer lowers its resolution and effects by itself. | Wait for the model to load; turn off effects such as ambient occlusion, bloom and reflections, or use Clay mode, in the viewer's settings. A blank viewer on a format other than GLB or glTF is expected: it doesn't show OBJ, FBX or STL. |
| Saved keys on Windows or Linux behave differently | Windows keeps them in Credential Manager for this user on this computer; Linux needs a running Secret Service, which is often locked or missing over SSH. | On Windows, other user accounts can't see them; remove them in Credential Manager or with **Forget**. On Linux over SSH, unlock the keyring first or use a `.env` file. |
