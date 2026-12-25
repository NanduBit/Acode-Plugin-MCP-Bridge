import plugin from "../../plugin.json";
import serverIconPng from "../../icon.png";
import { getMcpEndpoint } from "../settings";
import type { ToolRegistry } from "../tools/registry";
import { MCP_TOOLS } from "../tools/schema";
import type {
	ActivityLogEntry,
	McpBridgeSettings,
	McpJsonRpcRequest,
	McpJsonRpcResponse,
	NativeHttpRequest,
	NativeHttpResponse,
	ServerState,
} from "../types";
import { getWorkspaceRoots } from "../workspace/paths";

export const SERVER_NAME = "Acode MCP";
export const SERVER_VERSION = plugin.version;
// icon.png inlined as a base64 data URL so MCP clients can render it from serverInfo.icons
export const SERVER_ICON = serverIconPng;
export const SERVER_ICON_MIME_TYPE = "image/png";
export const SUPPORTED_PROTOCOL_VERSIONS = [
	"2025-11-25",
	"2025-06-18",
	"2025-03-26",
	"2024-11-05",
];

const CORS_HEADERS: Record<string, string> = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
	"Access-Control-Allow-Headers":
		"Content-Type, Authorization, MCP-Protocol-Version, Mcp-Session-Id",
};

export interface NativeServerInstance {
	port: number;
	send(
		reqId: string,
		data: NativeHttpResponse,
		onSuccess?: () => void,
		onError?: (err: unknown) => void,
	): void;
	stop(onSuccess?: () => void, onError?: (err: unknown) => void): void;
	setOnRequestHandler(
		onRequest: (req: NativeHttpRequest) => void,
		onError?: (err: unknown) => void,
	): void;
}

export type CreateNativeServer = (
	port: number,
	onSuccess: (msg: unknown) => void,
	onError: (err: unknown) => void,
) => NativeServerInstance;

export interface BridgeStatusSnapshot {
	state: ServerState;
	url: string;
	port: number;
	lastError: string | null;
	startedAt: number | null;
	totalCalls: number;
}

type StatusListener = (snapshot: BridgeStatusSnapshot) => void;
type LogListener = (entries: ActivityLogEntry[]) => void;

export interface McpRequestContext {
	registry: Pick<ToolRegistry, "dispatch">;
	getSettings: () => McpBridgeSettings;
	onToolCall?: (
		tool: string,
		ok: boolean,
		durationMs: number,
		summary: string,
	) => void;
}

function rpcError(
	id: string | number | null,
	code: number,
	message: string,
): McpJsonRpcResponse {
	return { jsonrpc: "2.0", id, error: { code, message } };
}

function formatToolText(result: unknown): string {
	return typeof result === "string" ? result : JSON.stringify(result, null, 2);
}

function summarizeArgs(args: Record<string, unknown>): string {
	const keys = ["path", "command", "query", "pattern", "name", "id", "source"];
	for (const key of keys) {
		const val = args[key];
		if (typeof val === "string" && val.length > 0) {
			return val.length > 80 ? `${val.slice(0, 77)}...` : val;
		}
	}
	return "";
}

/**
 * JSON-RPC 2.0 / MCP request handler. Returns null for notifications.
 * Shared by the in-plugin HTTP server and the test harness.
 */
