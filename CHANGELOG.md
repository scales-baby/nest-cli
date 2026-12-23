# Changelog

## 1.2.0 (2026-12-24)

### Added

- `nest handoff` writes the two prompts that move a task between Claude, Cursor, Codex and ChatGPT: one saves it to Nest, the other picks it up in a new chat. It works offline and needs no key.
  - `--from`, `--to`, `--project` and `--task` fill in the prompts. With none of them, it asks when run in a terminal.
  - `nest handoff save` and `nest handoff resume` print one prompt alone. `--copy` puts it on the clipboard.
  - Under the prompts is how to check for Nest in each app and add it.
  - ChatGPT cannot sign in to Nest yet, so its prompts work by copy and paste.
- The README links to Nest in the official MCP Registry and on Glama.
- This changelog.

## 1.1.0 (2026-12-23)

### Added

- `nest init` adds the Nest MCP server to Claude Desktop, Cursor, Codex or VS Code.
- `nest doctor` checks this computer, Nest and your key.

### Changed

- `nest login` describes the quicker way to get a key.

## 1.0.0 (2026-12-23)

First release: `nest morning`, `nest focus`, `nest add`, `nest promise` and `nest done`, with `--json` on every command.
