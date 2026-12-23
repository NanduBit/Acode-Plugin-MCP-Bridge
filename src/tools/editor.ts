import {
	findOpenEditorFile,
	readEditorBuffer,
	resolveTargetUri,
	sliceLines,
	writeEditorBuffer,
} from "../workspace/paths";
import { openUriInEditor } from "./files";

export function toolGetOpenFiles(): unknown {
	const activeId = editorManager?.activeFile?.id;
	const files = (editorManager?.files ?? []).map((file) => ({
		id: file.id,
		name: file.filename || file.name,
		uri: file.uri,
		isUnsaved: Boolean(file.isUnsaved),
		readOnly: Boolean(file.readOnly),
		pinned: Boolean(file.pinned),
		active: file.id === activeId,
		paneId: file.paneId ?? null,
	}));

	return {
		count: files.length,
		activeFileId: activeId ?? null,
		files,
	};
}

export function toolGetActiveEditor(args: Record<string, unknown>): unknown {
	const file = editorManager?.activeFile;
	if (!file) {
		return { active: false, file: null };
	}

	const includeContent = args.includeContent !== false;
	const startLine =
		typeof args.startLine === "number" ? args.startLine : undefined;
	const endLine = typeof args.endLine === "number" ? args.endLine : undefined;
	const editor = editorManager?.editor;

	const cursor = safeCall(() => editor?.getCursorPosition?.()) ?? null;
	const selectionText = safeCall(() => editor?.getCopyText?.()) ?? "";
	const selectionRange = safeCall(() => editor?.selection?.getRange?.()) ?? null;
	const modeRaw = safeCall(() => file.session?.getMode?.());
	const mode =
		typeof modeRaw === "string"
			? modeRaw
			: typeof modeRaw === "object" && modeRaw !== null
				? ((modeRaw as { id?: string; $id?: string }).id ??
					(modeRaw as { $id?: string }).$id ??
					null)
				: null;

	const fullText = readEditorBuffer(file);
	const sliced = includeContent
		? sliceLines(fullText, startLine, endLine)
		: null;

	return {
		active: true,
		id: file.id,
		name: file.filename || file.name,
		uri: file.uri,
		isUnsaved: Boolean(file.isUnsaved),
		readOnly: Boolean(file.readOnly),
		mode,
		cursor,
		selection: {
			text: selectionText,
			range: selectionRange,
		},
		totalLines: fullText.split("\n").length,
		...(sliced
			? {
					startLine: sliced.startLine,
					endLine: sliced.endLine,
					content: sliced.content,
				}
			: {}),
	};
}

export async function toolOpenFile(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pathArg = typeof args.path === "string" ? args.path : "";
	if (!pathArg) throw new Error("Missing required argument: path");
	const rootArg = typeof args.root === "string" ? args.root : undefined;

	const uri = resolveTargetUri(pathArg, rootArg);
	const file = await openUriInEditor(uri);

	const line = typeof args.line === "number" ? Math.max(1, Math.floor(args.line)) : undefined;
	const column =
		typeof args.column === "number" ? Math.max(1, Math.floor(args.column)) : 1;

	if (line !== undefined) {
		editorManager?.editor?.gotoLine?.(line, Math.max(0, column - 1), true);
	}

	return {
		id: file.id,
		name: file.filename || file.name,
		uri: file.uri,
		line: line ?? null,
		column: line !== undefined ? column : null,
	};
}

export async function toolSaveFile(
	args: Record<string, unknown>,
): Promise<unknown> {
	const saveAll = Boolean(args.saveAll);
	if (saveAll) {
		const saved: string[] = [];
		for (const file of editorManager?.files ?? []) {
			if (file.isUnsaved) {
				const ok = await file.save();
				if (ok) saved.push(file.uri || file.filename);
			}
		}
		return { savedCount: saved.length, saved };
	}

	const target = resolveEditorTarget(args);
	const ok = await target.save();
	return { uri: target.uri, name: target.filename, saved: ok };
}

export async function toolCloseFile(
	args: Record<string, unknown>,
): Promise<unknown> {
	const force = Boolean(args.force);
	const target = resolveEditorTarget(args);
	const closed = await target.remove(force, {
		ignorePinned: force,
		silentPinned: true,
	});
	return { uri: target.uri, closed: Boolean(closed) };
}

