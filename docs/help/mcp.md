# Using Model Mover from an AI assistant (MCP)

Model Mover can run as an [MCP](https://modelcontextprotocol.io) server, so an assistant such as Claude, Cursor or VS Code's Copilot can list your models, plan a copy and run it for you. It is the same engine as the app and the command line: copies never delete or change anything on the source (unless you ask for the Beta `temporarily_downloadable`, which switches Sketchfab models' downloads on for a moment each, then back), and new models arrive as drafts, unpublished or private unless you ask otherwise.

## What the assistant can do

| Tool | What it does | Changes anything? |
| --- | --- | --- |
| `list_platforms` | Every platform, what it can be copied from and to, and whether its keys are set | No |
| `list_accounts` | The saved accounts (name, id, platform, who, whether the keychain or the environment holds the keys, and status). Never a key. `refresh: true` reads the keychain again | No |
| `list_models` | The models on one platform, in pages | No |
| `get_sketchfab_scene` | A Sketchfab model's 3D settings (camera, background, lights, effects, materials) in Model Mover's scene format, `modelmover/scene@1` | No |
| `plan_copy` | The practice run: what would be copied, skipped or refused, and what each field becomes | No |
| `start_copy` | Starts a copy in the background and returns a job id, or waits for it with progress (`wait_seconds`) | Yes: adds models to the destination. With `temporarily_downloadable: true` (Beta, off by default), also switches Sketchfab models' downloads on for a moment each, then back |
| `copy_status` | How a copy is going, with each failure and what to do about it | No |
| `stop_copy` | Stops a copy after the models on their way. Run it again later to carry on | No |
| `restore_downloads` | Switches back any Sketchfab model a copy left downloadable, and says which it couldn't | Yes: switches Sketchfab models back to not downloadable |

The server tells the assistant to run `plan_copy` and show you the result before calling `start_copy`. Most assistants also ask you before running a tool that changes something.

## Set it up

The desktop app doesn't include the MCP server: this needs [Node.js](https://nodejs.org) 22 or newer. The server is the command `modelmover mcp` (or `npx -y github:chrispmonkey/modelmover mcp` without installing).

**Claude Code**

```sh
claude mcp add modelmover -e LEPOLY_API_KEY=lp_… -e SKETCHFAB_API_TOKEN=… -- npx -y github:chrispmonkey/modelmover mcp
```

**Claude Desktop, Cursor, VS Code and others** take a JSON entry like this (Claude Desktop: Settings → Developer → Edit Config; Cursor: `~/.cursor/mcp.json`; VS Code: `.vscode/mcp.json`, under `"servers"` instead of `"mcpServers"`):

```json
{
  "mcpServers": {
    "modelmover": {
      "command": "npx",
      "args": ["-y", "github:chrispmonkey/modelmover", "mcp"],
      "env": {
        "LEPOLY_API_KEY": "lp_…",
        "SKETCHFAB_API_TOKEN": "…",
        "MODELMOVER_OUT": "/Users/you/modelmover-export"
      }
    }
  }
}
```

Add only the keys for the platforms you use. The variable for each platform is in [the CLI reference](/help/cli), and `list_platforms` shows which are missing.

## Keys

Keys reach the server through its environment, as on the command line, or from accounts saved with Remember on this computer (the environment wins; `--no-keychain` or `MODELMOVER_NO_KEYCHAIN=1` turns saved keys off). `list_platforms` says where each platform's keys came from (`keysFrom`: `env` or `keychain`, with the saved account's name). No tool takes a key, so keys never pass through the conversation, and if one ever turned up in a result it would be replaced by `[redacted]`.

A config file holds keys in plain text. To keep them in a password manager instead, make the password manager start the server. With 1Password:

```json
"command": "op",
"args": ["run", "--env-file=/Users/you/.config/modelmover/.env.1password", "--", "npx", "-y", "github:chrispmonkey/modelmover", "mcp"]
```

Bitwarden (`bws run --`), Doppler (`doppler run --`) and the others in [Keeping your keys](/help/keys) work the same way.

### Several accounts

`list_accounts` shows the saved accounts. A platform's only saved account is used as it is, with its settings (an S3 bucket, a Drive folder…). With several, the assistant names one, by name or id, in the settings `source-account` and `destination-account`, as `--source-account` and `--destination-account` do on the command line:

```json
{ "from": "sketchfab", "to": "local", "settings": { "source-account": "Studio", "to-dir": "~/studio-backup" } }
```

The environment wins over saved accounts, so a platform whose keys are in the server's `env` can't take a saved account.

An account saved in the app after the server started works without a restart: when a tool names one the server doesn't know yet (or a platform has no keys at all), it reads the keychain's list of accounts again and then that account's keys. `list_accounts` with `refresh: true` reads the list again too, to show accounts added, renamed or forgotten in the app. Either way the list is read at most once every 10 seconds, so a mistyped name can't keep the keychain busy. Keys put in the server's environment still need a restart.

