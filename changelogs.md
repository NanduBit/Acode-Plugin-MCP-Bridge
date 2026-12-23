# Changelogs

## [1.0.0] - 2026-12-23

- Initial plugin configuration and project setup.
- Implemented Acode MCP Bridge plugin (`com.nandubit.acode.mcpbridge`) with WebSocket client, auto-reconnect, token auth, settings UI, Command Palette commands, and native-themed sidebar panel with activity log.
- Added 31 MCP tools covering workspace & filesystem operations, live editor & command control, `Executor`-backed shell/background process execution, and visual `Terminal` integration.
- Added zero-dependency companion MCP server (`mcp-server/index.mjs`) supporting both `stdio` and Streamable HTTP (`POST /mcp`) transports with shared tool schema (`mcp-server/tools.json`).
- Added end-to-end integration tests (`tests/bridge.test.mjs`).
