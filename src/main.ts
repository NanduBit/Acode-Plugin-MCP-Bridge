import plugin from "../plugin.json";
import { McpBridgeServer } from "./bridge/server";
import { TunnelManager } from "./bridge/tunnel";
import { createPluginSettingsUI, loadSettings, saveSettings } from "./settings";
import { ToolRegistry } from "./tools/registry";
import type { McpBridgeSettings } from "./types";
import {
	buildClaudeConfigSnippet,
	copyToClipboard,
	McpSidebarPanel,
} from "./ui/sidebar";

const SIDEBAR_APP_ID = "mcp-bridge";
const ICON_NAME = "mcp-bridge-sidebar-icon";

// Boxicons v4.0.0 "link" icon (https://boxicons.com)
const MCP_ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" fill="currentColor" viewBox="0 0 24 24"><!--Boxicons v4.0.0 https://boxicons.com | License https://docs.boxicons.com/free--><path d="M19.97 11.84c.66-.66 1.02-1.53 1.02-2.46s-.36-1.8-1.02-2.46l-.04-.04a3.45 3.45 0 0 0-2.46-1.02c-.17 0-.34.03-.51.05.02-.17.05-.33.05-.51 0-.93-.36-1.8-1.02-2.46s-1.53-1.02-2.46-1.02-1.8.36-2.46 1.02L3.2 10.81a.694.694 0 0 0 .98.98l7.87-7.87c.39-.39.92-.61 1.47-.61A2.08 2.08 0 0 1 15.6 5.4c0 .56-.22 1.08-.61 1.48l-5.86 5.86-.08.08c-.27.27-.27.71 0 .98.14.14.31.2.49.2s.36-.07.49-.2l5.94-5.94a2.09 2.09 0 0 1 2.95 0l.04.04c.39.39.61.92.61 1.47s-.22 1.08-.61 1.48l-7.11 7.11c-.63.63-.63 1.66 0 2.29l1.46 1.46c.14.14.31.2.49.2s.36-.07.49-.2c.27-.27.27-.71 0-.98l-1.46-1.46a.235.235 0 0 1 0-.33l7.11-7.11Z"/><path d="M17.96 9.83a.694.694 0 0 0-.98-.98l-5.82 5.82c-.81.81-2.14.81-2.95 0s-.81-2.14 0-2.95l5.82-5.82a.694.694 0 0 0-.98-.98l-5.82 5.82a3.476 3.476 0 0 0 0 4.92c.68.68 1.57 1.02 2.46 1.02s1.78-.34 2.46-1.02l5.82-5.82Z"/></svg>`;

// acode.addIcon() injects `mask: url(...)` into CSS, so the SVG must be a data
// URI. Passing the raw SVG markup produces invalid CSS and renders as a square.
const MCP_ICON_DATA_URI = `data:image/svg+xml;base64,${btoa(MCP_ICON_SVG)}`;

const COMMAND_NAMES = [
	"mcp-bridge:start",
	"mcp-bridge:stop",
	"mcp-bridge:status",
	"mcp-bridge:copy-config",
	"mcp-bridge:tunnel-start",
	"mcp-bridge:tunnel-stop",
	"mcp-bridge:tunnel-copy-url",
];

class AcodePlugin {
	baseUrl = "";
	private settings: McpBridgeSettings = loadSettings();
	private registry: ToolRegistry | null = null;
	private server: McpBridgeServer | null = null;
	private tunnel: TunnelManager | null = null;
	private sidebar: McpSidebarPanel | null = null;
	private workspaceListener = () => {
		void this.sidebar?.refreshMeta();
	};

	async init(
		_page: Acode.WCPage,
		_cacheFile: Acode.FileSystem,
		_cacheFileUrl: string,
	): Promise<void> {
		this.settings = loadSettings();
		this.registry = new ToolRegistry(() => this.settings);
		this.server = new McpBridgeServer(() => this.settings, this.registry);
		this.tunnel = new TunnelManager(
			() => this.settings,
			(patch) => this.updateSettings(patch),
			(msg) => this.showToast(msg),
		);
		this.sidebar = new McpSidebarPanel(
			this.server,
			this.tunnel,
			() => this.settings,
			(patch) => this.updateSettings(patch),
		);

		this.registerSidebar();
		this.registerCommands();
		this.registerWorkspaceEvents();

		if (this.settings.autoStart) {
			this.server.start();
		}
		// Set up OpenSSH in Acode's Alpine terminal in the background so Start Tunnel is instant.
		this.tunnel.prepare();
	}

