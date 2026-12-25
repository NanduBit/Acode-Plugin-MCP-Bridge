import {
	findOpenEditorFile,
	findWorkspaceRoot,
	getFileIndex,
	getFs,
	getHelpers,
	getOpenFolderUtil,
	getRelativeDisplayPath,
	getWorkspaceRoots,
	matchesGlobs,
	parseGlobList,
	readEditorBuffer,
	refreshSidebarFolder,
	resolveTargetUri,
	sliceLines,
	splitParentAndName,
	writeEditorBuffer,
} from "../workspace/paths";

const DEFAULT_EXCLUDES = [
	"node_modules",
	".git",
	"dist",
	".next",
	".cache",
	"__pycache__",
];

const MAX_READ_BYTES = 512 * 1024;
const MAX_SEARCH_FILE_BYTES = 256 * 1024;

export interface ToolContext {
	confirmAction: (title: string, message: string) => Promise<boolean>;
	checkCapabilities: () => Promise<{
		executor: boolean;
		alpineInstalled: boolean;
		terminal: boolean;
		fileIndex: boolean;
		allowShellCommands: boolean;
	}>;
}

export async function toolWorkspaceInfo(ctx: ToolContext): Promise<unknown> {
	const roots = getWorkspaceRoots();
	const capabilities = await ctx.checkCapabilities();
	const openFiles = (editorManager?.files ?? []).map((f) => ({
		id: f.id,
		name: f.filename || f.name,
		uri: f.uri,
		isUnsaved: Boolean(f.isUnsaved),
		active: f.id === editorManager?.activeFile?.id,
	}));

	let appInfo: unknown = null;
	if (typeof system !== "undefined" && typeof system.getAppInfo === "function") {
		appInfo = await new Promise((resolve) => {
			try {
				system.getAppInfo(
					(info) => resolve(info),
					() => resolve(null),
				);
			} catch {
				resolve(null);
			}
		});
	}

	return {
		folders: roots,
		activeFile: editorManager?.activeFile?.uri ?? null,
		openFiles,
		capabilities,
		appInfo,
	};
}

export async function toolListDirectory(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pathArg = asOptionalString(args.path);
	const rootArg = asOptionalString(args.root);
	const recursive = Boolean(args.recursive);
	const includeHidden = Boolean(args.includeHidden);
	const maxDepth = clampInt(args.maxDepth, 1, 12, 4);
	const maxEntries = clampInt(args.maxEntries, 1, 2000, 500);

	const rootUri = resolveTargetUri(pathArg, rootArg);
	const workspaceRoot = findWorkspaceRoot(rootArg);
	const fs = getFs();
	const entries: Array<{
		name: string;
		path: string;
		url: string;
		type: "file" | "directory" | "link";
	}> = [];
	let truncated = false;

	const walk = async (dirUri: string, depth: number): Promise<void> => {
		if (entries.length >= maxEntries) {
			truncated = true;
			return;
		}
		const items = await fs(dirUri).lsDir();
		items.sort((a, b) => {
			if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
			return a.name.localeCompare(b.name);
		});

		for (const item of items) {
			if (entries.length >= maxEntries) {
				truncated = true;
				return;
			}
			if (!includeHidden && item.name.startsWith(".")) continue;
			if (
				recursive &&
				item.isDirectory &&
				DEFAULT_EXCLUDES.includes(item.name)
			) {
				continue;
			}

			entries.push({
				name: item.name,
				path: getRelativeDisplayPath(item.url, workspaceRoot?.url ?? rootUri),
				url: item.url,
				type: item.isDirectory
					? "directory"
					: item.isLink
						? "link"
						: "file",
			});

			if (recursive && item.isDirectory && depth < maxDepth) {
				await walk(item.url, depth + 1);
			}
		}
	};

	await walk(rootUri, 1);

	return {
		uri: rootUri,
		count: entries.length,
		truncated,
		entries,
	};
}

