# Keeping your keys

Each platform needs a key, a token or a secret. Pick whichever of these suits you. You don't need a password manager.

| Way | Good for | Set-up |
| --- | --- | --- |
| [Paste them in the app](#paste-them-in-the-app) | Most people, and a one-off move | None |
| [Remember on this computer](#remember-on-this-computer) | Using the app again, with one or several accounts | Tick a box |
| [A `.env` file](#a-env-file) | Running the command line again and again | A small text file |
| [Environment variables](#environment-variables) | One command, or a script | None |
| [A password manager](#a-password-manager) | Keys that are already in one | The manager's command-line tool |
| [From your paired phone](/help/phone-remote#accounts-from-the-phone) | Adding or changing an account away from the computer | Allow it for that phone once |

A paired phone you allowed to change accounts can send a key too: it goes to this computer over the phone remote's encrypted connection and is kept exactly like one pasted in the app. The phone never gets a key back.

Whichever you choose, the app holds keys in memory. It never writes them to a file, never shows them to the page, and sends each one only to the service it belongs to. They are saved, in your operating system's keychain, only if you tick Remember on this computer.

## Paste them in the app

Run `modelmover` (or `npx github:chrispmonkey/modelmover`). The browser opens, and each connect step asks for its key, says where to find it, and checks it. Unless you tick Remember on this computer, nothing is saved: when you stop the program, the keys are forgotten, and you paste them again next time.

Where you keep them in between is up to you: a password manager, your browser's saved passwords, or a note on a computer only you use. Don't keep them in a chat, an email or a shared document.

## Remember on this computer

Tick **Remember on this computer** under a connect step's key fields. Once the connection works (never before), the key is saved in:

| System | Where | Tool the app runs |
| --- | --- | --- |
| macOS | Your login Keychain, as "Model Mover" items | `/usr/bin/security` |
| Windows | Credential Manager, as "Model Mover/…" generic credentials | PowerShell, with the Windows credential functions |
| Linux | The Secret Service (GNOME Keyring, KWallet) | `secret-tool` (package `libsecret-tools`) |

The key goes to the tool on its standard input, never on its command line, so other programs on the computer can't see it in the process list. No shell is involved. If the tool is missing, the keychain is locked, or a key is too long for it (about 1,900 characters on macOS, 1,280 on Windows), the app says so in plain words and keeps the key in memory only.

Next time, the saved account is ready: its platform shows **Ready**, and the connect step can be left empty. The command line and the MCP server use saved keys too. Keys in environment variables (or `.env`) win over saved ones.

**Several accounts.** Each account is saved on its own (three Sketchfab accounts, two Dropboxes), with a name you can change. The account switchers in the header pick which one is the source and which the destination, and **Accounts** lists them all. On the command line and in the MCP server, a platform's only saved account is used as it is, its settings too (an S3 bucket, endpoint, region and prefix, a Drive or Dropbox folder, a Hugging Face repo…), so `--s3-bucket` and the like can be left out; an option you give wins. With several saved accounts for one platform, say which one with `--source-account` or `--destination-account`, by name or id:

```sh
modelmover keys list                                         # names and ids
modelmover migrate --from local --from-dir ~/models --to s3 --destination-account Studio --dry-run
```

(In the MCP server, the same two settings: `source-account` and `destination-account`; its `list_accounts` tool lists the saved accounts, never their keys.) Keys in the environment win over every saved account.

**Forgetting.** "Forget" next to a saved account, **Forget all saved keys** in Accounts, or:

```sh
modelmover keys list                     # the saved accounts: names and dates, never keys
modelmover keys rename <account-id> Studio    # the id, or the account's current name
modelmover keys forget <account-id>      # or its name, or a platform: all its saved accounts
modelmover keys forget-all
```

An account whose keys come from environment variables (or `.env`) shows **Env** and has no Forget: Model Mover didn't save it. To remove it, unset the variable (or take it out of `.env`) and start Model Mover again.

To turn it off for a run, use `--no-keychain`, or set `MODELMOVER_NO_KEYCHAIN=1`.

## A `.env` file

The command line reads a file named `.env` in the folder you run it from.

1. Copy `.env.example` to `.env`. On Windows, `copy .env.example .env`.
2. Fill in the keys for the platforms you use, and leave the rest empty:

   ```sh
   SKETCHFAB_API_TOKEN=abc123…
   LEPOLY_API_KEY=lp_…
   ```

   `.env.example` lists every variable, and [the CLI reference](/help/cli) says which platform each is for.

3. Make it readable only by you. On macOS and Linux: `chmod 600 .env`.

`.env` is plain text. Keep it out of shared or synced folders. This repository's `.gitignore` already leaves it out of git; if you copy it elsewhere, never commit it. Delete it, or empty it, when you're done.

## Environment variables

Set the keys for one command only, so they aren't stored anywhere:

```sh
SKETCHFAB_API_TOKEN=… LEPOLY_API_KEY=… modelmover migrate --from sketchfab --to lepoly --library my-assets
```

On Windows PowerShell:

```powershell
$env:SKETCHFAB_API_TOKEN="…"; $env:LEPOLY_API_KEY="…"; modelmover migrate --from sketchfab --to lepoly --library my-assets
```

A key typed on the command line can end up in your shell history. To avoid that in bash or zsh, start the line with a space (if `HISTCONTROL=ignorespace` or zsh's `HIST_IGNORE_SPACE` is on), or read the key without echoing it:

```sh
read -rs LEPOLY_API_KEY && export LEPOLY_API_KEY
```

The variables each platform needs are in [the CLI reference](/help/cli).

## A password manager

Most password managers can hand keys to a command without saving them in a file. The app reads them as ordinary environment variables, so any of these works:

**1Password** (`op`): keep a file of secret references. It holds no secrets, so it is safe to keep.

```sh
# .env.1password
SKETCHFAB_API_TOKEN="op://Private/Sketchfab API token/credential"
LEPOLY_API_KEY="op://Private/lepoly API key/credential"
```

```sh
op run --env-file=.env.1password -- modelmover
```

**Bitwarden Secrets Manager** (`bws`):

```sh
bws run -- modelmover
```

**Doppler**, **Infisical** and similar:

```sh
doppler run -- modelmover
infisical run -- modelmover
```

**macOS Keychain**: store a key once, then read it when needed:

```sh
security add-generic-password -a "$USER" -s lepoly-api-key -w      # asks for the key
LEPOLY_API_KEY="$(security find-generic-password -a "$USER" -s lepoly-api-key -w)" modelmover
```

**pass** (the standard Unix password manager):

```sh
LEPOLY_API_KEY="$(pass show lepoly/api-key)" modelmover
```

Keys passed this way also prefill the app's connect steps, so you don't paste them again.
