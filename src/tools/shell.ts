import type { CommandBackend, ManagedProcessInfo } from "../types";
import {
	findWorkspaceRoot,
	resolveTargetUri,
	shellQuote,
	uriToShellPath,
} from "../workspace/paths";
import type { ToolContext } from "./files";

const MAX_OUTPUT_CHARS = 120 * 1024;
const MAX_PROCESS_BUFFER_CHARS = 256 * 1024;

interface ManagedProcess {
	id: string;
	uuid: string;
	command: string;
	cwd: string | null;
	alpine: boolean;
	startedAt: number;
	endedAt: number | null;
	running: boolean;
	exitCode: number | null;
	buffer: string;
	droppedChars: number;
}

export class ShellManager {
	private processes = new Map<string, ManagedProcess>();
	private counter = 0;

	constructor(private getBackend: () => CommandBackend) {}

	hasExecutor(): boolean {
		return (
			typeof Executor !== "undefined" &&
			typeof Executor.start === "function"
		);
	}

	async isAlpineInstalled(): Promise<boolean> {
		try {
			const termGlobal = (globalThis as unknown as { Terminal?: Terminal })
				.Terminal;
			if (termGlobal && typeof termGlobal.isInstalled === "function") {
				return Boolean(await termGlobal.isInstalled());
			}
		} catch {
			// Ignore probe failures
		}
		return false;
	}

	private async resolveAlpine(requested?: CommandBackend): Promise<boolean> {
		const mode = requested ?? this.getBackend();
		if (mode === "alpine") return true;
		if (mode === "android") return false;
		return this.isAlpineInstalled();
	}

	private async resolveCwd(cwdArg?: string): Promise<string | null> {
		if (cwdArg && cwdArg.trim()) {
			const trimmed = cwdArg.trim();
			if (trimmed.startsWith("/")) return trimmed;
			if (trimmed.startsWith("~/")) return trimmed;
			try {
				const uri = resolveTargetUri(trimmed);
				const shellPath = await uriToShellPath(uri);
				if (shellPath) return shellPath;
			} catch {
				// Might be a workspace root name
				const root = findWorkspaceRoot(trimmed);
				if (root) {
					return uriToShellPath(root.url);
				}
			}
			return trimmed;
		}

		const root = findWorkspaceRoot();
		if (root) {
			return uriToShellPath(root.url);
		}
		return null;
	}

	private buildCommand(command: string, cwd: string | null): string {
		if (!cwd) return command;
		const cdTarget = cwd.startsWith("~/")
			? `"$HOME"/${shellQuote(cwd.slice(2))}`
			: shellQuote(cwd);
		return `cd ${cdTarget} && (${command})`;
	}

	async runCommand(
		args: Record<string, unknown>,
		ctx: ToolContext,
		allowShell: boolean,
	): Promise<unknown> {
		if (!allowShell) {
			throw new Error(
				"Shell command execution is disabled in MCP Bridge settings.",
			);
		}
		if (!this.hasExecutor()) {
			throw new Error(
				"Acode Executor API is not available in this version of Acode.",
			);
		}

		const command =
			typeof args.command === "string" ? args.command.trim() : "";
		if (!command) throw new Error("Missing required argument: command");

		const allowed = await ctx.confirmAction(
			"MCP Bridge: Run Command",
			`Allow AI agent to execute:\n${command}`,
		);
		if (!allowed) {
			throw new Error("Command execution cancelled by user.");
		}

		const shellArg = parseBackend(args.shell);
		const alpine = await this.resolveAlpine(shellArg);
		const cwd = await this.resolveCwd(
			typeof args.cwd === "string" ? args.cwd : undefined,
		);
		const timeoutMs =
			typeof args.timeoutMs === "number" && Number.isFinite(args.timeoutMs)
				? Math.min(600000, Math.max(1000, Math.floor(args.timeoutMs)))
				: 120000;

		const wrapped = this.buildCommand(command, cwd);
		const startedAt = Date.now();
		let stdout = "";
		let stderr = "";
		let exitCode: number | null = null;
		let timedOut = false;

		await new Promise<void>((resolve, reject) => {
			let uuid = "";
			let settled = false;

			const finish = (err?: unknown) => {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				if (err) reject(err);
				else resolve();
			};

			const timer = setTimeout(() => {
				timedOut = true;
				if (uuid) {
					void Executor.stop(uuid).catch(() => undefined);
				}
				finish();
			}, timeoutMs);

			Executor.start(
				wrapped,
				(type, data) => {
					if (type === "stdout") {
						if (stdout.length < MAX_OUTPUT_CHARS) {
							stdout += data.slice(0, MAX_OUTPUT_CHARS - stdout.length);
						}
					} else if (type === "stderr") {
						if (stderr.length < MAX_OUTPUT_CHARS) {
							stderr += data.slice(0, MAX_OUTPUT_CHARS - stderr.length);
						}
					} else if (type === "exit") {
						const parsed = Number.parseInt(String(data).trim(), 10);
						exitCode = Number.isFinite(parsed) ? parsed : null;
						finish();
					} else if (data) {
						if (stdout.length < MAX_OUTPUT_CHARS) {
							stdout += data.slice(0, MAX_OUTPUT_CHARS - stdout.length);
						}
					}
				},
				alpine,
			)
				.then((id) => {
					uuid = id;
				})
				.catch((err) => finish(err));
		});

		return {
			command,
			cwd,
			backend: alpine ? "alpine" : "android",
			exitCode,
			timedOut,
			durationMs: Date.now() - startedAt,
			stdout,
			stderr,
			truncated:
				stdout.length >= MAX_OUTPUT_CHARS || stderr.length >= MAX_OUTPUT_CHARS,
		};
	}

