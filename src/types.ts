export type CommandBackend = "auto" | "alpine" | "android";

export type ServerState = "stopped" | "starting" | "running" | "error";

export type TunnelProvider =
	| "ssh-auto"
	| "ssh-serveo"
	| "ssh-pinggy"
	| "ssh-localhost-run"
	| "custom";

export interface McpBridgeSettings {
	/** Loopback TCP port Acode's native HTTP server listens on. */
	port: number;
	/** Start the MCP HTTP server automatically when Acode loads the plugin. */
	autoStart: boolean;
	/** Tunnel provider: SSH auto/fallback chain, one SSH service, or custom command. */
	tunnelProvider: TunnelProvider;
	/** Optional custom tunnel command ({port} / {url} placeholders supported). */
	tunnelCommand: string;
	/** Optional public base URL for tunnels that don't print a public URL. */
	tunnelPublicUrl: string;
	allowShellCommands: boolean;
	confirmDestructive: boolean;
	commandBackend: CommandBackend;
	maxLogEntries: number;
	showStatusToasts: boolean;
}

export interface McpToolSchema {
	type: "object";
	properties: Record<string, unknown>;
	required?: string[];
	additionalProperties?: boolean;
}

export interface McpToolDefinition {
	name: string;
	description: string;
	inputSchema: McpToolSchema;
}

export interface ActivityLogEntry {
	id: number;
	timestamp: number;
	tool: string;
	ok: boolean;
	durationMs: number;
	summary: string;
}

export interface McpJsonRpcRequest {
	jsonrpc?: unknown;
	id?: string | number | null;
	method?: unknown;
	params?: Record<string, unknown>;
}

export interface McpJsonRpcResponse {
	jsonrpc: "2.0";
	id: string | number | null;
	result?: unknown;
	error?: {
		code: number;
		message: string;
	};
}

/** Request payload delivered by Acode's native `Server` service. */
export interface NativeHttpRequest {
	requestId?: string;
	body?: string;
	headers?: Record<string, unknown>;
	method?: unknown;
	path?: string;
	query?: string;
}

export interface NativeHttpResponse {
	status: number;
	body: string;
	headers: Record<string, string>;
}

export interface WorkspaceRootInfo {
	id: string;
	name: string;
	url: string;
}

export interface ManagedProcessInfo {
	id: string;
	uuid: string;
	command: string;
	cwd: string | null;
	alpine: boolean;
	startedAt: number;
	endedAt: number | null;
	running: boolean;
	exitCode: number | null;
	outputLength: number;
}