export async function toolReadFile(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pathArg = requireString(args.path, "path");
	const rootArg = asOptionalString(args.root);
	const preferDisk = Boolean(args.preferDisk);
	const startLine = asOptionalNumber(args.startLine);
	const endLine = asOptionalNumber(args.endLine);

	const uri = resolveTargetUri(pathArg, rootArg);
	const openFile = findOpenEditorFile(uri);
	let fullText: string;
	let source: "editor" | "disk" = "disk";

	if (openFile && !preferDisk) {
		fullText = readEditorBuffer(openFile);
		source = "editor";
	} else {
		const fs = getFs();
		fullText = await fs(uri).readFile("utf-8");
	}

	const truncatedBytes = fullText.length > MAX_READ_BYTES;
	const safeText = truncatedBytes ? fullText.slice(0, MAX_READ_BYTES) : fullText;
	const sliced = sliceLines(safeText, startLine, endLine);

	return {
		uri,
		source,
		isOpen: Boolean(openFile),
		isUnsaved: Boolean(openFile?.isUnsaved),
		totalLines: sliced.totalLines,
		startLine: sliced.startLine,
		endLine: sliced.endLine,
		size: fullText.length,
		truncated: truncatedBytes,
		content: sliced.content,
	};
}

async function ensureParentDirectories(uri: string): Promise<string> {
	const fs = getFs();
	const { parent, name } = splitParentAndName(uri);
	if (await fs(parent).exists()) {
		return parent;
	}

	const helpers = getHelpers();
	const roots = getWorkspaceRoots();
	const matchingRoot = roots.find(
		(r) => uri.startsWith(r.url) && uri !== r.url,
	);
	if (matchingRoot && helpers?.createFileStructure) {
		const rel = getRelativeDisplayPath(parent, matchingRoot.url);
		if (rel && rel !== "." && !rel.includes("://")) {
			await helpers.createFileStructure(matchingRoot.url, rel, false);
			return parent;
		}
	}

	const grand = splitParentAndName(parent);
	if (!(await fs(grand.parent).exists())) {
		await ensureParentDirectories(parent);
	}
	await fs(grand.parent).createDirectory(grand.name);
	if (!name) return parent;
	return parent;
}

export async function toolWriteFile(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pathArg = requireString(args.path, "path");
	const content = requireString(args.content, "content", true);
	const rootArg = asOptionalString(args.root);
	const openInEditor = Boolean(args.openInEditor);

	const uri = resolveTargetUri(pathArg, rootArg);
	const fs = getFs();
	const existed = await fs(uri).exists();

	if (existed) {
		await fs(uri).writeFile(content);
	} else {
		const parent = await ensureParentDirectories(uri);
		const { name } = splitParentAndName(uri);
		await fs(parent).createFile(name, content);
	}

	const openFile = findOpenEditorFile(uri);
	if (openFile) {
		writeEditorBuffer(openFile, content);
		openFile.isUnsaved = false;
	} else if (openInEditor && typeof acode.newEditorFile === "function") {
		const { name } = splitParentAndName(uri);
		await openUriInEditor(uri, name);
	}

	markFileIndexDirty(uri);
	refreshSidebarFolder(uri);

	return {
		uri,
		created: !existed,
		bytesWritten: content.length,
		lineCount: content.split("\n").length,
		updatedOpenTab: Boolean(openFile),
	};
}