export async function handleMcpRequest(
	msg: unknown,
	ctx: McpRequestContext,
): Promise<McpJsonRpcResponse | null> {
	if (
		!msg ||
		typeof msg !== "object" ||
		(msg as { jsonrpc?: unknown }).jsonrpc !== "2.0"
	) {
		const id =
			msg && typeof msg === "object" && "id" in msg
				? ((msg as McpJsonRpcRequest).id ?? null)
				: null;
		return rpcError(id, -32600, "Invalid JSON-RPC 2.0 request");
	}

	const request = msg as McpJsonRpcRequest;
	const hasId = Object.prototype.hasOwnProperty.call(request, "id");
	const { id, method, params } = request;

	if (method === "notifications/initialized" || !hasId) {
		return null;
	}

	const responseId = typeof id === "string" || typeof id === "number" ? id : null;

	try {
		if (method === "initialize") {
			const requested = params?.protocolVersion;
			const protocolVersion =
				typeof requested === "string" &&
				SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
					? requested
					: SUPPORTED_PROTOCOL_VERSIONS[0];
			return {
				jsonrpc: "2.0",
				id: responseId,
				result: {
					protocolVersion,
					capabilities: {
						tools: { listChanged: false },
					},
					serverInfo: {
						name: SERVER_NAME,
						version: SERVER_VERSION,
						icons: [
							{
								src: SERVER_ICON,
								mimeType: SERVER_ICON_MIME_TYPE,
							},
						],
					},
				},
			};
		}

		if (method === "ping") {
			return { jsonrpc: "2.0", id: responseId, result: {} };
		}

		if (method === "tools/list") {
			return {
				jsonrpc: "2.0",
				id: responseId,
				result: { tools: MCP_TOOLS },
			};
		}

		if (method === "tools/call") {
			const toolName = params?.name;
			const toolArgs =
				params?.arguments && typeof params.arguments === "object"
					? (params.arguments as Record<string, unknown>)
					: {};
			if (typeof toolName !== "string" || !toolName) {
				return rpcError(responseId, -32602, "Missing tool name in tools/call");
			}

			const startedAt = Date.now();
			let ok = true;
			let text: string;
			try {
				const result = await ctx.registry.dispatch(toolName, toolArgs);
				text = formatToolText(result);
			} catch (err) {
				ok = false;
				text = err instanceof Error ? err.message : String(err);
			}

			ctx.onToolCall?.(
				toolName,
				ok,
				Date.now() - startedAt,
				ok ? summarizeArgs(toolArgs) : text.slice(0, 120),
			);

			return {
				jsonrpc: "2.0",
				id: responseId,
				result: {
					content: [{ type: "text", text }],
					isError: !ok,
				},
			};
		}

		return rpcError(responseId, -32601, `Method not found: ${String(method)}`);
	} catch (err) {
		return rpcError(
			responseId,
			-32603,
			err instanceof Error ? err.message : String(err),
		);
	}
}

function jsonResponse(status: number, data: unknown): NativeHttpResponse {
	return {
		status,
		body: JSON.stringify(data),
		headers: {
			...CORS_HEADERS,
			"Content-Type": "application/json; charset=utf-8",
		},
	};
}

function emptyResponse(status: number): NativeHttpResponse {
	return {
		status,
		body: "",
		headers: {
			...CORS_HEADERS,
			"Content-Type": "application/json; charset=utf-8",
		},
	};
}

export function buildClaudeCodeCommand(
	settings: McpBridgeSettings,
	publicHost?: string | null,
): string {
	const endpoint = publicHost
		? `${publicHost.replace(/\/$/, "")}/mcp`
		: getMcpEndpoint(settings.port);
	const parts = ["claude mcp add --transport http acode-mcp-bridge", endpoint];
	// no sign‑in: omit Authorization header
	return parts.join(" ");
}

/**
 * In-plugin MCP Streamable HTTP server backed by Acode's native `CreateServer`
 * (Cordova `Server` service, loopback NanoHTTPD). No companion Node server.
 */
export class McpBridgeServer {
	private nativeServer: NativeServerInstance | null = null;
	private state: ServerState = "stopped";
	private lastError: string | null = null;
	private startedAt: number | null = null;
	private totalCalls = 0;
	private logId = 0;
	private logs: ActivityLogEntry[] = [];
	private statusListeners = new Set<StatusListener>();
	private logListeners = new Set<LogListener>();
	private pendingRequests = new Set<string>();
	private disposed = false;

	constructor(
		private getSettings: () => McpBridgeSettings,
		private registry: ToolRegistry,
		private createServer?: CreateNativeServer,
	) {}

