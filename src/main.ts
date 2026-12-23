import plugin from "../plugin.json";
import { McpBridgeClient } from "./bridge/client";
import { createPluginSettingsUI, loadSettings, saveSettings } from "./settings";
import { ToolRegistry } from "./tools/registry";
import type { McpBridgeSettings } from "./types";
import {
	buildClaudeConfigSnippet,
	copyToClipboard,
	McpSidebarPanel,
} from "./ui/sidebar";

const SIDEBAR_APP_ID = "mcp-bridge";
const ICON_NAME = "mcp-bridge-icon";

const MCP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M8.5 11l7-4"/><path d="M8.5 13l7 4"/></svg>`;

const COMMAND_NAMES = [
	"mcp-bridge:connect",
	"mcp-bridge:disconnect",
	"mcp-bridge:status",
	"mcp-bridge:copy-config",
];

class AcodePlugin {
	baseUrl = "";
	private settings: McpBridgeSettings = loadSettings();
	private registry: ToolRegistry | null = null;
	private client: McpBridgeClient | null = null;
	private sidebar: McpSidebarPanel | null = null;
	private workspaceListener = () => {
		void this.client?.sendHello();
		void this.sidebar?.refreshMeta();
	};

	async init(
		_page: Acode.WCPage,
		_cacheFile: Acode.FileSystem,
		_cacheFileUrl: string,
	): Promise<void> {
		this.settings = loadSettings();
		this.registry = new ToolRegistry(() => this.settings);
		this.client = new McpBridgeClient(() => this.settings, this.registry);
		this.sidebar = new McpSidebarPanel(
			this.client,
			this.registry,
			() => this.settings,
			(patch) => this.updateSettings(patch),
		);

		this.registerSidebar();
		this.registerCommands();
		this.registerWorkspaceEvents();

		if (this.settings.autoConnect) {
			this.client.connect();
		}
	}

	handleSettingChange(key: keyof McpBridgeSettings, value: unknown): void {
		this.settings = saveSettings({
			[key]: value,
		} as Partial<McpBridgeSettings>);
		this.sidebar?.syncSettings();

		if (key === "serverUrl" || key === "authToken") {
			if (this.client?.getStatus().state === "connected") {
				this.client.reconnect();
			}
		} else if (key === "allowShellCommands") {
			void this.client?.sendHello();
		}
	}

	private updateSettings(patch: Partial<McpBridgeSettings>): void {
		this.settings = saveSettings(patch);
		this.sidebar?.syncSettings();
	}

	private registerSidebar(): void {
		try {
			acode.addIcon(ICON_NAME, MCP_ICON_SVG, { monochrome: true });
			const sidebarApps = acode.require("sidebarapps") as Acode.SidebarApps;
			sidebarApps.add(
				ICON_NAME,
				SIDEBAR_APP_ID,
				"MCP Bridge",
				(container) => {
					this.sidebar?.mount(container);
				},
				false,
				() => {
					void this.sidebar?.refreshMeta();
				},
			);
		} catch {
			// Sidebar apps may not be supported in very old builds
		}
	}

	private registerCommands(): void {
		try {
			const commands = acode.require("commands") as Acode.Commands;
			commands.addCommand({
				name: "mcp-bridge:connect",
				description: "MCP Bridge: Connect to bridge server",
				exec: () => {
					this.client?.connect();
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:disconnect",
				description: "MCP Bridge: Disconnect from bridge server",
				exec: () => {
					this.client?.disconnect();
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:status",
				description: "MCP Bridge: Show connection status",
				exec: () => {
					const snap = this.client?.getStatus();
					const alertFn = acode.require("alert") as Acode.Alert;
					alertFn(
						"MCP Bridge Status",
						snap
							? `State: ${snap.state}\nServer: ${snap.serverUrl}\nCalls: ${snap.totalCalls}${snap.lastError ? `\nLast error: ${snap.lastError}` : ""}`
							: "Not initialized",
					);
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:copy-config",
				description: "MCP Bridge: Copy Claude MCP config snippet",
				exec: () => {
					void copyToClipboard(buildClaudeConfigSnippet(this.settings)).then(
						(ok) => {
							const toastFn = acode.require("toast") as Acode.Toast;
							toastFn(
								ok ? "Copied MCP config snippet" : "Clipboard copy failed",
								2500,
							);
						},
					);
					return true;
				},
			});
		} catch {
			// Commands API fallback ignored
		}
	}

	private registerWorkspaceEvents(): void {
		if (typeof editorManager?.on !== "function") return;
		editorManager.on("add-folder", this.workspaceListener);
		editorManager.on("remove-folder", this.workspaceListener);
		editorManager.on("switch-file", this.workspaceListener);
	}

	private unregisterWorkspaceEvents(): void {
		if (typeof editorManager?.off !== "function") return;
		editorManager.off("add-folder", this.workspaceListener);
		editorManager.off("remove-folder", this.workspaceListener);
		editorManager.off("switch-file", this.workspaceListener);
	}

	async destroy(): Promise<void> {
		this.unregisterWorkspaceEvents();

		try {
			const commands = acode.require("commands") as Acode.Commands;
			for (const name of COMMAND_NAMES) {
				commands.removeCommand(name);
			}
		} catch {
			// Ignore unmount cleanup errors
		}

		try {
			const sidebarApps = acode.require("sidebarapps") as Acode.SidebarApps;
			sidebarApps.remove(SIDEBAR_APP_ID);
		} catch {
			// Ignore unmount cleanup errors
		}

		this.sidebar?.dispose();
		this.sidebar = null;

		this.client?.dispose();
		this.client = null;

		if (this.registry) {
			await this.registry.dispose();
			this.registry = null;
		}
	}
}

if (window.acode) {
	const acodePlugin = new AcodePlugin();

	acode.setPluginInit(
		plugin.id,
		async (baseUrl, $page, { cacheFileUrl, cacheFile }) => {
			acodePlugin.baseUrl = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
			await acodePlugin.init($page, cacheFile, cacheFileUrl);
		},
		createPluginSettingsUI((key, value) => {
			acodePlugin.handleSettingChange(key, value);
		}),
	);

	acode.setPluginUnmount(plugin.id, () => {
		void acodePlugin.destroy();
	});
}
