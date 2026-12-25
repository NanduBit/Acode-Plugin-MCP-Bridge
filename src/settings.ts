import plugin from "../plugin.json";
import type {
	CommandBackend,
	McpBridgeSettings,
	TunnelProvider,
} from "./types";

export const DEFAULT_SETTINGS: McpBridgeSettings = {
	port: 8080,
	autoStart: true,
	tunnelProvider: "ssh-auto",
	tunnelCommand: "",
	tunnelPublicUrl: "",
	allowShellCommands: true,
	confirmDestructive: false,
	commandBackend: "auto",
	maxLogEntries: 150,
	showStatusToasts: true,
};

export function getMcpEndpoint(port: number): string {
	return `http://127.0.0.1:${port}/mcp`;
}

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

	const backend: CommandBackend =
		saved.commandBackend === "alpine" ||
		saved.commandBackend === "android" ||
		saved.commandBackend === "auto"
			? saved.commandBackend
			: DEFAULT_SETTINGS.commandBackend;

	const savedProvider = saved.tunnelProvider as string | undefined;
	const savedCommand =
		typeof saved.tunnelCommand === "string" ? saved.tunnelCommand : "";
	let tunnelProvider: TunnelProvider;
	if (
		savedProvider === "ssh-auto" ||
		savedProvider === "ssh-serveo" ||
		savedProvider === "ssh-pinggy" ||
		savedProvider === "ssh-localhost-run" ||
		savedProvider === "custom"
	) {
		tunnelProvider = savedProvider;
	} else if (savedProvider === "cloudflared") {
		// Migrate the old auto-installed cloudflared default to the SSH tunnel;
		// users who supplied a custom cloudflared/named-tunnel command keep it.
		tunnelProvider = savedCommand.trim() ? "custom" : "ssh-auto";
	} else {
		tunnelProvider = DEFAULT_SETTINGS.tunnelProvider;
	}

	return {
		port: clampNumber(saved.port, 1, 65535, DEFAULT_SETTINGS.port),
		autoStart:
			typeof saved.autoStart === "boolean"
				? saved.autoStart
				: DEFAULT_SETTINGS.autoStart,
		tunnelProvider,
		tunnelCommand:
			typeof saved.tunnelCommand === "string"
				? saved.tunnelCommand
				: DEFAULT_SETTINGS.tunnelCommand,
		tunnelPublicUrl:
			typeof saved.tunnelPublicUrl === "string"
				? saved.tunnelPublicUrl
				: DEFAULT_SETTINGS.tunnelPublicUrl,
		allowShellCommands:
			typeof saved.allowShellCommands === "boolean"
				? saved.allowShellCommands
				: DEFAULT_SETTINGS.allowShellCommands,
		confirmDestructive:
			typeof saved.confirmDestructive === "boolean"
				? saved.confirmDestructive
				: DEFAULT_SETTINGS.confirmDestructive,
		commandBackend: backend,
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
	merged.port = clampNumber(merged.port, 1, 65535, DEFAULT_SETTINGS.port);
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
				key: "port",
				text: "MCP HTTP Port",
				info: "Loopback port serving Streamable HTTP MCP at http://127.0.0.1:<port>/mcp",
				value: current.port,
				prompt: "MCP HTTP Port (1-65535)",
				promptType: "number",
				promptOptions: [
					{
						match: /^\d+$/,
						required: true,
						placeholder: "8765",
						test: (value) => {
							const n = Number(value);
							return Number.isInteger(n) && n >= 1 && n <= 65535;
						},
					},
				],
},
			{
				key: "autoStart",
				text: "Start MCP server on startup",
				info: "Start serving MCP HTTP automatically when Acode loads",
				checkbox: current.autoStart,
			},
			{
				key: "tunnelProvider",
				text: "Tunnel provider",
				info: "Auto installs OpenSSH in Alpine on first use and reconnects automatically; no manual commands needed",
				value: current.tunnelProvider,
				select: [
					["ssh-auto", "Auto — serveo / pinggy / localhost.run (SSH)"],
					["ssh-pinggy", "Pinggy (SSH)"],
					["ssh-serveo", "Serveo (SSH)"],
					["ssh-localhost-run", "localhost.run (SSH)"],
					["custom", "Custom tunnel command"],
				],
			},
			{
				key: "tunnelCommand",
				text: "Custom tunnel command",
				info: "Optional override; {port} and {url} are substituted. Select the Custom provider or leave blank for the built-in SSH tunnel",
				value: current.tunnelCommand,
				valueText: (value) => (typeof value === "string" && value ? "Custom" : "Default"),
				prompt: "Custom tunnel command (leave blank for built-in SSH tunnel)",
				promptType: "text",
			},
			{
				key: "tunnelPublicUrl",
				text: "Public tunnel URL override",
				info: "Optional for named/custom tunnels that do not print their public URL",
				value: current.tunnelPublicUrl,
				valueText: (value) =>
					typeof value === "string" && value ? "Custom" : "Auto-detected",
				prompt: "Public HTTPS URL (leave blank to auto-detect)",
				promptType: "url",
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
				info: "Display brief toast notifications on start/stop",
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