	getStatus(): BridgeStatusSnapshot {
		const port = this.getSettings().port;
		return {
			state: this.state,
			url: getMcpEndpoint(port),
			port,
			lastError: this.lastError,
			startedAt: this.startedAt,
			totalCalls: this.totalCalls,
		};
	}

	getLogs(): ActivityLogEntry[] {
		return [...this.logs];
	}

	clearLogs(): void {
		this.logs = [];
		this.emitLogs();
	}

	onStatus(listener: StatusListener): () => void {
		this.statusListeners.add(listener);
		listener(this.getStatus());
		return () => this.statusListeners.delete(listener);
	}

	onLog(listener: LogListener): () => void {
		this.logListeners.add(listener);
		listener(this.getLogs());
		return () => this.logListeners.delete(listener);
	}

	start(): void {
		if (this.disposed || this.state === "running" || this.state === "starting") {
			return;
		}
		this.stopNativeOnly();

		const factory = this.createServer ?? this.resolveNativeFactory();
		if (!factory) {
			this.setState(
				"error",
				"Acode native HTTP Server API (CreateServer) is unavailable.",
			);
			return;
		}

		const port = this.getSettings().port;
		this.setState("starting", null);

		try {
			const server = factory(
				port,
				() => {
					if (this.nativeServer !== server || this.disposed) return;
					this.startedAt = Date.now();
					this.setState("running", null);
					this.showToast(`MCP server listening on ${getMcpEndpoint(port)}`);
				},
				(err) => {
					if (this.nativeServer !== server || this.disposed) return;
					const message =
						err instanceof Error ? err.message : String(err ?? "Start failed");
					this.setState("error", message);
					this.showToast(`MCP server failed: ${message}`);
				},
			);
			this.nativeServer = server;
			server.setOnRequestHandler(
				(req) => this.handleHttpRequest(req),
				(err) => {
					if (this.nativeServer !== server || this.disposed) return;
					this.lastError =
						err instanceof Error ? err.message : String(err ?? "Request error");
					this.emitStatus();
				},
			);
		} catch (err) {
			this.setState(
				"error",
				err instanceof Error ? err.message : String(err),
			);
		}
	}

	stop(): void {
		const wasActive = this.nativeServer !== null;
		this.stopNativeOnly();
		this.startedAt = null;
		this.setState("stopped", null);
		if (wasActive) this.showToast("MCP server stopped");
	}

	restart(): void {
		if (this.disposed) return;
		const shouldStart = this.state === "running" || this.getSettings().autoStart;
		this.stopNativeOnly();
		this.startedAt = null;
		this.setState("stopped", null);
		if (shouldStart) this.start();
	}

	dispose(): void {
		this.disposed = true;
		this.stopNativeOnly();
		this.statusListeners.clear();
		this.logListeners.clear();
	}