export async function toolEditFile(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pathArg = requireString(args.path, "path");
	const newText = requireString(args.newText, "newText", true);
	const oldText = asOptionalString(args.oldText);
	const replaceAll = Boolean(args.replaceAll);
	const startLine = asOptionalNumber(args.startLine);
	const endLine = asOptionalNumber(args.endLine);
	const rootArg = asOptionalString(args.root);

	const uri = resolveTargetUri(pathArg, rootArg);
	const openFile = findOpenEditorFile(uri);
	const fs = getFs();
	const current = openFile ? readEditorBuffer(openFile) : await fs(uri).readFile("utf-8");

	let updated: string;
	let replacements = 0;

	if (typeof oldText === "string") {
		if (oldText.length === 0) {
			throw new Error("oldText cannot be empty when performing find-and-replace.");
		}
		const occurrences = countOccurrences(current, oldText);
		if (occurrences === 0) {
			throw new Error(
				`oldText not found in ${pathArg}. Read the file first to ensure an exact match.`,
			);
		}
		if (!replaceAll && occurrences > 1) {
			throw new Error(
				`oldText matched ${occurrences} times in ${pathArg}. Provide more context for a unique match or pass replaceAll: true.`,
			);
		}
		if (replaceAll) {
			updated = current.split(oldText).join(newText);
			replacements = occurrences;
		} else {
			const idx = current.indexOf(oldText);
			updated =
				current.slice(0, idx) + newText + current.slice(idx + oldText.length);
			replacements = 1;
		}
	} else if (typeof startLine === "number") {
		const lines = current.split("\n");
		const startIdx = Math.max(0, Math.floor(startLine) - 1);
		const endIdx =
			typeof endLine === "number"
				? Math.min(lines.length, Math.floor(endLine))
				: startIdx + 1;
		if (startIdx >= lines.length && startIdx > 0) {
			throw new Error(
				`startLine ${startLine} is past end of file (${lines.length} lines).`,
			);
		}
		const replacementLines = newText.split("\n");
		lines.splice(startIdx, Math.max(0, endIdx - startIdx), ...replacementLines);
		updated = lines.join("\n");
		replacements = 1;
	} else {
		throw new Error("Provide either oldText or startLine for edit_file.");
	}

	await fs(uri).writeFile(updated);
	if (openFile) {
		writeEditorBuffer(openFile, updated);
		openFile.isUnsaved = false;
	}

	markFileIndexDirty(uri);

	return {
		uri,
		replacements,
		previousLines: current.split("\n").length,
		newLines: updated.split("\n").length,
		updatedOpenTab: Boolean(openFile),
	};
}

export async function toolDeletePath(
	args: Record<string, unknown>,
	ctx: ToolContext,
): Promise<unknown> {
	const pathArg = requireString(args.path, "path");
	const rootArg = asOptionalString(args.root);
	const uri = resolveTargetUri(pathArg, rootArg);
	const fs = getFs();

	if (!(await fs(uri).exists())) {
		throw new Error(`Path does not exist: ${pathArg}`);
	}

	const allowed = await ctx.confirmAction(
		"MCP Bridge: Delete",
		`Allow AI agent to delete:\n${pathArg}`,
	);
	if (!allowed) {
		throw new Error("Delete cancelled by user.");
	}

	const openFile = findOpenEditorFile(uri);
	await fs(uri).delete();
	if (openFile) {
		await openFile.remove(true, { ignorePinned: true, silentPinned: true });
	}

	const openFolder = getOpenFolderUtil();
	openFolder?.removeItem?.(uri);
	markFileIndexDirty(uri);
	refreshSidebarFolder(uri);

	return { uri, deleted: true };
}

export async function toolMovePath(
	args: Record<string, unknown>,
): Promise<unknown> {
	const sourceArg = requireString(args.source, "source");
	const destArg = requireString(args.destination, "destination");
	const renameOnly = Boolean(args.renameOnly);
	const rootArg = asOptionalString(args.root);

	const sourceUri = resolveTargetUri(sourceArg, rootArg);
	const fs = getFs();

	let newUri: string;
	if (renameOnly) {
		newUri = await fs(sourceUri).renameTo(destArg);
	} else {
		const destUri = resolveTargetUri(destArg, rootArg);
		const destIsDir =
			(await fs(destUri).exists()) && (await fs(destUri).stat()).isDirectory;
		if (destIsDir) {
			newUri = await fs(sourceUri).moveTo(destUri);
		} else {
			const srcSplit = splitParentAndName(sourceUri);
			const dstSplit = splitParentAndName(destUri);
			if (srcSplit.parent === dstSplit.parent) {
				newUri = await fs(sourceUri).renameTo(dstSplit.name);
			} else {
				await ensureParentDirectories(destUri);
				const moved = await fs(sourceUri).moveTo(dstSplit.parent);
				newUri =
					srcSplit.name !== dstSplit.name
						? await fs(moved).renameTo(dstSplit.name)
						: moved;
			}
		}
	}

	const helpers = getHelpers();
	helpers?.updateUriOfAllActiveFiles?.(sourceUri, newUri);
	const openFolder = getOpenFolderUtil();
	const { name } = splitParentAndName(newUri);
	openFolder?.renameItem?.(sourceUri, newUri, name);
	markFileIndexDirty(sourceUri);
	markFileIndexDirty(newUri);
	refreshSidebarFolder(sourceUri);
	refreshSidebarFolder(newUri);

	return { sourceUri, destinationUri: newUri };
}

