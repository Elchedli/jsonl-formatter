# JSONL Formatter

Format, pretty-print, and validate **JSONL** (JSON Lines, `.jsonl`) and **NDJSON** (`.ndjson`) files in VS Code.

## Features

- **Language support** — `.jsonl` and `.ndjson` files are registered under the `jsonl` language, so formatting and diagnostics activate automatically.
- **Pretty-Print** — every valid JSON record is indented with your configured tab size, and records are separated by a blank line:

  ```json
  {
    "id": 1,
    "name": "ada"
  }

  {
    "id": 2,
    "name": "grace"
  }
  ```

- **Compact** — every valid record is re-serialized to a single line, producing valid JSONL/NDJSON:

  ```json
  {"id":1,"name":"ada"}
  {"id":2,"name":"grace"}
  ```

  Compact also collapses already pretty-printed multi-line records back to one line each.

- **Native formatting** — Format Document (`Shift+Alt+F`) and Format Selection use the `jsonlFormatter.mode` setting.
- **Syntax error highlighting** — each record is parsed independently, so one broken line never hides errors on the rest of the file. Errors are mapped to the exact line/column and shown in the editor and the Problems panel. Validation runs on open, ~200 ms after edits, and diagnostics clear when the file is closed.
- **Safe on invalid input** — empty/whitespace-only lines are skipped; invalid lines and multi-line blocks are left untouched (and reported by diagnostics) instead of being corrupted.

## Commands

| Command | Description |
| --- | --- |
| `JSONL: Pretty-Print` (`jsonl-formatter.prettyPrint`) | Pretty-print the active JSONL/NDJSON file. |
| `JSONL: Compact (One Line per Record)` (`jsonl-formatter.compact`) | Re-serialize the active file to one record per line. |

Both commands are also available in the editor context menu for JSONL/NDJSON files.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `jsonlFormatter.tabSize` | `2` | Spaces per indentation level when pretty-printing (1–16). |
| `jsonlFormatter.mode` | `"pretty"` | Default mode used by Format Document / Format Selection: `"pretty"` or `"compact"`. |

## Development

```bash
pnpm install
pnpm run compile   # type-check, lint, and bundle with esbuild into dist/extension.js
pnpm run watch     # rebuild on change
pnpm test          # run VS Code extension tests
```

The extension has zero external runtime dependencies; only `vscode` is external in the esbuild bundle.
