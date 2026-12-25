import {
	buildClaudeCodeCommand,
	type BridgeStatusSnapshot,
	type McpBridgeServer,
} from "../bridge/server";
import type { TunnelManager, TunnelStatusSnapshot } from "../bridge/tunnel";
import { getMcpEndpoint } from "../settings";
import { MCP_TOOLS } from "../tools/schema";
import type { ActivityLogEntry, McpBridgeSettings } from "../types";

const STYLE_ID = "acode-mcp-bridge-styles";

export function buildClaudeConfigSnippet(
	settings: McpBridgeSettings,
	publicHost?: string | null,
): string {
	const url = publicHost
		? `${publicHost.replace(/\/$/, "")}/mcp`
		: getMcpEndpoint(settings.port);
	const entry: Record<string, unknown> = {
		type: "http",
		url,
	};
// no-sign-in: omit Authorization header

	return JSON.stringify(
		{
			mcpServers: {
				"Acode MCP": entry,
			},
		},
		null,
		2,
	);
}

export async function copyToClipboard(text: string): Promise<boolean> {
	try {
		if (navigator.clipboard?.writeText) {
			await navigator.clipboard.writeText(text);
			return true;
		}
	} catch {
		// Fallback to execCommand
	}

	try {
		const textarea = document.createElement("textarea");
		textarea.value = text;
		textarea.style.position = "fixed";
		textarea.style.opacity = "0";
		document.body.appendChild(textarea);
		textarea.select();
		const ok = document.execCommand("copy");
		textarea.remove();
		return ok;
	} catch {
		return false;
	}
}

export class McpSidebarPanel {
	private unsubscribers: Array<() => void> = [];
	private container: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private errorEl: HTMLElement | null = null;
	private startBtn: HTMLButtonElement | null = null;
	private urlEl: HTMLElement | null = null;
	private cliEl: HTMLElement | null = null;
	private tunnelStatusEl: HTMLElement | null = null;
	private tunnelErrorEl: HTMLElement | null = null;
	private tunnelUrlEl: HTMLElement | null = null;
	private tunnelCliEl: HTMLElement | null = null;
	private tunnelBtn: HTMLButtonElement | null = null;
	private metaEl: HTMLElement | null = null;
	private logEl: HTMLElement | null = null;

	constructor(
		private server: McpBridgeServer,
		private tunnel: TunnelManager,
		private getSettings: () => McpBridgeSettings,
		private updateSettings: (patch: Partial<McpBridgeSettings>) => void,
	) {}