export async function toolCopyPath(
	args: Record<string, unknown>,
): Promise<unknown> {
	const sourceArg = requireString(args.source, "source");
	const destDirArg = requireString(args.destinationDir, "destinationDir");
	const rootArg = asOptionalString(args.root);

	const sourceUri = resolveTargetUri(sourceArg, rootArg);
	const destDirUri = resolveTargetUri(destDirArg, rootArg);
	const fs = getFs();

	const copiedUri = await fs(sourceUri).copyTo(destDirUri);
	refreshSidebarFolder(destDirUri);

	return { sourceUri, destinationUri: copiedUri };
}

export async function toolCreateDirectory(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pathArg = requireString(args.path, "path");
	const rootArg = asOptionalString(args.root);
	const uri = resolveTargetUri(pathArg, rootArg);
	const fs = getFs();

	if (await fs(uri).exists()) {
		return { uri, created: false };
	}

	const { parent, name } = splitParentAndName(uri);
	if (!(await fs(parent).exists())) {
		await ensureParentDirectories(uri);
	}
	const createdUri = await fs(parent).createDirectory(name);
	refreshSidebarFolder(uri);

	return { uri: createdUri || uri, created: true };
}

export async function toolStatPath(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pathArg = requireString(args.path, "path");
	const rootArg = asOptionalString(args.root);
	const uri = resolveTargetUri(pathArg, rootArg);
	const fs = getFs();

	const exists = await fs(uri).exists();
	if (!exists) {
		return { uri, exists: false };
	}

	// Acode's Android FS returns `length`/`lastModified` while other providers
	// return `size`/`modifiedDate`; normalize both shapes for MCP clients.
	const raw = (await fs(uri).stat()) as Acode.Stat & {
		length?: unknown;
		lastModified?: unknown;
	};
	const isDirectory = Boolean(raw.isDirectory);
	const rawSize =
		typeof raw.size === "number"
			? raw.size
			: typeof raw.length === "number"
				? raw.length
				: 0;
	const rawModified =
		raw.modifiedDate !== undefined ? raw.modifiedDate : raw.lastModified;
	let modifiedDate = 0;
	if (typeof rawModified === "number" && Number.isFinite(rawModified)) {
		modifiedDate = rawModified;
	} else if (typeof rawModified === "string" && rawModified) {
		const parsed = Date.parse(rawModified);
		if (!Number.isNaN(parsed)) modifiedDate = parsed;
	}
	const canRead = raw.canRead !== false;
	// On Android, Acode's stat() tests write access by opening the URI as an
	// output stream, which always fails for directories. Treat readable
	// directories as writable rather than reporting a false negative.
	const canWrite = isDirectory
		? raw.canWrite === true || canRead
		: raw.canWrite !== false;

	return {
		uri,
		exists: true,
		name: raw.name,
		type: isDirectory ? "directory" : raw.isLink ? "link" : "file",
		size: rawSize,
		modifiedDate,
		canRead,
		canWrite,
	};
}

