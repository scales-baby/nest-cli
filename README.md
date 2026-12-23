# nest-cli

[![Release](https://img.shields.io/github/v/release/scales-baby/nest-cli)](https://github.com/scales-baby/nest-cli/releases/latest)
[![CI](https://github.com/scales-baby/nest-cli/actions/workflows/ci.yml/badge.svg)](https://github.com/scales-baby/nest-cli/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
![Zero runtime dependencies](https://img.shields.io/badge/runtime_dependencies-0-brightgreen)

Your [Nest](https://nest.scales.baby) morning brief, focus timer and promises in the terminal.

```sh
npm install -g https://github.com/scales-baby/nest-cli/releases/download/v1.0.0/nest-cli-1.0.0.tgz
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

It reads and writes the same goals, promises and timer as the Nest website and [Nest in Claude](https://nest.scales.baby/docs/). Start a timer here, ask Claude how long is left, finish it on your phone.

You need Node 22 or later and a free Nest account.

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

The six characters before each task are the end of its ID. Commands accept those or the full ID.

- With no goal, `nest focus 25m` picks a promise that is due, then a task that is due. It tells you which one it picked.
- Starting a timer on another task stops the first one. Without a task ID, a running timer is never replaced.
- Times can be `25`, `25m`, `1h` or `1h30m`, up to 12 hours. `0` runs a stopwatch.
- Completing a repeating task moves it to its next date.

## Connect

`nest login` shows you where to get a key, asks for it without showing it, checks it with Nest and saves it.

To get one, open [Settings, Connect your AI](https://nest.scales.baby/settings/?connect=ai) in Nest, choose **Other**, then **App cannot sign in?** and **Use a connection code**. Press **Connect Other**, **Copy setup**, then **Copy code**. That code is your API key. For a key that can only read, open **Advanced** and tick **Read-only access** before you press Connect Other.

If Other says **Ready to use**, you already made a key there, and Nest does not show it again. Use the same key on every computer. To get a new one, for example with more access, press **Disconnect** first. That switches the old key off everywhere.

On a server or in CI, set `NEST_API_KEY` instead. It wins over the saved key and is never written to disk. You can also pipe a key in: `nest login < key.txt`.

Reading needs the `tasks:read` permission and changes need `tasks:write`. With `crm:read.full`, the name of the person linked to a task is shown too.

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
- Nest may ask you to add an encryption password before it gives you a key. This tool still never asks for it.

## Your key

- It is saved in `~/.config/nest-cli/config.json`, or under `$XDG_CONFIG_HOME` if you set it. On macOS and Linux only your user can read the file. On Windows it is in `%APPDATA%\nest-cli`.
- It is sent only to Nest over HTTPS, and redirects are not followed.
- It is never printed, and `nest login` will not take it as an argument, because shells save those.
- There is no telemetry.
- `nest logout` deletes the file. To switch the key off, disconnect it in Nest under Settings, Connected AI.

## If you use NestJS

The NestJS command line tool is also called `nest`. npm will refuse to install this one over it. Put this one in its own folder and give it another name:

```sh
npm install -g --prefix ~/.nest-cli https://github.com/scales-baby/nest-cli/releases/download/v1.0.0/nest-cli-1.0.0.tgz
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
