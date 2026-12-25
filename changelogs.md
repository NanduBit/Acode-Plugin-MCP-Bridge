# Changelogs

## [2.1.0] - 2026-12-25

- The MCP server now embeds `icon.png` as a data URL in `initialize` → `serverInfo.icons` (`image/png`), so MCP clients like Claude can display the Acode MCP logo next to the server title; protocol `2025-11-25` (which defines server icons) is now supported.
- Added **Public Tunnel** support so the in-plugin MCP server can be reached from the public internet without port forwarding, ADB, or manual terminal commands.
- The **MCP Server** sidebar now has a **Public Tunnel** card showing live status, the public `/mcp` URL, CLI/config snippets, and Start/Stop Tunnel buttons; added `mcp-bridge:tunnel-*` Command Palette commands.
- The tunnel runs inside Acode's Alpine terminal and reconnects automatically when a free tunnel expires or the network changes.
- Default **Auto** tunnel provider uses SSH reverse tunnels inside Acode's Alpine terminal, trying **serveo → pinggy → localhost.run** until one prints a public URL and auto-reconnecting in a loop when a free tunnel expires or the network changes. URLs are parsed strictly (help links are ignored) and the sidebar updates on every reconnect.
- OpenSSH is **installed automatically with no manual commands**: on first use the plugin ensures Acode's Alpine terminal is installed, then runs `apk add openssh-client-default` via `BackgroundExecutor`. If PRoot DNS is broken (e.g. mobile data), the plugin resolves Alpine's package CDN and SSH endpoints over DNS-over-HTTPS using fixed bootstrap IPs and seeds Alpine's `/etc/hosts`, both from Android before install and from Alpine's installer script.
- Retired the `cloudflared` auto-install path: downloading/running the static binary in app data failed with `Permission denied` on Android. Saved `cloudflared` settings migrate automatically to the SSH tunnel (`ssh-auto`), while custom commands are preserved and can still be used for Cloudflare or other clients.
- Added **Tunnel provider** setting: Auto (serveo / pinggy / localhost.run), pinned Pinggy / Serveo / localhost.run, or Custom tunnel command; plus **Public tunnel URL override**.
- Removed the sidebar **Controls** toggle panel (those settings remain in **Settings → Plugins → MCP Bridge**).
- Added SSH/DNS/reconnect/URL-parsing tests in `tests/tunnel.test.mjs` and documented Acode's native `CreateServer` API in [docs/acode-create-server.md](docs/acode-create-server.md).

## [2.0.0] - 2026-12-24

- Removed the `mcp-server/` companion Node.js server and WebSocket client entirely.
- The Acode plugin now serves MCP directly over Streamable HTTP (`POST /mcp`) using Acode's native `CreateServer` loopback HTTP server, with optional constant-time Bearer token auth and a `/health` endpoint.
- Moved the 31 shared tool schemas into `src/tools/tools.json` and added `handleMcpRequest` (`initialize`, `ping`, `tools/list`, `tools/call`, notifications) inside the plugin.
- Reworked settings, sidebar, Command Palette commands, and Claude config snippets for HTTP (`claude mcp add --transport http ...`).
- Replaced end-to-end tests with `tests/mcp-server.test.mjs`, exercising the plugin's MCP HTTP server against a mock of Acode's native `Server` API.

## [1.0.0] - 2026-12-23

- Initial plugin configuration and project setup.
- Implemented Acode MCP Bridge plugin (`com.nandubit.acode.mcpbridge`) with WebSocket client, auto-reconnect, token auth, settings UI, Command Palette commands, and native-themed sidebar panel with activity log.
- Added 31 MCP tools covering workspace & filesystem operations, live editor & command control, `Executor`-backed shell/background process execution, and visual `Terminal` integration.
- Added zero-dependency companion MCP server (`mcp-server/index.mjs`) supporting both `stdio` and Streamable HTTP (`POST /mcp`) transports with shared tool schema (`mcp-server/tools.json`).
- Added end-to-end integration tests (`tests/bridge.test.mjs`).