export async function toolSearchFiles(
	args: Record<string, unknown>,
): Promise<unknown> {
	const query = requireString(args.query, "query");
	const rootArg = asOptionalString(args.root);
	const isRegex = Boolean(args.isRegex);
	const caseSensitive = Boolean(args.caseSensitive);
	const includeGlobs = parseGlobList(asOptionalString(args.include));
	const excludeGlobs = parseGlobList(asOptionalString(args.exclude));
	const maxResults = clampInt(args.maxResults, 1, 500, 100);

	const root = findWorkspaceRoot(rootArg);
	if (!root) {
		throw new Error("No workspace folder is open in Acode to search.");
	}

	const fileIndex = getFileIndex();
	if (fileIndex?.supports?.(root.url)) {
		try {
			const overlays: Record<string, string> = {};
			for (const f of editorManager?.files ?? []) {
				if (f.isUnsaved && f.uri) {
					overlays[f.uri] = readEditorBuffer(f);
				}
			}

			const matches: Array<{
				path: string;
				url: string;
				line: number;
				column: number;
				text: string;
			}> = [];

			const handle = fileIndex.search(
				{
					mode: "search",
					roots: [root.url],
					search: query,
					overlays,
					batchResults: true,
					options: {
						regExp: isRegex,
						caseSensitive,
						include: includeGlobs.join(","),
						exclude: excludeGlobs.join(","),
					},
				},
				(event) => {
					if (matches.length >= maxResults) return;
					const batches =
						event.type === "search-results"
							? event.data
							: event.type === "search-result"
								? [event.data]
								: [];
					for (const item of batches) {
						const entry = item.file as { url?: string; path?: string; name?: string };
						const url = entry?.url ?? "";
						const rel = entry?.path ?? getRelativeDisplayPath(url, root.url);
						for (const m of item.matches ?? []) {
							if (matches.length >= maxResults) break;
							matches.push({
								path: rel,
								url,
								line: m.position?.start?.line ?? 0,
								column: m.position?.start?.column ?? 0,
								text: m.line ?? m.match ?? "",
							});
						}
					}
				},
			);

			await handle.result;
			return {
				engine: "fileIndex",
				root: root.url,
				count: matches.length,
				truncated: matches.length >= maxResults,
				matches,
			};
		} catch {
			// Fall through to JS recursive search
		}
	}

	const regex = isRegex
		? new RegExp(query, caseSensitive ? "g" : "gi")
		: new RegExp(escapeRegExp(query), caseSensitive ? "g" : "gi");

	const fs = getFs();
	const helpers = getHelpers();
	const matches: Array<{
		path: string;
		url: string;
		line: number;
		column: number;
		text: string;
	}> = [];
	let filesScanned = 0;

	const walk = async (dirUri: string, depth: number): Promise<void> => {
		if (matches.length >= maxResults || depth > 8 || filesScanned > 1500) return;
		const items = await fs(dirUri).lsDir();
		for (const item of items) {
			if (matches.length >= maxResults || filesScanned > 1500) return;
			if (item.isDirectory) {
				if (DEFAULT_EXCLUDES.includes(item.name) || item.name.startsWith(".")) {
					continue;
				}
				await walk(item.url, depth + 1);
				continue;
			}

			const rel = getRelativeDisplayPath(item.url, root.url);
			if (includeGlobs.length > 0 && !matchesGlobs(rel, includeGlobs)) continue;
			if (excludeGlobs.length > 0 && matchesGlobs(rel, excludeGlobs)) continue;
			if (helpers?.isBinary?.(item.name)) continue;

			filesScanned++;
			try {
				const openFile = findOpenEditorFile(item.url);
				let text: string;
				if (openFile) {
					text = readEditorBuffer(openFile);
				} else {
					const stat = await fs(item.url).stat();
					if (stat.size > MAX_SEARCH_FILE_BYTES) continue;
					text = await fs(item.url).readFile("utf-8");
				}
				if (text.includes("\0")) continue;

				const lines = text.split("\n");
				for (let i = 0; i < lines.length; i++) {
					regex.lastIndex = 0;
					const m = regex.exec(lines[i]);
					if (m) {
						matches.push({
							path: rel,
							url: item.url,
							line: i + 1,
							column: m.index + 1,
							text: lines[i].slice(0, 300),
						});
						if (matches.length >= maxResults) return;
					}
				}
			} catch {
				// Skip unreadable files
			}
		}
	};

	await walk(root.url, 1);

	return {
		engine: "fs-fallback",
		root: root.url,
		filesScanned,
		count: matches.length,
		truncated: matches.length >= maxResults,
		matches,
	};
}

