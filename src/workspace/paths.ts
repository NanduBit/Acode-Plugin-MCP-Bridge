import type { WorkspaceRootInfo } from "../types";

export function getUrlUtil(): Acode.Url | null {
	try {
		return acode.require("url") as Acode.Url;
	} catch {
		return null;
	}
}

export function getFs(): Acode.FS {
	return acode.require("fs") as Acode.FS;
}

export function getHelpers(): Acode.Helpers | null {
	try {
		return acode.require("helpers") as Acode.Helpers;
	} catch {
		return null;
	}
}

export function getFileIndex(): Acode.FileIndex | null {
	try {
		const idx = acode.require("fileindex") as Acode.FileIndex | undefined;
		return idx && typeof idx.search === "function" ? idx : null;
	} catch {
		return null;
	}
}

export function getOpenFolderUtil(): Acode.OpenFolder | null {
	try {
		return acode.require("openfolder") as Acode.OpenFolder;
	} catch {
		return null;
	}
}

export function getWorkspaceRoots(): WorkspaceRootInfo[] {
	const folders = (typeof window !== "undefined" ? window.addedFolder : []) ?? [];
	return folders
		.filter((f) => f && typeof f.url === "string")
		.map((f) => ({
			id:
				typeof f.id === "string" && f.id.length > 0
					? f.id
					: f.url,
			name:
				typeof f.title === "string" && f.title.length > 0
					? f.title
					: f.url,
			url: f.url,
		}));
}

export function hasUriScheme(input: string): boolean {
	return /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(input) || input.startsWith("content:");
}

export function findWorkspaceRoot(rootHint?: string): WorkspaceRootInfo | null {
	const roots = getWorkspaceRoots();
	if (roots.length === 0) return null;

	if (!rootHint) {
		const activeUri = editorManager?.activeFile?.uri;
		if (activeUri) {
			const matching = roots.find((r) => isUriWithinRoot(activeUri, r.url));
			if (matching) return matching;
		}
		return roots[0];
	}

	const hint = typeof rootHint === "string" ? rootHint.trim() : "";
	if (!hint) return null;
	const normalized = hint.toLowerCase();
	return (
		roots.find((r) =>
			[r.id, r.name, r.url].some(
				(value) =>
					typeof value === "string" &&
					value.length > 0 &&
					value.toLowerCase() === normalized,
			),
		) ?? null
	);
}

export function isUriWithinRoot(uri: string, rootUrl: string): boolean {
	const cleanRoot = trimTrailingSlash(rootUrl);
	return uri === cleanRoot || uri.startsWith(`${cleanRoot}/`) || uri.startsWith(`${cleanRoot}%2F`);
}

export function trimTrailingSlash(value: string): string {
	const urlUtil = getUrlUtil();
	if (urlUtil?.trimSlash) return urlUtil.trimSlash(value);
	return value.replace(/\/+$/, "");
}

export function joinUri(base: string, ...parts: string[]): string {
	const cleaned = parts
		.map((p) => p.replace(/^\/+|\/+$/g, ""))
		.filter((p) => p.length > 0 && p !== ".");
	if (cleaned.length === 0) return base;

	const urlUtil = getUrlUtil();
	if (urlUtil?.join) {
		return urlUtil.join(base, ...cleaned);
	}
	return `${trimTrailingSlash(base)}/${cleaned.join("/")}`;
}

export function normalizeRelativePath(input: string): string {
	const normalized = input.replace(/\\/g, "/");
	const segments = normalized.split("/");
	const stack: string[] = [];
	for (const seg of segments) {
		if (!seg || seg === ".") continue;
		if (seg === "..") {
			if (stack.length > 0) stack.pop();
			else throw new Error(`Path escapes workspace root: ${input}`);
			continue;
		}
		stack.push(seg);
	}
	return stack.join("/");
}

export function resolveTargetUri(inputPath?: string, rootHint?: string): string {
	const raw = inputPath?.trim() ?? "";

	if (raw && hasUriScheme(raw)) {
		return raw;
	}

	if (raw.startsWith("/")) {
		return `file://${encodeURI(raw).replace(/#/g, "%23").replace(/\?/g, "%3F")}`;
	}

	const root = findWorkspaceRoot(rootHint);
	if (!root) {
		if (rootHint && hasUriScheme(rootHint)) {
			return raw ? joinUri(rootHint, normalizeRelativePath(raw)) : rootHint;
		}
		throw new Error(
			"No workspace folder is open in Acode. Open a folder in Acode or provide a full URI / absolute path.",
		);
	}

	if (!raw || raw === "." || raw === "./") {
		return root.url;
	}

	const rel = normalizeRelativePath(raw);
	return rel ? joinUri(root.url, rel) : root.url;
}

export function splitParentAndName(uri: string): { parent: string; name: string } {
	const trimmed = trimTrailingSlash(uri);
	const urlUtil = getUrlUtil();
	if (urlUtil?.dirname && urlUtil?.basename) {
		const name = urlUtil.basename(trimmed);
		const parent = urlUtil.dirname(trimmed);
		if (name && parent && parent !== trimmed) {
			return { parent, name };
		}
	}

	const idx = trimmed.lastIndexOf("/");
	if (idx <= 0) {
		throw new Error(`Cannot determine parent directory for: ${uri}`);
	}
	return {
		parent: trimmed.slice(0, idx),
		name: trimmed.slice(idx + 1),
	};
}