	async startProcess(
		args: Record<string, unknown>,
		ctx: ToolContext,
		allowShell: boolean,
	): Promise<unknown> {
		if (!allowShell) {
			throw new Error(
				"Shell command execution is disabled in MCP Bridge settings.",
			);
		}
		if (!this.hasExecutor()) {
			throw new Error("Acode Executor API is not available.");
		}

		const command =
			typeof args.command === "string" ? args.command.trim() : "";
		if (!command) throw new Error("Missing required argument: command");

		const allowed = await ctx.confirmAction(
			"MCP Bridge: Start Background Process",
			`Allow AI agent to start:\n${command}`,
		);
		if (!allowed) {
			throw new Error("Process start cancelled by user.");
		}

		const alpine = await this.resolveAlpine(parseBackend(args.shell));
		const cwd = await this.resolveCwd(
			typeof args.cwd === "string" ? args.cwd : undefined,
		);
		const wrapped = this.buildCommand(command, cwd);
		const id = `proc_${++this.counter}`;

		const proc: ManagedProcess = {
			id,
			uuid: "",
			command,
			cwd,
			alpine,
			startedAt: Date.now(),
			endedAt: null,
			running: true,
			exitCode: null,
			buffer: "",
			droppedChars: 0,
		};

		const uuid = await Executor.start(
			wrapped,
			(type, data) => {
				if (type === "exit") {
					proc.running = false;
					proc.endedAt = Date.now();
					const parsed = Number.parseInt(String(data).trim(), 10);
					proc.exitCode = Number.isFinite(parsed) ? parsed : null;
					return;
				}
				const chunk = type === "stderr" ? `[stderr] ${data}` : data;
				proc.buffer += chunk;
				if (proc.buffer.length > MAX_PROCESS_BUFFER_CHARS) {
					const overflow = proc.buffer.length - MAX_PROCESS_BUFFER_CHARS;
					proc.buffer = proc.buffer.slice(overflow);
					proc.droppedChars += overflow;
				}
			},
			alpine,
		);

		proc.uuid = uuid;
		this.processes.set(id, proc);

		return this.toInfo(proc);
	}

	async readProcessOutput(args: Record<string, unknown>): Promise<unknown> {
		const proc = this.requireProcess(args.id);
		const sinceOffset =
			typeof args.sinceOffset === "number" && args.sinceOffset >= 0
				? Math.floor(args.sinceOffset)
				: undefined;
		const tailLines =
			typeof args.tailLines === "number" && args.tailLines > 0
				? Math.floor(args.tailLines)
				: undefined;
		const clear = Boolean(args.clear);

		const totalChars = proc.droppedChars + proc.buffer.length;
		let output = proc.buffer;

		if (sinceOffset !== undefined) {
			const localOffset = Math.max(0, sinceOffset - proc.droppedChars);
			output = proc.buffer.slice(localOffset);
		} else if (tailLines !== undefined) {
			const lines = output.split("\n");
			output = lines.slice(-tailLines).join("\n");
		}

		if (clear) {
			proc.droppedChars = totalChars;
			proc.buffer = "";
		}

		return {
			...this.toInfo(proc),
			nextOffset: totalChars,
			output,
		};
	}

	async writeProcessInput(args: Record<string, unknown>): Promise<unknown> {
		const proc = this.requireProcess(args.id);
		if (!proc.running) {
			throw new Error(`Process ${proc.id} is not running.`);
		}
		const input = typeof args.input === "string" ? args.input : undefined;
		if (input === undefined) throw new Error("Missing required argument: input");
		await Executor.write(proc.uuid, input);
		return { id: proc.id, written: input.length };
	}

	async stopProcess(args: Record<string, unknown>): Promise<unknown> {
		const proc = this.requireProcess(args.id);
		if (proc.running) {
			await Executor.stop(proc.uuid);
			proc.running = false;
			proc.endedAt = Date.now();
		}
		return this.toInfo(proc);
	}

