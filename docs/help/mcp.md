# Using Model Mover from an AI assistant (MCP)

Model Mover can run as an [MCP](https://modelcontextprotocol.io) server, so an assistant such as Claude, Cursor or VS Code's Copilot can list your models, plan a copy and run it for you. It is the same engine as the app and the command line: copies never delete or change anything on the source, and new models arrive as drafts, unpublished or private unless you ask otherwise.

## What the assistant can do

| Tool | What it does | Changes anything? |
| --- | --- | --- |
| `list_platforms` | Every platform, what it can be copied from and to, and whether its keys are set | No |
| `list_models` | The models on one platform, in pages | No |
| `plan_copy` | The practice run: what would be copied, skipped or refused, and what each field becomes | No |
| `start_copy` | Starts a copy in the background and returns a job id | Yes: adds models to the destination |
| `copy_status` | How a copy is going, with each failure and what to do about it | No |
| `stop_copy` | Stops a copy after the models on their way. Run it again later to carry on | No |

The server tells the assistant to run `plan_copy` and show you the result before calling `start_copy`. Most assistants also ask you before running a tool that changes something.

## Set it up

You need [Node.js](https://nodejs.org) 20.6 or newer. The server is the command `modelmover mcp` (or `npx -y github:chrispmonkey/modelmover mcp` without installing).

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

Keys reach the server only through its environment, as on the command line. No tool takes a key, so keys never pass through the conversation, and if one ever turned up in a result it would be replaced by `[redacted]`.

A config file holds keys in plain text. To keep them in a password manager instead, make the password manager start the server. With 1Password:

```json
"command": "op",
"args": ["run", "--env-file=/Users/you/.config/modelmover/.env.1password", "--", "npx", "-y", "github:chrispmonkey/modelmover", "mcp"]
```

Bitwarden (`bws run --`), Doppler (`doppler run --`) and the others in [Keeping your keys](/help/keys) work the same way.

## Records and starting again

The server keeps its record of what went where in `MODELMOVER_OUT` (default `~/modelmover-export`), or the folder given with `--out`. Because of that record, a copy that stopped, or one run again, skips what already arrived. Only one copy runs at a time. If the assistant closes the server mid-copy, the models on their way finish and the rest wait for the next `start_copy`.

## Settings

Anything besides keys, such as a folder, a bucket, a repo or a Lepoly library, goes in the tool's `settings`, named as on the command line without `--`: `{"to-dir": "~/backup"}`, `{"hf-repo": "you/3d-models"}`, `{"library": "imports"}`. The assistant sees the full list in each tool's description.

## Example

> Copy my Thingiverse things into a private Hugging Face dataset repo called me/prints, but show me first.

The assistant calls `list_platforms` to check both have keys, then `plan_copy` with `from: thingiverse`, `to: huggingface` and `settings: {"hf-repo": "me/prints"}`. It shows you what would move, and after you agree, calls `start_copy` and follows it with `copy_status` until it's done.