	mount(container: HTMLElement): void {
		this.injectStyles();
		this.container = container;
		container.classList.add("mcp-bridge-sidebar");
		container.innerHTML = "";

		const header = el("div", "mcp-header");
		const titleWrap = el("div", "mcp-title-wrap");
		titleWrap.append(
			el("span", "mcp-title", "MCP Server"),
			el("span", "mcp-subtitle", `${MCP_TOOLS.length} tools`),
		);
		this.statusEl = el("div", "mcp-status-badge", "Stopped");
		header.append(titleWrap, this.statusEl);

		this.errorEl = el("div", "mcp-error");
		this.errorEl.style.display = "none";

		const connCard = el("div", "mcp-card");
		const urlRow = el("div", "mcp-row");
		this.urlEl = el("code", "mcp-url", getMcpEndpoint(this.getSettings().port));
		urlRow.append(
			this.urlEl,
			button("Port", "mcp-btn mcp-btn-sm", () => void this.promptPort()),
		);

		const actionsRow = el("div", "mcp-actions");
		this.startBtn = button("Start", "mcp-btn mcp-btn-primary", () => {
			const state = this.server.getStatus().state;
			if (state === "running" || state === "starting") {
				this.server.stop();
			} else {
				this.server.start();
			}
		});
		actionsRow.append(
			this.startBtn,
			button("Copy Config", "mcp-btn", () => void this.copyConfig()),
		);

		const cliRow = el("div", "mcp-row");
		this.cliEl = el("code", "mcp-cli", buildClaudeCodeCommand(this.getSettings()));
		cliRow.append(
			this.cliEl,
			button("Copy CLI", "mcp-btn mcp-btn-sm", () => void this.copyCli()),
		);

		connCard.append(urlRow, actionsRow, cliRow);

		const tunnelCard = el("div", "mcp-card");
		const tunnelHead = el("div", "mcp-header");
		tunnelHead.append(
			el("span", "mcp-section-label", "Public Tunnel"),
			(this.tunnelStatusEl = el("div", "mcp-status-badge", "Off")),
		);
		this.tunnelErrorEl = el("div", "mcp-error");
		this.tunnelErrorEl.style.display = "none";

		const tunnelUrlRow = el("div", "mcp-row");
		this.tunnelUrlEl = el("code", "mcp-url", "Not started");
		tunnelUrlRow.append(
			this.tunnelUrlEl,
			button("Copy URL", "mcp-btn mcp-btn-sm", () => void this.copyTunnelUrl()),
		);

		const tunnelActions = el("div", "mcp-actions");
		this.tunnelBtn = button("Start Tunnel", "mcp-btn mcp-btn-primary", () => {
			const state = this.tunnel.getStatus().state;
			if (state === "active" || state === "starting") {
				this.tunnel.stop();
			} else {
				this.server.start();
				void this.tunnel.start();
			}
		});
		tunnelActions.append(
			this.tunnelBtn,
			button("Tunnel Config", "mcp-btn", () => void this.copyConfig()),
		);

		const tunnelCliRow = el("div", "mcp-row");
		this.tunnelCliEl = el("code", "mcp-cli", "");
		tunnelCliRow.append(
			this.tunnelCliEl,
			button("Copy CLI", "mcp-btn mcp-btn-sm", () => void this.copyCli()),
		);

		tunnelCard.append(
			tunnelHead,
			this.tunnelErrorEl,
			tunnelUrlRow,
			tunnelActions,
			tunnelCliRow,
		);

		const infoCard = el("div", "mcp-card");
		infoCard.append(el("div", "mcp-section-label", "Environment"));
		this.metaEl = el("div", "mcp-meta", "Loading...");
		infoCard.append(this.metaEl);

		const logCard = el("div", "mcp-card mcp-log-card");
		const logHead = el("div", "mcp-log-head");
		logHead.append(
			el("span", "mcp-section-label", "Activity"),
			button("Clear", "mcp-btn mcp-btn-sm", () => this.server.clearLogs()),
		);
		this.logEl = el("div", "mcp-log-list");
		logCard.append(logHead, this.logEl);

		container.append(
			header,
			this.errorEl,
			connCard,
			tunnelCard,
			infoCard,
			logCard,
		);

		this.unsubscribers.push(
			this.server.onStatus((snap) => this.renderStatus(snap)),
			this.server.onLog((entries) => this.renderLogs(entries)),
			this.tunnel.onStatus((snap) => this.renderTunnelStatus(snap)),
		);
		void this.refreshMeta();
	}

	syncSettings(): void {
		const s = this.getSettings();
		const tunnel = this.tunnel.getStatus();
		if (this.urlEl) this.urlEl.textContent = getMcpEndpoint(s.port);
		if (this.cliEl) {
			this.cliEl.textContent = buildClaudeCodeCommand(s, tunnel.host);
		}
			void this.refreshMeta();
	}

	async refreshMeta(): Promise<void> {
		if (!this.metaEl) return;
		const rows = await this.server.getEnvironmentSummary();
		this.metaEl.innerHTML = "";
		for (const line of rows) {
			this.metaEl.append(el("div", "mcp-meta-item", line));
		}
	}

	dispose(): void {
		for (const unsub of this.unsubscribers) unsub();
		this.unsubscribers = [];
		const styleEl = document.getElementById(STYLE_ID);
		styleEl?.remove();
		if (this.container) {
			this.container.innerHTML = "";
			this.container.classList.remove("mcp-bridge-sidebar");
		}
		this.container = null;
	}

	private renderStatus(snap: BridgeStatusSnapshot): void {
		if (this.statusEl) {
			const labels: Record<string, string> = {
				running: "Running",
				starting: "Starting...",
				stopped: "Stopped",
				error: "Error",
			};
			this.statusEl.textContent = labels[snap.state] ?? snap.state;
			this.statusEl.dataset.state = snap.state;
		}
		if (this.urlEl) {
			this.urlEl.textContent = snap.url;
		}
		if (this.startBtn) {
			const active = snap.state === "running" || snap.state === "starting";
			this.startBtn.textContent = active ? "Stop" : "Start";
			this.startBtn.classList.toggle("mcp-btn-danger", active);
			this.startBtn.classList.toggle("mcp-btn-primary", !active);
		}
		if (this.errorEl) {
			if (snap.lastError) {
				this.errorEl.textContent = snap.lastError;
				this.errorEl.style.display = "block";
			} else {
				this.errorEl.style.display = "none";
			}
		}
	}