export function getRelativeDisplayPath(uri: string, rootUrl?: string): string {
	if (!rootUrl) return uri;
	const cleanRoot = trimTrailingSlash(rootUrl);
	if (uri === cleanRoot) return ".";
	if (uri.startsWith(`${cleanRoot}/`)) {
		return uri.slice(cleanRoot.length + 1);
	}
	try {
		const decodedUri = decodeURIComponent(uri);
		const decodedRoot = decodeURIComponent(cleanRoot);
		if (decodedUri.startsWith(`${decodedRoot}/`)) {
			return decodedUri.slice(decodedRoot.length + 1);
		}
	} catch {
		// Ignore malformed URI encoding
	}
	return uri;
}

export async function uriToShellPath(uri: string): Promise<string | null> {
	if (!uri) return null;
	if (uri.startsWith("/")) return uri;

	if (uri.startsWith("file://")) {
		try {
			const stripped = uri.replace(/^file:\/\//, "").split(/[?#]/)[0];
			return decodeURIComponent(stripped);
		} catch {
			return uri.replace(/^file:\/\//, "");
		}
	}

	const helpers = getHelpers();
	if (helpers?.toInternalUri) {
		try {
			const internal = await helpers.toInternalUri(uri);
			if (internal?.startsWith("file://")) {
				return decodeURIComponent(internal.replace(/^file:\/\//, "").split(/[?#]/)[0]);
			}
			if (internal?.startsWith("/")) {
				return internal;
			}
		} catch {
			// Not convertible (e.g. remote FTP/SFTP or scoped SAF URI)
		}
	}

	return null;
}

export function findOpenEditorFile(uri: string): Acode.EditorFile | null {
	const files = editorManager?.files ?? [];
	const urlUtil = getUrlUtil();
	const target = trimTrailingSlash(uri);
	for (const file of files) {
		if (!file.uri) continue;
		if (file.uri === uri || trimTrailingSlash(file.uri) === target) {
			return file;
		}
		if (urlUtil?.areSame && urlUtil.areSame(file.uri, uri)) {
			return file;
		}
	}
	return null;
}

export function readEditorBuffer(file: Acode.EditorFile): string {
	try {
		if (typeof file.session?.getValue === "function") {
			return file.session.getValue();
		}
	} catch {
		// Fallback below
	}
	return "";
}

export function writeEditorBuffer(file: Acode.EditorFile, content: string): void {
	if (typeof file.session?.setValue === "function") {
		file.session.setValue(content);
		file.isUnsaved = true;
		return;
	}
	throw new Error(`Unable to update editor buffer for ${file.filename || file.uri}`);
}

export function refreshSidebarFolder(uri?: string): void {
	try {
		const folders = window.addedFolder ?? [];
		for (const folder of folders) {
			if (!uri || isUriWithinRoot(uri, folder.url)) {
				folder.reload?.();
			}
		}
	} catch {
		// Non-fatal UI refresh failure
	}
}

export function shellQuote(value: string): string {
	return `'${value.replace(/'/g, `'\\''`)}'`;
}

export function globToRegExp(glob: string, caseSensitive = false): RegExp {
	const escaped = glob
		.trim()
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*\*/g, "\u0000")
		.replace(/\*/g, "[^/]*")
		.replace(/\?/g, "[^/]")
		.replace(/\u0000/g, ".*");
	return new RegExp(`^${escaped}$`, caseSensitive ? "" : "i");
}

export function matchesGlobs(
	candidate: string,
	globs: string[],
	caseSensitive = false,
): boolean {
	if (globs.length === 0) return true;
	const base = candidate.includes("/")
		? candidate.slice(candidate.lastIndexOf("/") + 1)
		: candidate;
	return globs.some((g) => {
		const re = globToRegExp(g, caseSensitive);
		return re.test(candidate) || (!g.includes("/") && re.test(base));
	});
}

export function parseGlobList(input?: string): string[] {
	if (!input || !input.trim()) return [];
	return input
		.split(/[\n,]/)
		.map((s) => s.trim())
		.filter(Boolean);
}

export function sliceLines(
	text: string,
	startLine?: number,
	endLine?: number,
): { content: string; totalLines: number; startLine: number; endLine: number } {
	const lines = text.split("\n");
	const totalLines = lines.length;
	const start =
		typeof startLine === "number" && startLine >= 1 ? Math.floor(startLine) : 1;
	const end =
		typeof endLine === "number" && endLine >= start
			? Math.min(totalLines, Math.floor(endLine))
			: totalLines;

	if (start > totalLines) {
		return { content: "", totalLines, startLine: start, endLine: end };
	}

	return {
		content: lines.slice(start - 1, end).join("\n"),
		totalLines,
		startLine: start,
		endLine: end,
	};
}