export async function toolEditorInsert(
	args: Record<string, unknown>,
): Promise<unknown> {
	const text = typeof args.text === "string" ? args.text : undefined;
	if (text === undefined) throw new Error("Missing required argument: text");
	const mode = args.mode === "replace_all" ? "replace_all" : "insert";
	const save = Boolean(args.save);

	const file = editorManager?.activeFile;
	if (!file) throw new Error("No active editor file.");

	if (mode === "replace_all") {
		writeEditorBuffer(file, text);
	} else {
		editorManager.editor.insert(text);
		file.isUnsaved = true;
	}

	if (save) {
		await file.save();
	}

	return {
		uri: file.uri,
		mode,
		saved: save,
		isUnsaved: Boolean(file.isUnsaved),
	};
}

export function toolGotoLine(args: Record<string, unknown>): unknown {
	const line = typeof args.line === "number" ? args.line : NaN;
	if (!Number.isFinite(line) || line < 1) {
		throw new Error("Argument 'line' must be a positive integer.");
	}
	const column =
		typeof args.column === "number" && args.column >= 1
			? Math.floor(args.column)
			: 1;
	const file = editorManager?.activeFile;
	if (!file) throw new Error("No active editor file.");

	editorManager.editor.gotoLine(Math.floor(line), column - 1, true);
	editorManager.editor.focus?.();

	return { uri: file.uri, line: Math.floor(line), column };
}

export function toolListAcodeCommands(args: Record<string, unknown>): unknown {
	const filter =
		typeof args.filter === "string" ? args.filter.trim().toLowerCase() : "";
	const commandsMod = acode.require("commands") as Acode.Commands;
	const all = commandsMod?.registry?.list?.() ?? [];
	const filtered = all
		.filter((cmd) => {
			if (!filter) return true;
			return (
				cmd.name.toLowerCase().includes(filter) ||
				(cmd.description ?? "").toLowerCase().includes(filter)
			);
		})
		.map((cmd) => ({
			name: cmd.name,
			description: cmd.description ?? "",
			key: cmd.key ?? null,
			readOnly: Boolean(cmd.readOnly),
		}));

	return { count: filtered.length, commands: filtered };
}

export function toolRunAcodeCommand(args: Record<string, unknown>): unknown {
	const name = typeof args.name === "string" ? args.name.trim() : "";
	if (!name) throw new Error("Missing required argument: name");

	const commandsMod = acode.require("commands") as Acode.Commands;
	if (commandsMod?.registry?.execute) {
		const executed = commandsMod.registry.execute(
			name,
			editorManager?.editor,
			args.args,
		);
		return { name, executed: Boolean(executed) };
	}

	const executed = acode.exec(name, args.args);
	return { name, executed: Boolean(executed) };
}

export async function toolShowNotification(
	args: Record<string, unknown>,
): Promise<unknown> {
	const message = typeof args.message === "string" ? args.message : "";
	if (!message) throw new Error("Missing required argument: message");
	const kind = args.kind === "alert" ? "alert" : "toast";

	if (kind === "alert") {
		const title =
			typeof args.title === "string" && args.title.trim()
				? args.title.trim()
				: "MCP Bridge";
		const alertFn = acode.require("alert") as Acode.Alert;
		alertFn(title, message);
	} else {
		const toastFn = acode.require("toast") as Acode.Toast;
		toastFn(message, 4000);
	}

	return { shown: true, kind };
}

function resolveEditorTarget(args: Record<string, unknown>): Acode.EditorFile {
	const pathArg = typeof args.path === "string" ? args.path : undefined;
	const rootArg = typeof args.root === "string" ? args.root : undefined;

	if (pathArg) {
		const uri = resolveTargetUri(pathArg, rootArg);
		const found = findOpenEditorFile(uri);
		if (!found) {
			throw new Error(`File is not open in Acode: ${pathArg}`);
		}
		return found;
	}

	const active = editorManager?.activeFile;
	if (!active) {
		throw new Error("No active editor file.");
	}
	return active;
}

function safeCall<T>(fn: () => T): T | undefined {
	try {
		return fn();
	} catch {
		return undefined;
	}
}
