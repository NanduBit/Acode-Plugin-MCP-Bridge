import plugin from "../plugin.json";
import type { CommandBackend, McpBridgeSettings } from "./types";

export const DEFAULT_SETTINGS: McpBridgeSettings = {
	serverUrl: "ws://127.0.0.1:8765/acode",
	authToken: "",
	autoConnect: true,
	autoReconnect: true,
	reconnectDelayMs: 3000,
	allowShellCommands: true,
	confirmDestructive: false,
	commandBackend: "auto",
	requestTimeoutMs: 120000,
	maxLogEntries: 150,
	showStatusToasts: true,
};

function getAppSettings(): Acode.Settings | null {
	try {
		return acode.require("settings") as Acode.Settings;
	} catch {
		return null;
	}
}

export function loadSettings(): McpBridgeSettings {
	const appSettings = getAppSettings();
	const raw = appSettings?.value as Record<string, unknown> | undefined;
	const saved = (raw?.[plugin.id] ?? {}) as Partial<McpBridgeSettings>;

	const serverUrl =
		typeof saved.serverUrl === "string" && saved.serverUrl.trim()
			? saved.serverUrl.trim()
			: DEFAULT_SETTINGS.serverUrl;

	const backend: CommandBackend =
		saved.commandBackend === "alpine" ||
		saved.commandBackend === "android" ||
		saved.commandBackend === "auto"
			? saved.commandBackend
			: DEFAULT_SETTINGS.commandBackend;

	return {
		serverUrl,
		authToken:
			typeof saved.authToken === "string"
				? saved.authToken
				: DEFAULT_SETTINGS.authToken,
		autoConnect:
			typeof saved.autoConnect === "boolean"
				? saved.autoConnect
				: DEFAULT_SETTINGS.autoConnect,
		autoReconnect:
			typeof saved.autoReconnect === "boolean"
				? saved.autoReconnect
				: DEFAULT_SETTINGS.autoReconnect,
		reconnectDelayMs: clampNumber(
			saved.reconnectDelayMs,
			1000,
			60000,
			DEFAULT_SETTINGS.reconnectDelayMs,
		),
		allowShellCommands:
			typeof saved.allowShellCommands === "boolean"
				? saved.allowShellCommands
				: DEFAULT_SETTINGS.allowShellCommands,
		confirmDestructive:
			typeof saved.confirmDestructive === "boolean"
				? saved.confirmDestructive
				: DEFAULT_SETTINGS.confirmDestructive,
		commandBackend: backend,
		requestTimeoutMs: clampNumber(
			saved.requestTimeoutMs,
			5000,
			600000,
			DEFAULT_SETTINGS.requestTimeoutMs,
		),
		maxLogEntries: clampNumber(
			saved.maxLogEntries,
			20,
			1000,
			DEFAULT_SETTINGS.maxLogEntries,
		),
		showStatusToasts:
			typeof saved.showStatusToasts === "boolean"
				? saved.showStatusToasts
				: DEFAULT_SETTINGS.showStatusToasts,
	};
}

export function saveSettings(next: Partial<McpBridgeSettings>): McpBridgeSettings {
	const merged: McpBridgeSettings = {
		...loadSettings(),
		...next,
	};
	const appSettings = getAppSettings();
	if (appSettings) {
		const bag = appSettings.value as unknown as Record<string, unknown>;
		bag[plugin.id] = merged;
		void appSettings.update({}, false, true);
	}
	return merged;
}

export function createPluginSettingsUI(
	onChange: (key: keyof McpBridgeSettings, value: unknown) => void,
): Acode.PluginSettings {
	const current = loadSettings();

	return {
		list: [
			{
				key: "serverUrl",
				text: "Bridge WebSocket URL",
				info: "WebSocket endpoint of the MCP bridge server (e.g. ws://127.0.0.1:8765/acode)",
				value: current.serverUrl,
				prompt: "Bridge WebSocket URL",
				promptType: "url",
				promptOptions: [
					{
						match: /^wss?:\/\/.+/i,
						required: true,
						placeholder: "ws://127.0.0.1:8765/acode",
						test: (value) =>
							typeof value === "string" && /^wss?:\/\/.+/i.test(value.trim()),
					},
				],
			},
			{
				key: "authToken",
				text: "Auth Token (optional)",
				info: "Shared secret sent to the MCP bridge server when authentication is enabled",
				value: current.authToken,
				valueText: (value) =>
					typeof value === "string" && value ? "••••••••" : "None",
				prompt: "Auth Token (leave blank for none)",
				promptType: "password",
			},
			{
				key: "autoConnect",
				text: "Auto-connect on startup",
				info: "Automatically connect to the MCP bridge server when Acode loads",
				checkbox: current.autoConnect,
			},
			{
				key: "autoReconnect",
				text: "Auto-reconnect",
				info: "Retry connecting automatically if the bridge disconnects",
				checkbox: current.autoReconnect,
			},
			{
				key: "allowShellCommands",
				text: "Allow shell & process execution",
				info: "Let connected AI agents run commands via Acode Executor and Terminal",
				checkbox: current.allowShellCommands,
			},
			{
				key: "confirmDestructive",
				text: "Confirm destructive actions",
				info: "Ask before deleting files or running shell commands",
				checkbox: current.confirmDestructive,
			},
			{
				key: "commandBackend",
				text: "Command backend",
				info: "Environment used by Executor to run shell commands",
				value: current.commandBackend,
				select: [
					["auto", "Auto (Alpine if installed)"],
					["alpine", "Alpine Linux (Acode Terminal)"],
					["android", "Android shell"],
				],
			},
			{
				key: "showStatusToasts",
				text: "Show status toasts",
				info: "Display brief toast notifications on connect/disconnect",
				checkbox: current.showStatusToasts,
			},
		],
		cb(key: string, value: unknown) {
			if (key in DEFAULT_SETTINGS) {
				const typedKey = key as keyof McpBridgeSettings;
				saveSettings({ [typedKey]: value } as Partial<McpBridgeSettings>);
				onChange(typedKey, value);
			}
		},
	};
}

function clampNumber(
	value: unknown,
	min: number,
	max: number,
	fallback: number,
): number {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.min(max, Math.max(min, Math.round(num)));
}
