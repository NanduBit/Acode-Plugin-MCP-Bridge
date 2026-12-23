import type { BridgeStatusSnapshot, McpBridgeClient } from "../bridge/client";
import type { ToolRegistry } from "../tools/registry";
import { MCP_TOOLS } from "../tools/schema";
import type { ActivityLogEntry, McpBridgeSettings } from "../types";
import { getWorkspaceRoots } from "../workspace/paths";

const STYLE_ID = "acode-mcp-bridge-styles";

export function buildClaudeConfigSnippet(settings: McpBridgeSettings): string {
	let port = "8765";
	try {
		const url = new URL(settings.serverUrl);
		if (url.port) port = url.port;
	} catch {
		// Use default port
	}

	const env: Record<string, string> = {
		MCP_BRIDGE_PORT: port,
	};
	if (settings.authToken) {
		env.MCP_BRIDGE_TOKEN = settings.authToken;
	}

	return JSON.stringify(
		{
			mcpServers: {
				"acode-mcp-bridge": {
					command: "node",
					args: ["<path-to-repo>/mcp-server/index.mjs"],
					env,
				},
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
	private connectBtn: HTMLButtonElement | null = null;
	private urlEl: HTMLElement | null = null;
	private metaEl: HTMLElement | null = null;
	private logEl: HTMLElement | null = null;
	private autoConnectInput: HTMLInputElement | null = null;
	private allowShellInput: HTMLInputElement | null = null;
	private confirmInput: HTMLInputElement | null = null;

	constructor(
		private client: McpBridgeClient,
		private registry: ToolRegistry,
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
			el("span", "mcp-title", "MCP Bridge"),
			el("span", "mcp-subtitle", `${MCP_TOOLS.length} tools`),
		);
		this.statusEl = el("div", "mcp-status-badge", "Disconnected");
		header.append(titleWrap, this.statusEl);

		this.errorEl = el("div", "mcp-error");
		this.errorEl.style.display = "none";

		const connCard = el("div", "mcp-card");
		const urlRow = el("div", "mcp-row");
		this.urlEl = el("code", "mcp-url", this.getSettings().serverUrl);
		const editUrlBtn = button("Edit", "mcp-btn mcp-btn-sm", () =>
			this.promptServerUrl(),
		);
		urlRow.append(this.urlEl, editUrlBtn);

		const actionsRow = el("div", "mcp-actions");
		this.connectBtn = button("Connect", "mcp-btn mcp-btn-primary", () => {
			const state = this.client.getStatus().state;
			if (state === "connected" || state === "connecting") {
				this.client.disconnect();
			} else {
				this.client.connect();
			}
		});
		const tokenBtn = button("Token", "mcp-btn", () => this.promptAuthToken());
		const copyBtn = button("Copy MCP Config", "mcp-btn", () => {
			void this.copyConfig();
		});
		actionsRow.append(this.connectBtn, tokenBtn, copyBtn);
		connCard.append(urlRow, actionsRow);

		const togglesCard = el("div", "mcp-card");
		togglesCard.append(el("div", "mcp-section-label", "Controls"));
		const settings = this.getSettings();
		const autoRow = toggleRow("Auto-connect", settings.autoConnect, (checked) => {
			this.updateSettings({ autoConnect: checked });
		});
		this.autoConnectInput = autoRow.input;
		const shellRow = toggleRow(
			"Allow shell & processes",
			settings.allowShellCommands,
			(checked) => {
				this.updateSettings({ allowShellCommands: checked });
				void this.client.sendHello();
			},
		);
		this.allowShellInput = shellRow.input;
		const confirmRow = toggleRow(
			"Confirm delete / shell",
			settings.confirmDestructive,
			(checked) => {
				this.updateSettings({ confirmDestructive: checked });
			},
		);
		this.confirmInput = confirmRow.input;
		togglesCard.append(autoRow.row, shellRow.row, confirmRow.row);

		const infoCard = el("div", "mcp-card");
		infoCard.append(el("div", "mcp-section-label", "Environment"));
		this.metaEl = el("div", "mcp-meta", "Loading...");
		infoCard.append(this.metaEl);

		const logCard = el("div", "mcp-card mcp-log-card");
		const logHead = el("div", "mcp-log-head");
		logHead.append(
			el("span", "mcp-section-label", "Activity"),
			button("Clear", "mcp-btn mcp-btn-sm", () => this.client.clearLogs()),
		);
		this.logEl = el("div", "mcp-log-list");
		logCard.append(logHead, this.logEl);

		container.append(header, this.errorEl, connCard, togglesCard, infoCard, logCard);

		this.unsubscribers.push(
			this.client.onStatus((snap) => this.renderStatus(snap)),
			this.client.onLog((entries) => this.renderLogs(entries)),
		);
		void this.refreshMeta();
	}

	syncSettings(): void {
		const s = this.getSettings();
		if (this.urlEl) this.urlEl.textContent = s.serverUrl;
		if (this.autoConnectInput) this.autoConnectInput.checked = s.autoConnect;
		if (this.allowShellInput) this.allowShellInput.checked = s.allowShellCommands;
		if (this.confirmInput) this.confirmInput.checked = s.confirmDestructive;
		void this.refreshMeta();
	}

	async refreshMeta(): Promise<void> {
		if (!this.metaEl) return;
		const caps = await this.registry.getCapabilities();
		const roots = getWorkspaceRoots();
		const openCount = editorManager?.files?.length ?? 0;

		const rows = [
			`Folders: ${roots.length}`,
			`Open tabs: ${openCount}`,
			`Executor: ${caps.executor ? "Yes" : "No"}`,
			`Alpine: ${caps.alpineInstalled ? "Installed" : "Not installed"}`,
			`FileIndex: ${caps.fileIndex ? "Yes" : "Fallback"}`,
		];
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
				connected: "Connected",
				connecting: "Connecting...",
				disconnected: "Disconnected",
				error: "Error",
			};
			this.statusEl.textContent = labels[snap.state] ?? snap.state;
			this.statusEl.dataset.state = snap.state;
		}
		if (this.urlEl) {
			this.urlEl.textContent = snap.serverUrl;
		}
		if (this.connectBtn) {
			const active = snap.state === "connected" || snap.state === "connecting";
			this.connectBtn.textContent = active ? "Disconnect" : "Connect";
			this.connectBtn.classList.toggle("mcp-btn-danger", active);
			this.connectBtn.classList.toggle("mcp-btn-primary", !active);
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

	private async promptServerUrl(): Promise<void> {
		const promptFn = acode.require("prompt") as Acode.Prompt;
		const next = await promptFn(
			"Bridge WebSocket URL",
			this.getSettings().serverUrl,
			"url",
			{
				placeholder: "ws://127.0.0.1:8765/acode",
				match: /^wss?:\/\/.+/i,
			},
		);
		if (!next) return;
		this.updateSettings({ serverUrl: next.trim() });
		this.syncSettings();
		this.client.reconnect();
	}

	private async promptAuthToken(): Promise<void> {
		const promptFn = acode.require("prompt") as Acode.Prompt;
		const next = await promptFn(
			"Bridge Auth Token (leave empty to clear)",
			this.getSettings().authToken,
			"text",
			{ placeholder: "Optional shared secret" },
		);
		if (next === null || next === undefined) return;
		this.updateSettings({ authToken: next.trim() });
		const toastFn = acode.require("toast") as Acode.Toast;
		toastFn(next.trim() ? "Auth token updated" : "Auth token cleared", 2000);
		if (this.client.getStatus().state === "connected") {
			this.client.reconnect();
		}
	}

	private async copyConfig(): Promise<void> {
		const snippet = buildClaudeConfigSnippet(this.getSettings());
		const ok = await copyToClipboard(snippet);
		const toastFn = acode.require("toast") as Acode.Toast;
		toastFn(
			ok
				? "Copied MCP config snippet to clipboard"
				: "Could not copy — check clipboard permissions",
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
.mcp-status-badge[data-state="connected"] {
	color: #4ade80;
	border-color: rgba(74,222,128,0.45);
	background: rgba(74,222,128,0.12);
}
.mcp-status-badge[data-state="connecting"] {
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
.mcp-url {
	flex: 1;
	font-size: 11px;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
	opacity: 0.9;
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
.mcp-toggle {
	display: flex;
	align-items: center;
	justify-content: space-between;
	gap: 8px;
	font-size: 11px;
	cursor: pointer;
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

function toggleRow(
	label: string,
	checked: boolean,
	onChange: (value: boolean) => void,
): { row: HTMLLabelElement; input: HTMLInputElement } {
	const row = el("label", "mcp-toggle");
	const span = el("span", "", label);
	const input = document.createElement("input");
	input.type = "checkbox";
	input.checked = checked;
	input.addEventListener("change", () => onChange(input.checked));
	row.append(span, input);
	return { row, input };
}