	handleHttpRequest(req: NativeHttpRequest): void {
		const reqId = req.requestId;
		if (!reqId) return;

		const respond = (response: NativeHttpResponse): void => {
			this.pendingRequests.delete(reqId);
			try {
				this.nativeServer?.send(reqId, response, undefined, (err) => {
					this.lastError =
						err instanceof Error ? err.message : String(err ?? "Send failed");
					this.emitStatus();
				});
			} catch (err) {
				this.lastError = err instanceof Error ? err.message : String(err);
				this.emitStatus();
			}
		};
		this.pendingRequests.add(reqId);

		const rawMethod = req.method;
		const method =
			(typeof rawMethod === "string"
				? rawMethod
				: (rawMethod as { name?: unknown } | undefined)?.name) ?? "";
		const upperMethod = String(method).toUpperCase();
		const path = (req.path ?? "/").split("?")[0];

		if (upperMethod === "OPTIONS") {
			respond(emptyResponse(204));
			return;
		}

		if (
			upperMethod === "GET" &&
			(path === "/health" || path === "/status")
		) {
			respond(
				jsonResponse(200, {
					ok: true,
					server: SERVER_NAME,
					version: SERVER_VERSION,
					state: this.state,
					endpoint: getMcpEndpoint(this.getSettings().port),
					toolCount: MCP_TOOLS.length,
					totalCalls: this.totalCalls,
					startedAt: this.startedAt,
				}),
			);
			return;
		}

		if (path !== "/mcp") {
			respond(jsonResponse(404, { error: "Not found" }));
			return;
		}

		if (upperMethod !== "POST") {
			respond(
				jsonResponse(405, {
					error: "Use POST for MCP JSON-RPC requests",
				}),
			);
			return;
		}

		let parsed: unknown;
		try {
			parsed = JSON.parse(req.body ?? "");
		} catch (err) {
			respond(
				jsonResponse(400, rpcError(null, -32700, err instanceof Error ? err.message : "Parse error")),
			);
			return;
		}

		void handleMcpRequest(parsed, {
			registry: this.registry,
			getSettings: this.getSettings,
			onToolCall: (tool, ok, durationMs, summary) => {
				this.totalCalls++;
				this.pushLog({
					id: ++this.logId,
					timestamp: Date.now(),
					tool,
					ok,
					durationMs,
					summary,
				});
				this.emitStatus();
			},
		})
			.then((response) => {
				if (response === null) {
					respond(emptyResponse(202));
				} else {
					respond(jsonResponse(200, response));
				}
			})
			.catch((err) => {
				respond(
					jsonResponse(
						500,
						rpcError(null, -32603, err instanceof Error ? err.message : String(err)),
					),
				);
			});
	}

	private resolveNativeFactory(): CreateNativeServer | undefined {
		const candidate = (globalThis as Record<string, unknown>).CreateServer;
		return typeof candidate === "function"
			? (candidate as CreateNativeServer)
			: undefined;
	}

	private stopNativeOnly(): void {
		const server = this.nativeServer;
		if (server) {
			// Complete in-flight native requests so NanoHTTPD worker threads unblock.
			const stopped = jsonResponse(503, { error: "MCP server stopped" });
			for (const reqId of this.pendingRequests) {
				try {
					server.send(reqId, stopped, () => {}, () => {});
				} catch {
					// Ignore send errors during teardown
				}
			}
			this.pendingRequests.clear();
			this.nativeServer = null;
			try {
				server.stop(
					() => {},
					() => {},
				);
			} catch {
				// Ignore native teardown errors
			}
		}
	}

	private setState(state: ServerState, error: string | null): void {
		this.state = state;
		this.lastError = error;
		this.emitStatus();
	}

	private pushLog(entry: ActivityLogEntry): void {
		const max = this.getSettings().maxLogEntries;
		this.logs.unshift(entry);
		if (this.logs.length > max) {
			this.logs.length = max;
		}
		this.emitLogs();
	}

	private emitStatus(): void {
		const snap = this.getStatus();
		for (const listener of this.statusListeners) listener(snap);
	}

	private emitLogs(): void {
		const copy = this.getLogs();
		for (const listener of this.logListeners) listener(copy);
	}

	private showToast(message: string): void {
		if (!this.getSettings().showStatusToasts) return;
		try {
			const toastFn = acode.require("toast") as Acode.Toast;
			toastFn(message, 2500);
		} catch {
			// Ignore toast failure
		}
	}

	async getEnvironmentSummary(): Promise<string[]> {
		const caps = await this.registry.getCapabilities();
		const roots = getWorkspaceRoots();
		const openCount = editorManager?.files?.length ?? 0;
		return [
			`Folders: ${roots.length}`,
			`Open tabs: ${openCount}`,
			`Executor: ${caps.executor ? "Yes" : "No"}`,
			`Alpine: ${caps.alpineInstalled ? "Installed" : "Not installed"}`,
			`FileIndex: ${caps.fileIndex ? "Yes" : "Fallback"}`,
		];
	}
}