	handleSettingChange(key: keyof McpBridgeSettings, value: unknown): void {
		this.settings = saveSettings({
			[key]: value,
		} as Partial<McpBridgeSettings>);
		this.sidebar?.syncSettings();

		if (key === "port") {
			this.server?.restart();
			this.tunnel?.restart();
		} else if (
			key === "tunnelProvider" ||
			key === "tunnelCommand" ||
			key === "tunnelPublicUrl"
		) {
		}
	}

	private updateSettings(patch: Partial<McpBridgeSettings>): void {
		this.settings = saveSettings(patch);
		this.sidebar?.syncSettings();
		if ("port" in patch) {
			this.server?.restart();
			this.tunnel?.restart();
		}
	}

	private showToast(message: string): void {
		if (!this.settings.showStatusToasts) return;
		try {
			const toastFn = acode.require("toast") as Acode.Toast;
			toastFn(message, 2500);
		} catch {
			// Ignore toast failure
		}
	}

	private registerSidebar(): void {
		let iconClass = "link";

		try {
			if (typeof acode.addIcon === "function") {
				acode.addIcon(ICON_NAME, MCP_ICON_DATA_URI, { monochrome: true });
				iconClass = ICON_NAME;
			}
		} catch {
			// Fall back to Acode's built-in link icon on older builds
		}

		try {
			const sidebarApps = acode.require("sidebarapps") as Acode.SidebarApps;
			sidebarApps.add(
				iconClass,
				SIDEBAR_APP_ID,
				"MCP Server",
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
				name: "mcp-bridge:start",
				description: "MCP Bridge: Start MCP HTTP server",
				exec: () => {
					this.server?.start();
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:stop",
				description: "MCP Bridge: Stop MCP HTTP server",
				exec: () => {
					this.server?.stop();
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:status",
				description: "MCP Bridge: Show MCP server status",
				exec: () => {
					const snap = this.server?.getStatus();
					const alertFn = acode.require("alert") as Acode.Alert;
					alertFn(
						"MCP Server Status",
						snap
							? `State: ${snap.state}\nEndpoint: ${snap.url}\nCalls: ${snap.totalCalls}${snap.lastError ? `\nLast error: ${snap.lastError}` : ""}`
							: "Not initialized",
					);
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:copy-config",
				description: "MCP Bridge: Copy Claude MCP config snippet",
				exec: () => {
					const snippet = buildClaudeConfigSnippet(
						this.settings,
						this.tunnel?.getStatus().host,
					);
					void copyToClipboard(snippet).then((ok) => {
						const toastFn = acode.require("toast") as Acode.Toast;
						toastFn(
							ok ? "Copied MCP config snippet" : "Clipboard copy failed",
							2500,
						);
					});
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:tunnel-start",
				description: "MCP Bridge: Start Public Tunnel",
				exec: () => {
					this.server?.start();
					void this.tunnel?.start();
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:tunnel-stop",
				description: "MCP Bridge: Stop Public Tunnel",
				exec: () => {
					this.tunnel?.stop();
					return true;
				},
			});
			commands.addCommand({
				name: "mcp-bridge:tunnel-copy-url",
				description: "MCP Bridge: Copy public Tunnel MCP URL",
				exec: () => {
					const url = this.tunnel?.getStatus().publicUrl;
					if (!url) {
						this.showToast("Start the public tunnel first");
						return true;
					}
					void copyToClipboard(url).then((ok) => {
						const toastFn = acode.require("toast") as Acode.Toast;
						toastFn(
							ok ? "Copied public MCP URL" : "Clipboard copy failed",
							2500,
						);
					});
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

		this.tunnel?.dispose();
		this.tunnel = null;

		this.server?.dispose();
		this.server = null;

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
