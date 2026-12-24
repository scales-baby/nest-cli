# nest-cli

[![Release](https://img.shields.io/github/v/release/scales-baby/nest-cli)](https://github.com/scales-baby/nest-cli/releases/latest)
[![CI](https://github.com/scales-baby/nest-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/scales-baby/nest-cli/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Zero runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-brightgreen)

Your [Nest](https://nest.scales.baby) morning brief, focus timer and promises in the terminal.

```sh
npm install -g --allow-remote=all https://github.com/scales-baby/nest-cli/releases/download/v1.2.1/nest-cli-1.2.1.tgz
nest login
nest morning
```

```
In focus
  18 min left  Ship the pricing page

Goals this week
  4f1a07  27 Dec  Ship the pricing page

Promises you owe
  4f1a0b  today  Send Alex deck (Alex)
  4f1a0c         Intro for Lee

Due
  4f1a09  overdue, 21 Dec  Renew the domain
  4f1a0a  today            Book flights
```

It is not on npm yet, so it installs from the GitHub release. npm 12 blocks installs from a URL with `EALLOWREMOTE` unless you pass `--allow-remote=all`. The flag applies to that one command, and npm 10 and 11 accept it too.

It reads and writes the same goals, promises and timer as the Nest website and [Nest in Claude](https://nest.scales.baby/docs/). Start a timer here, ask Claude how long is left, finish it on your phone.

You need Node 22 or later and a free Nest account.

- **In Claude.** Nest is live in the [Claude Connectors Directory](https://claude.ai/directory/52647823-0043-4629-8426-de3eb1c471d4) as a [Community connector](https://claude.com/docs/connectors/verification).
- **Between AI apps.** [`nest handoff`](#hand-a-task-to-another-app) (v1.2.1) moves a task between Claude, Cursor, Codex and ChatGPT.
- **On the web.** [Nest](https://nest.scales.baby), the [setup guide](https://nest.scales.baby/docs/) and our [test of 30 remote MCP servers](https://nest.scales.baby/mcp-leaderboard/).

That test is a snapshot from 23 and 24 December 2026, and Nest is one of the 30. Each row links to a live re-test in our web checker, which scores a different list of checks. On 24 December, 21 of the 30 came back ready from `--directory-check` in [mcp-connector-certifier](https://github.com/scales-baby/mcp-connector-certifier). That check is ours, and a server does not need to pass it to be listed in Claude's directory.

## Commands

| Command | What it does |
| --- | --- |
| `nest morning` | Goals, promises, tasks due and the running timer |
| `nest add "Renew the domain" --due 2027-01-15` | Add a task |
| `nest add "Ship the pricing page" --goal` | Add a goal for this week |
| `nest promise "Send Alex deck"` | Log something you owe someone. Same as `nest add --promise` |
| `nest focus 25m` | Start a timer on your first goal this week |
| `nest focus start 45 4f1a0b` | Start 45 minutes on a task you choose |
| `nest focus status` | Time left |
| `nest focus done` | End the timer and complete the task |
| `nest focus stop` | End the timer and leave the task open |
| `nest done 4f1a0a` | Complete a task |
| `nest done` | Complete the task in focus |
| `nest logout` | Delete the saved key |
| `nest init --client cursor` | Add Nest to an AI app. See [Connect an AI app](#connect-an-ai-app) |
| `nest doctor` | Check this computer, Nest and your key. See [Check your setup](#check-your-setup) |
| `nest handoff --from claude --to cursor` | Write the prompts that move a task to another AI app. See [Hand a task to another app](#hand-a-task-to-another-app) |

The six characters before each task are the end of its ID. Commands accept those or the full ID.

- With no goal, `nest focus 25m` picks a promise that is due, then a task that is due. It tells you which one it picked.
- Starting a timer on another task stops the first one. Without a task ID, a running timer is never replaced.
- Times can be `25`, `25m`, `1h` or `1h30m`, up to 12 hours. `0` runs a stopwatch.
- Completing a repeating task moves it to its next date.

## Connect

1. In Nest, open [**Settings -> Connected AI -> Connect your AI**](https://nest.scales.baby/settings/?connect=ai) and choose **Command line (nest-cli)**.
2. Press **Create key**, then **Copy key**. Nest shows the key once.
3. Run `nest login` and paste the key when it asks.

`nest login` never shows the key. It checks it with Nest, then saves it.

The key opens your tasks only, not your contacts. For a key that can only read, open **Advanced** and tick **Read-only access** before you press Create key.

Each computer can have its own key. If you lose one, make another the same way. To switch one off, press **Disconnect** next to it under Settings, Connected AI.

On a server or in CI, set `NEST_API_KEY` instead. It wins over the saved key and is never written to disk. You can also pipe a key in: `nest login < key.txt`.

Reading needs the `tasks:read` permission and changes need `tasks:write`. The Command line key has both, or only the first if it is read-only. The name of the person linked to a task is shown only with a key that also has `crm:read.full`, such as one made under **Other**.

## Connect an AI app

`nest init` adds the Nest MCP server to an AI app's settings file. The app then signs in to Nest in your browser, so you do not need a key or `nest login` for this.

```sh
nest init --client cursor --dry-run
nest init --client cursor
```

The first command shows the change and writes nothing. The second makes it.

| `--client` | File it changes | To sign in |
| --- | --- | --- |
| `claude-desktop` | `claude_desktop_config.json` in `~/Library/Application Support/Claude`, `%APPDATA%\Claude` or `~/.config/Claude` | Quit Claude Desktop and open it again |
| `cursor` | `~/.cursor/mcp.json` | Cursor's MCP settings |
| `codex` | `~/.codex/config.toml`, or under `$CODEX_HOME` | `codex mcp login nest` |
| `vscode` | `~/.copilot/mcp-config.json`, or under `$COPILOT_HOME` | **Chat: Open Customizations**, then MCP Servers |

- Your other servers, settings and comments stay as they are. The old file is copied first, to a name like `mcp.json.20261223T090000000Z.bak` next to it.
- The change it prints shows only what is added. Everything already in the file shows as `[hidden]`, because these files often hold keys.
- If the file is damaged, nothing is changed. It tells you the line, and where the last backup is if there is one.
- Running it again does nothing if Nest is already there.
- `--config-path <file>` uses another file, such as a project's `.cursor/mcp.json`.
- For VS Code, a file called `mcp.json` gets the older layout that VS Code uses in `.vscode` and in profiles.

Claude Desktop's file only takes programs that run on your computer, so that entry uses [`mcp-remote`](https://www.npmjs.com/package/mcp-remote), a separate open source package, at a fixed version. To connect Claude without it, and to use Nest in Claude on the web and your phone too, [add Nest as a connector](https://nest.scales.baby/docs/) instead.

Nest accepts the published sign-in addresses of Claude, Cursor, ChatGPT and Raycast. For Raycast that covers signing in only: `nest handoff` does not support it. Sign-in from Cursor and ChatGPT is new, so once you have connected one, ask it to search your Nest tasks before you rely on it.

To add Nest to ChatGPT, open [Plugins](https://chatgpt.com/plugins) on the web, press **+**, then **Add custom MCP server**. Enter `https://nest.scales.baby/mcp`, choose **OAuth** and install the plugin it creates. In a chat, type `@` to pick it. Your plan or workspace may not allow custom servers.

Nest is live in the [Claude Connectors Directory](https://claude.ai/directory/52647823-0043-4629-8426-de3eb1c471d4) as a Community connector. It is also listed in the [official MCP Registry](https://registry.modelcontextprotocol.io/v0/servers?search=io.github.scales-baby/nest) as `io.github.scales-baby/nest`, and on [Glama](https://glama.ai/mcp/connectors/io.github.scales-baby/nest).

## Check your setup

```sh
nest doctor
```

```
  pass  Node 24.12.0
  pass  npm 12.1.0
  pass  Sign-in details: https://nest.scales.baby/.well-known/oauth-protected-resource
  pass  MCP server: https://nest.scales.baby/mcp
  warn  No Nest key on this computer. AI apps do not need one, but nest morning and the other commands do.
        Fix: nest login

1 thing to look at.
```

It changes nothing. If you have a key, it also checks that Nest accepts it, and never shows any part of it. It works offline, and gives up on each check after 5 seconds. The exit code is 0 whatever it finds, so in a script read `healthy` and `checks` from `nest doctor --json`.

## Hand a task to another app

Halfway through something in Claude, and want to finish it in Cursor?

```sh
nest handoff --from claude --to cursor --task "finish oauth refactor"
```

It works between Claude, Cursor, Codex and ChatGPT, in any direction, and prints two prompts:

1. **For the app you are leaving.** It starts "Save current decisions, open files, and next step to Nest under project shop."
2. **For a new chat in the next app.** It starts "Load my latest Nest handoff for shop and continue from the next step."

The first app saves one task in Nest called `Handoff [shop]` and the next step, with the rest in its notes. The second app finds that task and carries on. It shows up in Nest with your other tasks.

Each project has one handoff, so handing over again replaces the last one. To keep two at once, give each its own name, such as `--project shop-billing`.

Both apps need Nest, signed in to the same account and allowed to make changes. Under the prompts is how to check for Nest in each app and add it.

| Option | What it does |
| --- | --- |
| `--from`, `--to` | `claude` (Claude Code and Claude Desktop), `cursor`, `codex` or `chatgpt` |
| `--project shop` | The name both apps look for. Without it, the name of your repository's folder |
| `--task "..."` | What you are working on, in a few words |
| `--copy` | Copy the first prompt |

- `nest handoff` alone asks for the apps, project and task. In a script it does not ask, and goes from Claude to Cursor.
- `nest handoff save` and `nest handoff resume` print one prompt and nothing else, so you can pipe it, or copy it with `--copy`. They do not ask, so give both the same `--from`, `--to` and `--project`.
- The command works offline and needs no key. It sends nothing, and reads nothing from your project except the folder's name. The AI app does the saving.
- The prompt asks the app to leave out passwords, keys and file contents. Read what it saved, because Nest and the next app can read it too. This is also true on an encrypted account, where tasks added by an AI app are saved as shared.

**ChatGPT** gets the same prompts as the others, because Nest now accepts its sign-in address. [Add Nest to it](#connect-an-ai-app) first. If yours cannot add Nest, ask it to write the handoff as text, and paste that into the other app.

## Use it in scripts

Every command takes `--json` and prints one JSON object:

```sh
nest focus status --json
```

```json
{
  "ok": true,
  "focus": {
    "id": "6949c2e85d0f3a7b1c4f1b20",
    "taskId": "6949b1c05d0f3a7b1c4f1a07",
    "title": "Ship the pricing page",
    "startedAt": "2026-12-23T09:00:00.000Z",
    "targetMinutes": 25,
    "elapsedMinutes": 7,
    "remainingMinutes": 18,
    "endsAt": "2026-12-23T09:25:00.000Z"
  }
}
```

`focus` is `null` when nothing is running. When something goes wrong you get `{"ok": false, "error": {"code": "...", "message": "..."}}`, also on standard output.

| Exit code | Meaning |
| --- | --- |
| 0 | It worked |
| 1 | Nest could not do it, or could not be reached |
| 2 | The command was not written correctly |
| 3 | Not connected, or the key was refused or lacks a permission |

**tmux**, with [jq](https://jqlang.org):

```tmux
set -g status-interval 30
set -g status-right '#(nest focus status --json | jq -r "if .focus then \"\(.focus.remainingMinutes // .focus.elapsedMinutes)m \(.focus.title // \"Focus\" | gsub(\"#\"; \"\"))\" else \"\" end")'
```

**Raycast**, as a [script command](https://github.com/raycast/script-commands):

```sh
#!/bin/bash
# @raycast.schemaVersion 1
# @raycast.title Nest Promise
# @raycast.mode compact
# @raycast.argument1 { "type": "text", "placeholder": "What did you promise?" }
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
nest promise -- "$1"
```

**Alfred**: use the same last two lines in a Run Script action, with `{query}` passed as `$1`.

**Every promise that is due**:

```sh
nest morning --json | jq -r '.promises[] | select(.when == "overdue" or .when == "today") | .title'
```

## Encrypted accounts

If you turned on encryption in Nest, only your unlocked devices can read your tasks. This tool never asks for your encryption password, so:

- Private titles show as `(encrypted)`. Items you share in Nest as Working show in full.
- `nest add` and `nest promise` are refused, and nothing is saved.
- The timer and `nest done` work as usual.

## Your key

- It is saved in `~/.config/nest-cli/config.json`, or under `$XDG_CONFIG_HOME` if you set it. On macOS and Linux only your user can read the file. On Windows it is in `%APPDATA%\nest-cli`.
- It is sent only to Nest over HTTPS, and redirects are not followed.
- It is never printed, and `nest login` will not take it as an argument, because shells save those.
- `nest init` does not read it or copy it into an AI app.
- There is no telemetry.
- `nest logout` deletes the file. To switch the key off, disconnect it in Nest under Settings, Connected AI.

## If you use NestJS

The NestJS command line tool is also called `nest`. npm will refuse to install this one over it. Put this one in its own folder and give it another name:

```sh
npm install -g --prefix ~/.nest-cli --allow-remote=all https://github.com/scales-baby/nest-cli/releases/download/v1.2.1/nest-cli-1.2.1.tgz
alias nst=~/.nest-cli/bin/nest
```

This project has nothing to do with NestJS or with Google Nest devices.

## Work on it

```sh
git clone https://github.com/scales-baby/nest-cli
cd nest-cli
npm ci
npm test
```

The tests run the built command against a local stand-in for the Nest API. Set `NEST_API_URL` to use another server. It must be HTTPS unless it is on your own machine.

## License

[MIT](LICENSE)