	private renderTunnelStatus(snap: TunnelStatusSnapshot): void {
		const labels: Record<string, string> = {
			active: "Live",
			installing: "Installing...",
			starting: "Starting...",
			stopped: "Off",
			error: "Error",
		};
		if (this.tunnelStatusEl) {
			this.tunnelStatusEl.textContent = labels[snap.state] ?? snap.state;
			this.tunnelStatusEl.dataset.state = snap.state;
		}
		if (this.tunnelUrlEl) {
			this.tunnelUrlEl.textContent =
				snap.publicUrl ??
				(snap.state === "installing"
					? "Setting up tunnel..."
					: snap.state === "starting"
						? "Creating tunnel..."
						: "Not started");
		}
		if (this.tunnelBtn) {
			const active =
				snap.state === "active" ||
				snap.state === "starting" ||
				snap.state === "installing";
			this.tunnelBtn.textContent = active ? "Stop Tunnel" : "Start Tunnel";
			this.tunnelBtn.classList.toggle("mcp-btn-danger", active);
			this.tunnelBtn.classList.toggle("mcp-btn-primary", !active);
		}
		if (this.tunnelErrorEl) {
			if (snap.lastError) {
				this.tunnelErrorEl.textContent = snap.lastError;
				this.tunnelErrorEl.style.display = "block";
			} else {
				this.tunnelErrorEl.style.display = "none";
			}
		}
		if (this.cliEl) {
			this.cliEl.textContent = buildClaudeCodeCommand(
				this.getSettings(),
				snap.host,
			);
		}
		if (this.tunnelCliEl) {
			this.tunnelCliEl.textContent = buildClaudeCodeCommand(
				this.getSettings(),
				snap.host,
			);
		}
	}

	private renderLogs(entries: ActivityLogEntry[]): void {
		if (!this.logEl) return;
		this.logEl.innerHTML = "";
		if (entries.length === 0) {
			this.logEl.append(el("div", "mcp-empty", "No tool calls yet."));
			return;
		}

		for (const entry of entries.slice(0, 40)) {
			const item = el("div", `mcp-log-item ${entry.ok ? "ok" : "err"}`);
			const top = el("div", "mcp-log-top");
			top.append(
				el("span", "mcp-log-tool", entry.tool),
				el("span", "mcp-log-time", `${entry.durationMs}ms`),
			);
			item.append(top);
			if (entry.summary) {
				item.append(el("div", "mcp-log-summary", entry.summary));
			}
			this.logEl.append(item);
		}
	}

	private async promptPort(): Promise<void> {
		const promptFn = acode.require("prompt") as Acode.Prompt;
		const next = await promptFn(
			"MCP HTTP Port (1-65535)",
			String(this.getSettings().port),
			"number",
			{
				placeholder: "8765",
				match: /^\d+$/,
				test: (value) => {
					const n = Number(value);
					return Number.isInteger(n) && n >= 1 && n <= 65535;
				},
			},
		);
		if (!next) return;
		const port = Number(next);
		if (!Number.isInteger(port) || port < 1 || port > 65535) return;
		this.updateSettings({ port });
		this.syncSettings();
	}

	private async copyConfig(): Promise<void> {
		const snippet = buildClaudeConfigSnippet(
			this.getSettings(),
			this.tunnel.getStatus().host,
		);
		await this.copyWithToast(snippet, "Copied MCP config snippet to clipboard");
	}

	private async copyCli(): Promise<void> {
		const cmd = buildClaudeCodeCommand(
			this.getSettings(),
			this.tunnel.getStatus().host,
		);
		await this.copyWithToast(cmd, "Copied Claude Code command");
	}

	private async copyTunnelUrl(): Promise<void> {
		const url = this.tunnel.getStatus().publicUrl;
		if (!url) {
			const toastFn = acode.require("toast") as Acode.Toast;
			toastFn("Start the tunnel first", 2000);
			return;
		}
		await this.copyWithToast(url, "Copied public MCP URL");
	}

	private async copyWithToast(text: string, success: string): Promise<void> {
		const ok = await copyToClipboard(text);
		const toastFn = acode.require("toast") as Acode.Toast;
		toastFn(
			ok ? success : "Could not copy — check clipboard permissions",
			2500,
		);
	}

