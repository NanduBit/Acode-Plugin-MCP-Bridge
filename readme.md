# MCP Bridge for Acode

MCP bridge from your Acode project to AI agents like Claude — letting agents read/edit files, manage open editor tabs, run Acode commands, execute shell commands via Executor, manage background processes, and control Acode Terminal tabs.

## Architecture

```
AI Agent (Claude Code / Claude Desktop / Cursor / OpenCode)
   │  MCP JSON-RPC 2.0 (stdio or Streamable HTTP POST /mcp)
   ▼
mcp-server/index.mjs   (zero-dependency Node.js server)
   │  WebSocket (ws://<host>:<port>/acode, optional Bearer/query token)
   ▼
Acode Plugin (com.nandubit.acode.mcpbridge)
   ├── Workspace & Files   (acode fs, FileIndex, openFolder)
   ├── Live Editor & UI    (editorManager, commands, toast/alert)
   └── Shell & Terminal    (Executor, Terminal API)
```

## Details

- **Plugin ID:** `com.nandubit.acode.mcpbridge`
- **Minimum Acode version code:** `290`
- **Companion server:** `mcp-server/index.mjs` (Node.js built-ins only — zero extra npm packages needed)
- **Repository:** [NanduBit/Acode-Plugin-MCP-Bridge](https://github.com/NanduBit/Acode-Plugin-MCP-Bridge)

## Quick Start

### 1. Build & install the Acode plugin

```sh
npm install
npm run build   # typecheck, bundle dist/main.js, write plugin.zip
```

Install `plugin.zip` in Acode via **Settings → Plugins → + → Local** (or use `npm run dev` and install remotely from `http://<your-ip>:3000/plugin.zip`).

### 2. Connect an AI agent

#### Claude Code (stdio)

```sh
claude mcp add acode-mcp-bridge -- node /absolute/path/to/Acode-Plugin-MCP-Bridge/mcp-server/index.mjs
```

#### Claude Desktop / `.mcp.json` (stdio)

```json
{
  "mcpServers": {
    "acode-mcp-bridge": {
      "command": "node",
      "args": ["/absolute/path/to/Acode-Plugin-MCP-Bridge/mcp-server/index.mjs"],
      "env": {
        "MCP_BRIDGE_PORT": "8765"
      }
    }
  }
}
```

#### Streamable HTTP mode (`POST /mcp`)

```sh
node mcp-server/index.mjs --http --host 0.0.0.0 --port 8765 --token my-secret
```

- MCP endpoint: `http://<host>:8765/mcp` (`Authorization: Bearer my-secret`)
- Health/status endpoint: `http://<host>:8765/health`
- Acode WebSocket endpoint: `ws://<host>:8765/acode`

### 3. Connect from Acode

1. Open the **MCP Bridge** icon in Acode's sidebar (or run `MCP Bridge: Connect` from Command Palette).
2. Set the **Bridge WebSocket URL**:
   - **Same device (Termux / Alpine):** `ws://127.0.0.1:8765/acode`
   - **PC over USB:** Run `adb reverse tcp:8765 tcp:8765`, then use `ws://127.0.0.1:8765/acode`
   - **PC over Wi-Fi/LAN:** Start the server with `--host 0.0.0.0 --token <secret>` and use `ws://<pc-lan-ip>:8765/acode`
3. Tap **Connect**. The sidebar shows live status, environment capabilities, and recent tool calls.

## Available MCP Tools (31)

### Workspace & Files
| Tool | Description |
| --- | --- |
| `workspace_info` | List open folders, tabs, active file, and Executor/Terminal/FileIndex capabilities |
| `list_directory` | List files/directories (supports `recursive`, `maxDepth`, `includeHidden`) |
| `read_file` | Read file content (prefers live unsaved editor buffer; supports `startLine`/`endLine`) |
| `write_file` | Create or overwrite a file, auto-create parent folders, sync open tab |
| `edit_file` | Exact find-and-replace (`oldText` → `newText`) or line-range edit, sync open tab |
| `delete_path` | Delete a file or directory |
| `move_path` | Move or rename a file or directory |
| `copy_path` | Copy a file or directory |
| `create_directory` | Create directories recursively |
| `stat_path` | Check existence and metadata (type, size, modifiedDate, permissions) |
| `search_files` | Search text or regex across workspace (native `FileIndex` with `fs` fallback) |
| `find_files` | Find files by name substring or glob pattern |

### Editor, Commands & UI
| Tool | Description |
| --- | --- |
| `get_open_files` | List all open editor tabs |
| `get_active_editor` | Active file content, cursor position, selection, and language mode |
| `open_file` | Open/focus a file and optionally jump to `line`/`column` |
| `save_file` | Save active file, specific file, or all unsaved files |
| `close_file` | Close an open tab |
| `editor_insert` | Insert text at cursor or replace entire active buffer |
| `goto_line` | Move active editor cursor to line/column |
| `list_acode_commands` | List registered Acode palette commands |
| `run_acode_command` | Execute a registered Acode command |
| `show_notification` | Display a toast or alert dialog in Acode |

### Shell, Processes & Terminal
| Tool | Description |
| --- | --- |
| `run_command` | Run a shell command via `Executor` (Alpine or Android shell) with timeout and exit code |
| `start_process` | Start a long-running background process (dev server, watcher, build) |
| `process_output` | Read incremental or tailed output and status of a managed process |
| `process_write` | Send stdin to a running background process |
| `process_stop` | Stop a running background process |
| `process_list` | List managed background processes |
| `terminal_list` | List open visual Acode Terminal tabs |
| `terminal_open` | Open a visual Acode Terminal tab and optionally run a command |
| `terminal_write` | Write text or run a command in an existing Terminal tab |

## Settings & Security

Configure in **Settings → Plugins → MCP Bridge** or quickly toggle in the sidebar:

- **Bridge WebSocket URL** — defaults to `ws://127.0.0.1:8765/acode`
- **Auth Token** — optional shared secret verified in constant time (recommended when binding `--host 0.0.0.0`)
- **Auto-connect / Auto-reconnect** — reconnect automatically with backoff
- **Allow shell & process execution** — disable to limit agents to file/editor tools only
- **Confirm delete / shell** — prompt before deleting files or executing commands
- **Command backend** — `auto` (Alpine if installed), `alpine`, or `android`

## Development

```sh
npm install
npm run dev              # watch, serve on :3000, rebuild plugin.zip
npm run typecheck        # tsc --noEmit
npm run build            # typecheck, bundle, write plugin.zip
npm test                 # run end-to-end MCP bridge tests
npm run mcp-server       # start companion server (stdio + WebSocket)
npm run mcp-server:http  # start companion server (Streamable HTTP + WebSocket)
```

## Changelog

See [changelogs.md](changelogs.md) for the release history.

## License

This project is licensed under the MIT License. See the [`LICENSE`](LICENSE) file.

## Author

- Maintained by [@NanduBit](https://github.com/NanduBit)
- **Email:** nandufrlol@gmail.com
