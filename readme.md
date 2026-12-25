<div align="center">

<img src="icon.png" alt="Logo" width="80">


# MCP Bridge for Acode

[![Version](https://img.shields.io/github/v/release/NanduBit/Acode-Plugin-MCP-Bridge)](https://github.com/NanduBit/Acode-Plugin-MCP-Bridge/releases)
[![License](https://img.shields.io/github/license/NanduBit/Acode-Plugin-MCP-Bridge)](LICENSE)
[![Built with Acode](https://img.shields.io/badge/Built_with-Acode-orange?style=flat)](https://acode.app)
[![MCP](https://img.shields.io/badge/Protocol-MCP-black?style=flat)](https://modelcontextprotocol.io)

**An MCP server inside the Acode editor, so AI agents can work directly in your projects.**

[Screenshots](#screenshots) &bull; [Features](#features) &bull; [Requirements](#requirements) &bull; [Installation](#installation) &bull; [Connect](#connect-your-agent) &bull; [Tunnel](#public-tunnel) &bull; [Settings](#settings) &bull; [Security](#security) &bull; [Contributing](#contributing)

<img src="https://count.getloli.com/@git-acode-mcpbridge-nandubit?theme=moebooru&padding=5&offset=0&align=top&scale=1&pixelated=1&darkmode=auto" alt="View Counter" width="100">

</div>


> [!IMPORTANT]
> The server has **no authentication**. Anyone who can reach the endpoint can read, change and delete your files, and run shell commands (allowed by default). Never share your tunnel URL, and stop the tunnel when you are done.

> [!TIP]
> MCP server doesnt allow AI's to execute shell commands by default, you have to enable that in plugin settings.

> [!TIP]
> This plugin was made to work with any AI. I recommend using claude to start out. See [How to add custom MCP to claude](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp) or visit [Screenshot](#screenshot) for claude app setup. You can directly make AI do work on your acode project inside the chat.

## Screenshots

<details>
<summary><b>&#128248; View Screenshots</b></summary>

<img src="https://i.ibb.co/pvHRGWDX/Screenshot-20261225-182854-Acode.jpg" alt="MCP Bridge screenshot 1">


</details>
<br>
<details>
<summary><b>&#128248; View Claude App Setup</b></summary>

<a href="https://ibb.co/wNVQwnxG"><img src="https://i.ibb.co/7JPpR36M/Screenshot-20261226-000621-Claude.jpg" alt="Screenshot-20261226-000621-Claude" border="0"></a>
<a href="https://ibb.co/ZpKBm9dc"><img src="https://i.ibb.co/5gvrFZTs/Screenshot-20261226-000606-Claude.jpg" alt="Screenshot-20261226-000606-Claude" border="0"></a>
<a href="https://ibb.co/49PsMC5"><img src="https://i.ibb.co/d1Gb6Xz/Screenshot-20261226-000540-Claude.jpg" alt="Screenshot-20261226-000540-Claude" border="0"></a>
<a href="https://ibb.co/1f66N324"><img src="https://i.ibb.co/KjwwgYy8/Screenshot-20261226-000528-Claude.jpg" alt="Screenshot-20261226-000528-Claude" border="0"></a>
<a href="https://ibb.co/tT9szfnk"><img src="https://i.ibb.co/nNFcB24Z/Screenshot-20261226-000453-Claude.jpg" alt="Screenshot-20261226-000453-Claude" border="0"></a>
<a href="https://ibb.co/m5PWMPx6"><img src="https://i.ibb.co/8gQZSQh6/Screenshot-20261226-000502-Claude.jpg" alt="Screenshot-20261226-000502-Claude" border="0"></a>
<a href="https://ibb.co/YF71tL6D"><img src="https://i.ibb.co/C35YnHqJ/Screenshot-20261226-000431-Claude.jpg" alt="Screenshot-20261226-000431-Claude" border="0"></a>

</details>

## Features

- **31 MCP tools** for files, search, the editor, shell, processes and terminals
- **Runs inside Acode**, with no companion Node.js server
- **One-tap public URL** through an SSH tunnel
- **Automatic reconnect** when a free tunnel expires or the network drops
- **Sidebar panel** with server controls, activity log and copy-ready client config
- **Command Palette** commands for the server and tunnel

## Requirements

- Acode app version code 290 or newer (`minVersionCode` in `plugin.json`)
- Node.js and npm, only if you build the plugin yourself
- An internet connection for the public tunnel

## Installation

1. Get `plugin.zip`, or build it:

   ```sh
   git clone https://github.com/NanduBit/Acode-Plugin-MCP-Bridge.git
   cd Acode-Plugin-MCP-Bridge
   npm install
   npm run build
   ```

2. Open **Settings** in Acode
3. Select **Plugins**
4. Tap **+** and choose **Local**
5. Select the `plugin.zip` file
6. Restart Acode

## Connect your agent

Open a project folder in Acode. The server starts automatically at `http://127.0.0.1:8080/mcp` (health check: `/health`).

**Claude Code** (same device):

```sh
claude mcp add --transport http acode-mcp-bridge http://127.0.0.1:8080/mcp
```

**`.mcp.json` and other Streamable HTTP clients:**

```json
{
  "mcpServers": {
    "acode-mcp-bridge": {
      "type": "http",
      "url": "http://127.0.0.1:8080/mcp"
    }
  }
}
```

**Claude web or mobile app:** start the [public tunnel](#public-tunnel) and add the public `/mcp` URL as a custom connector.

**Agent on a PC:** forward the port, then use the same local URL.

```sh
# USB debugging (run on the PC)
adb forward tcp:8080 tcp:8080

# SSH from Termux (run on the phone; the PC needs an SSH server)
ssh -R 8080:127.0.0.1:8080 user@your-pc
```

## Public tunnel

Tap **Start Tunnel** in the **MCP Server** sidebar. On first use, the plugin sets up Acode's Alpine terminal and installs OpenSSH for you. The sidebar then shows your public URL and copy-ready config.

| Provider | Notes |
| --- | --- |
| **Auto** (default) | Tries serveo, then pinggy, then localhost.run |
| **Pinggy** | Free tunnels expire after about 60 minutes |
| **Serveo** / **localhost.run** | Uses only that service |
| **Custom command** | Your own tunnel client; supports `{port}`, `{url}` and `{bin}` |

A free tunnel may get a new URL when it reconnects, so update your client. These are third-party services, and your traffic passes through them.

## Tools

<details>
<summary><b>View all 31 tools</b></summary>

### Files and workspace

| Tool | Description |
| --- | --- |
| `workspace_info` | Open folders, tabs, active file and capabilities |
| `list_directory` | List files, optionally recursive |
| `read_file` | Read a file, including unsaved editor changes |
| `write_file` | Create or overwrite a file |
| `edit_file` | Find and replace, or replace a line range |
| `delete_path` | Delete a file or folder |
| `move_path` | Move or rename |
| `copy_path` | Copy a file or folder |
| `create_directory` | Create folders recursively |
| `stat_path` | Check existence and metadata |
| `search_files` | Text or regex search |
| `find_files` | Find files by name or glob |

### Editor and UI

| Tool | Description |
| --- | --- |
| `get_open_files` | List editor tabs |
| `get_active_editor` | Content, cursor, selection and language mode |
| `open_file` | Open a file at a line and column |
| `save_file` | Save one file or all files |
| `close_file` | Close a tab |
| `editor_insert` | Insert at the cursor or replace the buffer |
| `goto_line` | Move the cursor |
| `list_acode_commands` | List Command Palette commands |
| `run_acode_command` | Run an Acode command |
| `show_notification` | Show a toast or alert |

### Shell and terminal

| Tool | Description |
| --- | --- |
| `run_command` | Run a command and get its output and exit code |
| `start_process` | Start a background process |
| `process_output` | Read its output and status |
| `process_write` | Send input to it |
| `process_stop` | Stop it |
| `process_list` | List background processes |
| `terminal_list` | List terminal tabs |
| `terminal_open` | Open a terminal tab |
| `terminal_write` | Type or run a command in a tab |

</details>

## Settings

All settings are under the MCP Bridge plugin in Acode's plugin settings.

| Setting | Key | Options | Default | Description |
| --- | --- | --- | --- | --- |
| MCP HTTP Port | `port` | 1 to 65535 | 8080 | Local port for the server |
| Start MCP server on startup | `autoStart` | On, Off | On | Start when Acode loads |
| Allow shell & process execution | `allowShellCommands` | On, Off | On | Allow commands, processes and terminal input |
| Confirm destructive actions | `confirmDestructive` | On, Off | Off | Ask before deleting files or running commands |
| Command backend | `commandBackend` | `auto`, `alpine`, `android` | `auto` | Where commands run |
| Show status toasts | `showStatusToasts` | On, Off | On | Show start and stop messages |
| Tunnel provider | `tunnelProvider` | `ssh-auto`, `ssh-pinggy`, `ssh-serveo`, `ssh-localhost-run`, `custom` | `ssh-auto` | Which tunnel service to use (always runs in Acode's Alpine terminal) |
| Custom tunnel command | `tunnelCommand` | Text | Empty | Overrides the built-in tunnel |
| Public tunnel URL override | `tunnelPublicUrl` | URL | Empty | For tunnels that don't print their URL |

## Security

- **No sign-in or token.** Access to the URL is access to your Acode tools.
- File tools accept absolute paths and URIs, not only paths inside the open folder.
- Turning off **Allow shell & process execution** blocks new commands, processes and terminal input. File tools and `run_acode_command` stay available.
- **Confirm destructive actions** does not prompt for file overwrites or moves.
- The server sends `Access-Control-Allow-Origin: *`, so it does not restrict which web origins may call it.

## Troubleshooting

| Problem | Try this |
| --- | --- |
| `CreateServer` is unavailable | Update Acode |
| Server fails to start | Change the port in settings |
| Agent can't find your files | Open the project folder in Acode |
| Shell tools are refused | Enable **Allow shell & process execution** |
| Tunnel won't connect | Choose another provider or check your network |
| Connection drops | Keep Acode running; the server stops if Android closes it |

## Changelog

See [changelogs.md](changelogs.md) for the full release history.

## Contributing

Pull requests are welcome!

```sh
npm run dev         # watch and serve plugin.zip on port 3000
npm run typecheck   # tsc --noEmit
npm test            # MCP server and tunnel tests
```

See the [`CreateServer` API notes](docs/acode-create-server.md) for how the server works.

## License

This project is licensed under the MIT License. See the [`LICENSE`](LICENSE) file.

## Support

- **Email:** [nandufrlol@gmail.com](mailto:nandufrlol@gmail.com)
- Maintained by [@NanduBit](https://github.com/NanduBit)

---

<div align="center">

*Happy coding &#10024;*

</div>