	private injectStyles(): void {
		if (document.getElementById(STYLE_ID)) return;
		const style = document.createElement("style");
		style.id = STYLE_ID;
		style.textContent = `
.mcp-bridge-sidebar {
	display: flex;
	flex-direction: column;
	gap: 8px;
	padding: 10px;
	color: var(--primary-text-color, #e5e7eb);
	font-size: 12px;
	height: 100%;
	box-sizing: border-box;
	overflow-y: auto;
}
.mcp-header {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
}
.mcp-title-wrap {
	display: flex;
	flex-direction: column;
}
.mcp-title {
	font-size: 14px;
	font-weight: 600;
}
.mcp-subtitle {
	font-size: 11px;
	opacity: 0.7;
}
.mcp-status-badge {
	padding: 2px 8px;
	border-radius: 999px;
	font-size: 10px;
	font-weight: 600;
	border: 1px solid var(--border-color, rgba(255,255,255,0.18));
	background: rgba(148,163,184,0.18);
}
.mcp-status-badge[data-state="running"],
.mcp-status-badge[data-state="active"] {
	color: #4ade80;
	border-color: rgba(74,222,128,0.45);
	background: rgba(74,222,128,0.12);
}
.mcp-status-badge[data-state="starting"],
.mcp-status-badge[data-state="installing"] {
	color: #facc15;
	border-color: rgba(250,204,21,0.45);
	background: rgba(250,204,21,0.12);
}
.mcp-status-badge[data-state="error"] {
	color: #f87171;
	border-color: rgba(248,113,113,0.45);
	background: rgba(248,113,113,0.12);
}
.mcp-error {
	padding: 6px 8px;
	border-radius: 6px;
	font-size: 11px;
	color: #fca5a5;
	background: rgba(239,68,68,0.15);
	border: 1px solid rgba(239,68,68,0.35);
	word-break: break-word;
}
.mcp-card {
	background: var(--secondary-color, rgba(255,255,255,0.04));
	border: 1px solid var(--border-color, rgba(255,255,255,0.12));
	border-radius: 8px;
	padding: 8px;
	display: flex;
	flex-direction: column;
	gap: 6px;
}
.mcp-section-label {
	font-size: 10px;
	font-weight: 600;
	text-transform: uppercase;
	letter-spacing: 0.05em;
	opacity: 0.7;
}
.mcp-row {
	display: flex;
	align-items: center;
	gap: 6px;
}
.mcp-url, .mcp-cli {
	flex: 1;
	font-size: 11px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	opacity: 0.9;
}
.mcp-cli {
	font-size: 10px;
	opacity: 0.7;
}
.mcp-actions {
	display: flex;
	flex-wrap: wrap;
	gap: 6px;
}
.mcp-btn {
	background: transparent;
	color: inherit;
	border: 1px solid var(--border-color, rgba(255,255,255,0.22));
	border-radius: 6px;
	padding: 5px 9px;
	font-size: 11px;
	cursor: pointer;
}
.mcp-btn-sm {
	padding: 2px 7px;
	font-size: 10px;
}
.mcp-btn-primary {
	background: var(--active-color, #3b82f6);
	border-color: transparent;
	color: #fff;
}
.mcp-btn-danger {
	background: rgba(239,68,68,0.2);
	border-color: rgba(239,68,68,0.5);
	color: #fca5a5;
}
.mcp-meta {
	display: grid;
	grid-template-columns: 1fr 1fr;
	gap: 4px 8px;
	font-size: 11px;
	opacity: 0.85;
}
.mcp-log-card {
	flex: 1;
	min-height: 120px;
}
.mcp-log-head {
	display: flex;
	align-items: center;
	justify-content: space-between;
}
.mcp-log-list {
	display: flex;
	flex-direction: column;
	gap: 4px;
	overflow-y: auto;
	max-height: 260px;
}
.mcp-log-item {
	padding: 4px 6px;
	border-radius: 5px;
	border-left: 3px solid #4ade80;
	background: rgba(255,255,255,0.03);
}
.mcp-log-item.err {
	border-left-color: #f87171;
}
.mcp-log-top {
	display: flex;
	justify-content: space-between;
	font-weight: 600;
	font-size: 11px;
}
.mcp-log-time {
	opacity: 0.65;
	font-weight: 400;
}
.mcp-log-summary {
	font-size: 10px;
	opacity: 0.75;
	word-break: break-all;
}
.mcp-empty {
	font-size: 11px;
	opacity: 0.6;
}
`;
		document.head.appendChild(style);
	}
}

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	className: string,
	text?: string,
): HTMLElementTagNameMap[K] {
	const node = document.createElement(tag);
	node.className = className;
	if (text !== undefined) node.textContent = text;
	return node;
}

function button(
	label: string,
	className: string,
	onClick: () => void,
): HTMLButtonElement {
	const btn = el("button", className, label);
	btn.type = "button";
	btn.addEventListener("click", onClick);
	return btn;
}
