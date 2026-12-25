# `CreateServer` in Acode

`CreateServer` is Acode's global native HTTP server factory. It lets a plugin serve HTTP requests from inside Acode's WebView without running a separate Node.js server or opening a TCP socket in JS (WebView JavaScript cannot bind listening sockets itself).

This is the API the MCP Bridge plugin uses to host its MCP endpoint at `http://127.0.0.1:8765/mcp`.

## Availability

- Exposed on `window` by Acode's native bootstrap in `src/native/index.ts` via `expose("CreateServer", createServer)`.
- Also available under the legacy Cordova alias `cordova-plugin-server.CreateServer` (`src/native/pluginCompatibility.js`).
- Plugin `main.js` runs as a `<script>` in Acode's main WebView (`src/lib/loadPlugin.js`), so `window.CreateServer` is directly accessible to plugins. There is no plugin sandbox or permission entry required in `plugin.json` for the native `Server` service.
- Android implementation: `platforms/android/app/src/main/java/com/foxdebug/acode/server/Server.java` and `NanoHTTPDWebserver.java` (NanoHTTPD bound to `127.0.0.1`).

### Can plugins use it?

Yes. `loadPlugin.js` appends the plugin's `main.js` directly to `document.head` of the main WebView (`document.head.append($script)`), sharing the same `window` where `src/native/index.ts` called `expose("CreateServer", createServer)`. Acode's own run/preview feature uses the same global from `src/lib/run.js`.

One caveat for TypeScript plugins: `acode-plugin-types` does **not** declare `CreateServer`, so you need a local declaration or typed cast (see `CreateNativeServer` in `src/bridge/server.ts`).

Source: [Acode-Foundation/Acode](https://github.com/Acode-Foundation/Acode) (`main` branch).

## Signature

Acode's own declaration (`src/native/types/server.d.ts`):

```ts
interface Server {
	stop(onSuccess: () => void, onError: (error: any) => void): void;
	send(
		id: string,
		data: any,
		onSuccess: () => void,
		onError: (error: any) => void,
	): void;
	port: number;
}

declare const CreateServer: (
	port: number,
	onSuccess: (msg: any) => void,
	onError: (err: any) => void,
) => Server;
```

The current runtime wrapper (`src/native/server.ts`) additionally exposes `setOnRequestHandler`:

```ts
CreateServer(
	port: number,
	onRequest: NativeCallback,
	onError: NativeCallback,
): {
	port: number;
	stop(onSuccess?: NativeCallback, onError?: NativeCallback): void;
	send(reqId: string, data: unknown, onSuccess?: NativeCallback, onError?: NativeCallback): void;
	setOnRequestHandler(onRequest: NativeCallback, onError?: NativeCallback): void;
};
```

Each method calls a native `Server` action over `Bridge.exec("Server", <action>, args)`:

| JS method | Native action | Native args |
| --- | --- | --- |
| `CreateServer(port, onSuccess, onError)` | `start` | `[port]` |
| `server.setOnRequestHandler(onRequest, onError)` | `setOnRequestHandler` | `[port]` |
| `server.send(reqId, data, onSuccess, onError)` | `send` | `[port, reqId, data]` |
| `server.stop(onSuccess, onError)` | `stop` | `[port]` |

## Important lifecycle detail

`CreateServer`'s second argument is the **start** callback (called with `"Server started on port <port>"`), **not** the persistent request handler. To receive HTTP requests, call `setOnRequestHandler` after creating the server:

```js
const server = CreateServer(
	8765,
	(msg) => console.log("started:", msg),
	(err) => console.error("start failed:", err),
);

server.setOnRequestHandler((req) => {
	// Called for every HTTP request until stop()
});

// Later:
server.stop(() => console.log("stopped"));
```

This is exactly how Acode's own run/preview server does it in `src/lib/run.js`:

```js
webServer?.stop();
webServer = CreateServer(port, openBrowser, onError);
webServer.setOnRequestHandler(handleRequest);
```

## Request object

`setOnRequestHandler`'s callback receives one object per HTTP request, built by `NanoHTTPDWebserver.createJSONRequest`:

```ts
interface NativeHttpRequest {
	requestId: string;             // UUID used to correlate the response
	body: string;                  // POST/PUT body text ("{}" if unparseable)
	headers: Record<string, string>;
	method: string;                // e.g. "GET", "POST"
	path: string;                  // URI path, e.g. "/mcp"
	query: string;                 // raw query string, e.g. "token=abc"
}
```

The callback is delivered as a persistent native `keepCallback` payload, so it fires repeatedly for subsequent requests.

## Response object

Complete the request by calling `send(requestId, data)`:

```ts
interface NativeHttpResponse {
	status: number;                // HTTP status code (NanoHTTPD Response.Status.lookup)
	body: string;
	headers?: Record<string, string>; // include "Content-Type"
}
```

Example (from Acode's `src/lib/run.js`):

```js
function sendText(text, id, mimeType) {
	webServer?.send(id, {
		status: 200,
		body: text,
		headers: { "Content-Type": mimeType || "text/html" },
	});
}
```

`NanoHTTPDWebserver.serve()` supports two response shapes:

- `{ status, body, headers }` — send text/JSON; always include a `headers` object (Java iterates `responseObject.getJSONObject("headers").keys()`).
- `{ path, headers? }` — serve a file from a `file:///` or SAF URI via `DocumentFile`.

The native server thread polls an in-memory `responses` map until `send` supplies the entry for `requestId`. **Always call `send` exactly once for every `requestId`** (including error responses), even for asynchronous work, otherwise that request thread stays blocked.

## Behavior and limits

- **Loopback only:** Android binds `NanoHTTPD` to `127.0.0.1`; external devices cannot connect directly. Use `adb reverse tcp:<port> tcp:<port>` or an SSH reverse tunnel to reach it from a PC.
- **One server per port:** starting an already-running port returns `"Server started on port <port>"`; if the port is unavailable, `onError` receives the native error message (e.g. `"Server already running"`).
- **Stopping:** `stop()` stops NanoHTTPD and removes the port entry. Call it on plugin unmount, and finish any in-flight `requestId`s before/while stopping so native request threads unblock.
- **No sessions/SSE push:** each call to the request handler corresponds to one HTTP request; responses are written when `send` is called.

## Usage in this plugin

`src/bridge/server.ts` wraps `window.CreateServer` in `McpBridgeServer`:

```ts
const factory = (globalThis as Record<string, unknown>).CreateServer as CreateNativeServer;
const nativeServer = factory(port, onStartSuccess, onStartError);
nativeServer.setOnRequestHandler((req) => this.handleHttpRequest(req));
```

Requests to `POST /mcp` are routed through `handleMcpRequest()` (JSON-RPC 2.0) and `ToolRegistry.dispatch()`, then answered via `nativeServer.send(requestId, { status, body, headers })`. Settings for port live in `src/settings.ts`; the status UI and start/stop commands live in `src/ui/sidebar.ts` and `src/main.ts`.

`tests/mcp-server.test.mjs` contains a faithful mock of `CreateServer`/`Server.java` used to run the plugin's HTTP MCP server end-to-end in Node's test runner.
