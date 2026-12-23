import plugin from "../../plugin.json";
import type { ToolRegistry } from "../tools/registry";
import { MCP_TOOLS } from "../tools/schema";
import type {
	ActivityLogEntry,
	BridgeCallResponse,
	BridgeHelloMessage,
	BridgeIncomingMessage,
	BridgeOutgoingMessage,
	ConnectionState,
	McpBridgeSettings,
} from "../types";
import { getWorkspaceRoots } from "../workspace/paths";

export interface BridgeStatusSnapshot {
	state: ConnectionState;
	serverUrl: string;
	lastError: string | null;
	connectedAt: number | null;
	reconnectAttempt: number;
	totalCalls: number;
}

type StatusListener = (snapshot: BridgeStatusSnapshot) => void;
type LogListener = (entries: ActivityLogEntry[]) => void;

export class McpBridgeClient {
	private ws: WebSocket | null = null;
	private state: ConnectionState = "disconnected";
	private lastError: string | null = null;
	private connectedAt: number | null = null;
	private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
	private reconnectAttempt = 0;
	private manualDisconnect = false;
	private disposed = false;
	private totalCalls = 0;
	private logId = 0;
	private logs: ActivityLogEntry[] = [];
	private statusListeners = new Set<StatusListener>();
	private logListeners = new Set<LogListener>();

	constructor(
		private getSettings: () => McpBridgeSettings,
		private registry: ToolRegistry,
	) {}

