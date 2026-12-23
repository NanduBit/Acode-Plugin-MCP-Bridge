export type ConnectionState =
	| "disconnected"
	| "connecting"
	| "connected"
	| "error";

export type CommandBackend = "auto" | "alpine" | "android";

export interface McpBridgeSettings {
	serverUrl: string;
	authToken: string;
	autoConnect: boolean;
	autoReconnect: boolean;
	reconnectDelayMs: number;
	allowShellCommands: boolean;
	confirmDestructive: boolean;
	commandBackend: CommandBackend;
	requestTimeoutMs: number;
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

export interface BridgeHelloMessage {
	type: "bridge/hello";
	pluginId: string;
	pluginVersion: string;
	platform: "acode";
	capabilities: {
		executor: boolean;
		alpineInstalled: boolean;
		terminal: boolean;
		fileIndex: boolean;
		allowShellCommands: boolean;
	};
	workspace: {
		folders: Array<{ id: string; name: string; url: string }>;
		activeFile: string | null;
		openFileCount: number;
	};
	tools: McpToolDefinition[];
}

export interface BridgeCallRequest {
	type: "bridge/call";
	id: string | number;
	name: string;
	arguments?: Record<string, unknown>;
	timeoutMs?: number;
}

export interface BridgeCallResponse {
	type: "bridge/result";
	id: string | number;
	ok: boolean;
	result?: unknown;
	error?: string;
}

export interface BridgePingMessage {
	type: "bridge/ping";
	ts: number;
}

export interface BridgePongMessage {
	type: "bridge/pong";
	ts: number;
}

export type BridgeIncomingMessage =
	| BridgeCallRequest
	| BridgePingMessage
	| { type: "bridge/welcome"; serverVersion?: string; clientId?: string }
	| { type: "bridge/error"; message: string };

export type BridgeOutgoingMessage =
	| BridgeHelloMessage
	| BridgeCallResponse
	| BridgePongMessage;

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