**When the keychain is read.** Never when the assistant connects or lists the tools: only on the first tool call (saved keys), the first `list_accounts` (the list of accounts, which is then kept), and the cases above. On a Mac, the Keychain may ask once whether Model Mover (`security`) may read its items; choose **Always Allow** so it doesn't ask again. If the keychain is locked, missing or turned off, `list_accounts` says so and the environment's keys still work.

## Following a copy, and stopping it

`start_copy` answers at once with a job id, and `copy_status` follows it. To follow it in one call, give `start_copy` a `wait_seconds` (up to 3600): it answers when the copy is over or the time is up. If the assistant's call carries a progress token, the server sends progress as models arrive (`12 of 24: 11 copied, 1 already there, 0 failed`), at most four times a second; `copy_status` with `wait_seconds` does the same. Long reads (`list_models`, `plan_copy`) send a progress note each second.

Cancelling a call (most assistants have a stop button) is the same as `stop_copy` for a `start_copy` that is waiting: the models on their way finish or are left before anything is written for them, what arrived stays, and nothing is deleted. Cancelling a `copy_status` wait only stops waiting; the copy carries on. A cancelled call gets no answer, as MCP says.

Each tool declares the shape of what it returns (`outputSchema`), and returns it as structured content with the same JSON as text for older assistants. MCP's experimental *tasks* aren't offered: `start_copy` and `copy_status` already work that way.

## Sketchfab models with downloads off (Beta)

`plan_copy` and `start_copy` take `temporarily_downloadable` (a boolean, off by default). With it, `plan_copy` counts the models it would switch (`totals.temporary`) and changes nothing, and `start_copy` makes each one downloadable just before its download and switches it back right after, as the app does ([how it works](/help/faq#can-it-copy-models-sketchfab-wont-let-me-download)). The tool's description tells the assistant to say how many models and that anyone could download each one while it is switched before using it. `plan_copy` also returns `downloadWindow`: what it changes on the Sketchfab account (`disclosure`), the credits left against those it may use, the models that would stay "No download" for lack of credits and those that would be lent CC BY-NC-ND. `copy_status` has `downloadWindow` too: how many switched back, any left downloadable with the steps to switch each back by hand, how long each was open, and `changes`, the record kept in `sketchfab-changes.csv` (`record` is its path). Anything an earlier run left switched is switched back before the next copy, and when the server starts or closes it says so on stderr; `restore_downloads` does it on request.

## Records and starting again

The server keeps its record of what went where in the same place as the app and the command line (`~/Library/Application Support/Model Mover/records` on a Mac, `%APPDATA%\Model Mover\records` on Windows, `~/.local/state/modelmover/records` on Linux), so it skips what the app copied and the reverse; `MODELMOVER_OUT` (default `~/modelmover-export`) or `--out` is only where local copies go.

`list_models` with `to` (a destination) and `plan_copy` look at the destination too and give each model `copied`: `how` (`record`, `marked`, `exact` or `probable`), `destId`, `destName`, `destUrl` and, for a probable one, why. `plan_copy` leaves those out of the copy (action `skip`) and `start_copy` lists them in `leftOut`, unless `copy_again: true`. `plan_copy`'s `destinationCheck` says how many it looked at and found. Because of that record, a copy that stopped, or one run again, skips what already arrived. Only one copy runs at a time. If the assistant closes the server mid-copy, the models on their way finish and the rest wait for the next `start_copy`.

## Settings

Anything besides keys, such as a folder, a bucket, a repo or a lepoly library, goes in the tool's `settings`, named as on the command line without `--`: `{"to-dir": "~/backup"}`, `{"hf-repo": "you/3d-models"}`, `{"library": "imports"}`. The assistant sees the full list in each tool's description.

## A model's Sketchfab look

`get_sketchfab_scene` reads the settings a model was given in Sketchfab's 3D editor and returns them as a `modelmover/scene@1` scene ([the format](https://github.com/chrispmonkey/modelmover/blob/main/docs/viewer-scene.md)), the same look the app's viewer shows when comparing a Sketchfab original with its copy. It only reads. Sketchfab doesn't document where these settings come from, so a model can come back with `scene: null` and a reason. Copies don't carry these settings.

## Example

> Copy my Thingiverse things into a private Hugging Face dataset repo called me/prints, but show me first.

The assistant calls `list_platforms` to check both have keys, then `plan_copy` with `from: thingiverse`, `to: huggingface` and `settings: {"hf-repo": "me/prints"}`. It shows you what would move, and after you agree, calls `start_copy` and follows it with `copy_status` until it's done.