export async function toolFindFiles(
	args: Record<string, unknown>,
): Promise<unknown> {
	const pattern = requireString(args.pattern, "pattern");
	const rootArg = asOptionalString(args.root);
	const includeDirectories = Boolean(args.includeDirectories);
	const maxResults = clampInt(args.maxResults, 1, 1000, 200);

	const root = findWorkspaceRoot(rootArg);
	if (!root) {
		throw new Error("No workspace folder is open in Acode.");
	}

	const isGlob = /[*?]/.test(pattern);
	const lower = pattern.toLowerCase();

	const fileIndex = getFileIndex();
	if (fileIndex?.supports?.(root.url) && !isGlob) {
		try {
			const res = await fileIndex.query({
				roots: [root.url],
				text: pattern,
				includeDirectories,
				limit: maxResults,
			});
			return {
				engine: "fileIndex",
				root: root.url,
				count: res.entries.length,
				hasMore: res.hasMore,
				files: res.entries.map((e) => ({
					name: e.name,
					path: e.path,
					url: e.url,
					type: e.isDirectory ? "directory" : "file",
					size: e.size,
				})),
			};
		} catch {
			// Fall back to recursive walk
		}
	}

	const fs = getFs();
	const results: Array<{
		name: string;
		path: string;
		url: string;
		type: "file" | "directory";
	}> = [];
	let truncated = false;

	const walk = async (dirUri: string, depth: number): Promise<void> => {
		if (results.length >= maxResults || depth > 10) {
			if (results.length >= maxResults) truncated = true;
			return;
		}
		const items = await fs(dirUri).lsDir();
		for (const item of items) {
			if (results.length >= maxResults) {
				truncated = true;
				return;
			}
			if (item.isDirectory && DEFAULT_EXCLUDES.includes(item.name)) continue;

			const rel = getRelativeDisplayPath(item.url, root.url);
			const matched = isGlob
				? matchesGlobs(rel, [pattern])
				: rel.toLowerCase().includes(lower) ||
					item.name.toLowerCase().includes(lower);

			if (matched && (includeDirectories || !item.isDirectory)) {
				results.push({
					name: item.name,
					path: rel,
					url: item.url,
					type: item.isDirectory ? "directory" : "file",
				});
			}

			if (item.isDirectory) {
				await walk(item.url, depth + 1);
			}
		}
	};

	await walk(root.url, 1);

	return {
		engine: "fs-fallback",
		root: root.url,
		count: results.length,
		truncated,
		files: results,
	};
}

export async function openUriInEditor(
	uri: string,
	name?: string,
): Promise<Acode.EditorFile> {
	const existing = findOpenEditorFile(uri);
	if (existing) {
		existing.makeActive();
		return existing;
	}

	const EditorFileCtor = acode.require("editorfile") as typeof Acode.EditorFile;
	const filename = name ?? splitParentAndName(uri).name;
	const file = new EditorFileCtor(filename, { uri });
	file.makeActive();

	// Wait briefly for Acode to load the file content if it's still loading
	if (file.loading && !file.loaded) {
		await new Promise<void>((resolve) => {
			let settled = false;
			const done = () => {
				if (settled) return;
				settled = true;
				resolve();
			};
			file.on("loadEnd", done);
			file.on("loadError", done);
			setTimeout(done, 4000);
		});
	}

	return file;
}

function markFileIndexDirty(uri: string): void {
	const fileIndex = getFileIndex();
	if (fileIndex?.markDirty) {
		void fileIndex.markDirty([uri]).catch(() => undefined);
	}
}

function countOccurrences(haystack: string, needle: string): number {
	let count = 0;
	let pos = 0;
	while ((pos = haystack.indexOf(needle, pos)) !== -1) {
		count++;
		pos += needle.length;
	}
	return count;
}

function escapeRegExp(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function requireString(
	value: unknown,
	name: string,
	allowEmpty = false,
): string {
	if (typeof value !== "string") {
		throw new Error(`Missing or invalid string argument: ${name}`);
	}
	if (!allowEmpty && value.length === 0) {
		throw new Error(`Argument "${name}" cannot be empty.`);
	}
	return value;
}

function asOptionalString(value: unknown): string | undefined {
	return typeof value === "string" ? value : undefined;
}

function asOptionalNumber(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value)
		? value
		: undefined;
}

function clampInt(
	value: unknown,
	min: number,
	max: number,
	fallback: number,
): number {
	const num = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(num)) return fallback;
	return Math.min(max, Math.max(min, Math.floor(num)));
}