	listProcesses(): unknown {
		return {
			count: this.processes.size,
			processes: [...this.processes.values()].map((p) => this.toInfo(p)),
		};
	}

	async stopAll(): Promise<void> {
		const tasks: Promise<unknown>[] = [];
		for (const proc of this.processes.values()) {
			if (proc.running && proc.uuid && this.hasExecutor()) {
				proc.running = false;
				proc.endedAt = Date.now();
				tasks.push(Executor.stop(proc.uuid).catch(() => undefined));
			}
		}
		await Promise.all(tasks);
	}

	private requireProcess(id: unknown): ManagedProcess {
		if (typeof id !== "string" || !this.processes.has(id)) {
			throw new Error(`Unknown process id: ${String(id)}`);
		}
		return this.processes.get(id)!;
	}

	private toInfo(proc: ManagedProcess): ManagedProcessInfo {
		return {
			id: proc.id,
			uuid: proc.uuid,
			command: proc.command,
			cwd: proc.cwd,
			alpine: proc.alpine,
			startedAt: proc.startedAt,
			endedAt: proc.endedAt,
			running: proc.running,
			exitCode: proc.exitCode,
			outputLength: proc.droppedChars + proc.buffer.length,
		};
	}
}

export function getTerminalModule(): TerminalApi | null {
	try {
		const mod = acode.require("terminal") as unknown as TerminalApi | undefined;
		return mod && typeof mod.create === "function" ? mod : null;
	} catch {
		return null;
	}
}

interface TerminalApi {
	create(options?: Record<string, unknown>): Promise<{
		id: string;
		name: string;
	}>;
	getAll(): Map<string, { id: string; name: string }> | Record<string, unknown>;
	write(id: string, data: string): void;
}

export function toolTerminalList(): unknown {
	const term = getTerminalModule();
	if (!term) {
		throw new Error("Acode terminal module is not available.");
	}
	const all = term.getAll();
	const list: Array<{ id: string; name: string }> = [];
	if (all instanceof Map) {
		for (const [id, item] of all.entries()) {
			list.push({ id, name: item?.name ?? id });
		}
	} else if (all && typeof all === "object") {
		for (const [id, item] of Object.entries(all)) {
			const name =
				typeof item === "object" && item !== null && "name" in item
					? String((item as { name: unknown }).name)
					: id;
			list.push({ id, name });
		}
	}
	return { count: list.length, terminals: list };
}

export async function toolTerminalOpen(
	args: Record<string, unknown>,
	ctx: ToolContext,
	allowShell: boolean,
): Promise<unknown> {
	if (!allowShell) {
		throw new Error(
			"Shell command execution is disabled in MCP Bridge settings.",
		);
	}
	const term = getTerminalModule();
	if (!term) {
		throw new Error("Acode terminal module is not available.");
	}
	const command =
		typeof args.command === "string" && args.command.trim()
			? args.command.trim()
			: undefined;

	if (command) {
		const allowed = await ctx.confirmAction(
			"MCP Bridge: Open Terminal & Run",
			`Allow AI agent to open a terminal and run:\n${command}`,
		);
		if (!allowed) {
			throw new Error("Terminal command cancelled by user.");
		}
	}

	const created = await term.create({
		name: typeof args.name === "string" ? args.name : "MCP Terminal",
		serverMode: args.serverMode !== false,
	});

	if (command) {
		setTimeout(() => {
			try {
				term.write(created.id, `${command}\r`);
			} catch {
				// Terminal may have closed before write
			}
		}, 600);
	}

	return { id: created.id, name: created.name, command: command ?? null };
}

export async function toolTerminalWrite(
	args: Record<string, unknown>,
	ctx: ToolContext,
	allowShell: boolean,
): Promise<unknown> {
	if (!allowShell) {
		throw new Error(
			"Shell command execution is disabled in MCP Bridge settings.",
		);
	}
	const term = getTerminalModule();
	if (!term) {
		throw new Error("Acode terminal module is not available.");
	}
	const id = typeof args.id === "string" ? args.id : "";
	const data = typeof args.data === "string" ? args.data : "";
	if (!id) throw new Error("Missing required argument: id");
	if (!data) throw new Error("Missing required argument: data");

	const allowed = await ctx.confirmAction(
		"MCP Bridge: Write to Terminal",
		`Allow AI agent to send input to terminal ${id}:\n${data}`,
	);
	if (!allowed) {
		throw new Error("Terminal write cancelled by user.");
	}

	const submit = args.submit !== false;
	term.write(id, submit && !/[\r\n]$/.test(data) ? `${data}\r` : data);
	return { id, written: data.length, submitted: submit };
}

function parseBackend(value: unknown): CommandBackend | undefined {
	if (value === "auto" || value === "alpine" || value === "android") {
		return value;
	}
	return undefined;
}