	getStatus(): BridgeStatusSnapshot {
		return {
			state: this.state,
			serverUrl: this.getSettings().serverUrl,
			lastError: this.lastError,
			connectedAt: this.connectedAt,
			reconnectAttempt: this.reconnectAttempt,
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

	connect(): void {
		if (this.disposed) return;
		this.manualDisconnect = false;
		this.clearReconnectTimer();
		this.closeSocketOnly();

		const settings = this.getSettings();
		let targetUrl: string;
		try {
			targetUrl = buildWebSocketUrl(settings.serverUrl, settings.authToken);
		} catch (err) {
			this.setState("error", err instanceof Error ? err.message : String(err));
			return;
		}

		this.setState("connecting", null);

		let socket: WebSocket;
		try {
			socket = new WebSocket(targetUrl);
		} catch (err) {
			this.setState("error", err instanceof Error ? err.message : String(err));
			this.scheduleReconnect();
			return;
		}

		this.ws = socket;

		socket.onopen = () => {
			if (this.ws !== socket || this.disposed) return;
			this.reconnectAttempt = 0;
			this.connectedAt = Date.now();
			this.setState("connected", null);
			this.showToast("MCP Bridge connected");
			void this.sendHello();
		};

		socket.onmessage = (event) => {
			if (this.ws !== socket || this.disposed) return;
			void this.handleRawMessage(event.data);
		};

		socket.onerror = () => {
			if (this.ws !== socket || this.disposed) return;
			this.lastError = "WebSocket connection error";
			this.emitStatus();
		};

		socket.onclose = (event) => {
			if (this.ws !== socket) return;
			this.ws = null;
			const wasConnected = this.state === "connected";
			this.connectedAt = null;

			if (this.disposed || this.manualDisconnect) {
				this.setState("disconnected", null);
				if (wasConnected) this.showToast("MCP Bridge disconnected");
				return;
			}

			const reason = event.reason || (event.code !== 1000 ? `Code ${event.code}` : "Connection closed");
			this.setState("disconnected", reason);
			if (wasConnected) this.showToast("MCP Bridge disconnected — retrying...");
			this.scheduleReconnect();
		};
	}

	disconnect(): void {
		this.manualDisconnect = true;
		this.reconnectAttempt = 0;
		this.clearReconnectTimer();
		const wasActive = this.ws !== null;
		this.closeSocketOnly();
		this.connectedAt = null;
		this.setState("disconnected", null);
		if (wasActive) this.showToast("MCP Bridge disconnected");
	}

	reconnect(): void {
		this.reconnectAttempt = 0;
		this.connect();
	}

	async sendHello(): Promise<void> {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		const capabilities = await this.registry.getCapabilities();
		const msg: BridgeHelloMessage = {
			type: "bridge/hello",
			pluginId: plugin.id,
			pluginVersion: plugin.version,
			platform: "acode",
			capabilities,
			workspace: {
				folders: getWorkspaceRoots(),
				activeFile: editorManager?.activeFile?.uri ?? null,
				openFileCount: editorManager?.files?.length ?? 0,
			},
			tools: MCP_TOOLS,
		};
		this.send(msg);
	}

	dispose(): void {
		this.disposed = true;
		this.manualDisconnect = true;
		this.clearReconnectTimer();
		this.closeSocketOnly();
		this.statusListeners.clear();
		this.logListeners.clear();
	}

	private async handleRawMessage(raw: unknown): Promise<void> {
		if (typeof raw !== "string") return;
		let parsed: BridgeIncomingMessage;
		try {
			parsed = JSON.parse(raw) as BridgeIncomingMessage;
		} catch {
			return;
		}

		if (parsed.type === "bridge/ping") {
			this.send({ type: "bridge/pong", ts: parsed.ts });
			return;
		}

		if (parsed.type === "bridge/error") {
			this.lastError = parsed.message;
			this.emitStatus();
			return;
		}

		if (parsed.type !== "bridge/call") return;

		const startedAt = Date.now();
		this.totalCalls++;
		let response: BridgeCallResponse;
		let summary = "";

		try {
			const args = parsed.arguments ?? {};
			const result = await this.registry.dispatch(parsed.name, args);
			response = {
				type: "bridge/result",
				id: parsed.id,
				ok: true,
				result,
			};
			summary = formatArgSummary(args);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			response = {
				type: "bridge/result",
				id: parsed.id,
				ok: false,
				error: message,
			};
			summary = message.slice(0, 120);
		}

		this.send(response);
		this.pushLog({
			id: ++this.logId,
			timestamp: Date.now(),
			tool: parsed.name,
			ok: response.ok,
			durationMs: Date.now() - startedAt,
			summary,
		});
		this.emitStatus();
	}

	private send(message: BridgeOutgoingMessage): void {
		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
		try {
			this.ws.send(JSON.stringify(message));
		} catch {
			// Ignore send errors on closing sockets
		}
	}

	private scheduleReconnect(): void {
		if (this.disposed || this.manualDisconnect) return;
		const settings = this.getSettings();
		if (!settings.autoReconnect) return;

		this.clearReconnectTimer();
		this.reconnectAttempt++;
		const delay = Math.min(
			30000,
			settings.reconnectDelayMs * Math.min(5, this.reconnectAttempt),
		);
		this.reconnectTimer = setTimeout(() => {
			this.reconnectTimer = null;
			this.connect();
		}, delay);
	}

	private clearReconnectTimer(): void {
		if (this.reconnectTimer !== null) {
			clearTimeout(this.reconnectTimer);
			this.reconnectTimer = null;
		}
	}

	private closeSocketOnly(): void {
		if (!this.ws) return;
		const old = this.ws;
		this.ws = null;
		old.onopen = null;
		old.onmessage = null;
		old.onerror = null;
		old.onclose = null;
		try {
			old.close(1000, "Client closing");
		} catch {
			// Ignore close errors
		}
	}

	private setState(state: ConnectionState, error: string | null): void {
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
		for (const listener of this.statusListeners) {
			listener(snap);
		}
	}

	private emitLogs(): void {
		const copy = this.getLogs();
		for (const listener of this.logListeners) {
			listener(copy);
		}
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
}

export function buildWebSocketUrl(rawUrl: string, token?: string): string {
	const trimmed = rawUrl.trim();
	if (!trimmed) {
		throw new Error("Bridge WebSocket URL is empty.");
	}
	const url = new URL(trimmed);
	if (url.protocol !== "ws:" && url.protocol !== "wss:") {
		throw new Error(`Invalid WebSocket protocol: ${url.protocol}`);
	}
	if (token && token.trim()) {
		url.searchParams.set("token", token.trim());
	}
	return url.toString();
}

function formatArgSummary(args: Record<string, unknown>): string {
	const keys = ["path", "command", "query", "pattern", "name", "id", "source"];
	for (const key of keys) {
		const val = args[key];
		if (typeof val === "string" && val.length > 0) {
			return val.length > 80 ? `${val.slice(0, 77)}...` : val;
		}
	}
	return "";
}
