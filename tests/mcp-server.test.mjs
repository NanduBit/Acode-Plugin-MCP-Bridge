import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after, before } from "node:test";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const ROOT = process.cwd();
const BUNDLE = path.join(
	os.tmpdir(),
	`acode-mcp-server-test-${process.pid}.mjs`,
);
const ICON_BASE64 = fs.readFileSync(path.join(ROOT, "icon.png")).toString("base64");
const ICON_DATA_URI = `data:image/png;base64,${ICON_BASE64}`;
const PLUGIN = JSON.parse(fs.readFileSync(path.join(ROOT, "plugin.json"), "utf8"));
const TOOLS = JSON.parse(
	fs.readFileSync(path.join(ROOT, "src/tools/tools.json"), "utf8"),
);

let serverModule;

before(async () => {
	await esbuild.build({
		entryPoints: [path.join(ROOT, "src/bridge/server.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		target: "node20",
		outfile: BUNDLE,
		loader: { ".png": "dataurl" },
		logLevel: "silent",
	});
	serverModule = await import(pathToFileURL(BUNDLE).href);
	({
		McpBridgeServer,
		SERVER_NAME,
		SERVER_VERSION,
		SERVER_ICON,
		SERVER_ICON_MIME_TYPE,
		SUPPORTED_PROTOCOL_VERSIONS,
		handleMcpRequest,
	} = serverModule);
});

after(() => {
	fs.rmSync(BUNDLE, { force: true });
});

let McpBridgeServer;
let SERVER_NAME;
let SERVER_VERSION;
let SERVER_ICON;
let SERVER_ICON_MIME_TYPE;
let SUPPORTED_PROTOCOL_VERSIONS;
let handleMcpRequest;

function baseSettings(patch = {}) {
	return {
		port: 8765,
		autoStart: true,
		tunnelProvider: "ssh-auto",
		tunnelCommand: "",
		tunnelPublicUrl: "",
		allowShellCommands: true,
		confirmDestructive: false,
		commandBackend: "auto",
		maxLogEntries: 150,
		showStatusToasts: false,
		...patch,
	};
}

function createRegistry(handler = async (name, args) => ({ ok: true, name, args })) {
	const calls = [];
	return {
		calls,
		async dispatch(name, args) {
			calls.push({ name, args });
			return handler(name, args);
		},
		async getCapabilities() {
			return {
				executor: false,
				alpineInstalled: false,
				terminal: false,
				fileIndex: false,
				allowShellCommands: true,
			};
		},
	};
}

function createMockNativeFactory() {
	const state = {
		instance: null,
		instanceCount: 0,
		stopCount: 0,
		handler: null,
		responses: new Map(),
		seq: 0,
	};
	const factory = (port, onSuccess, onError) => {
		const instance = {
			port,
			send(reqId, response, onSuccess) {
				state.responses.set(reqId, response);
				onSuccess?.();
			},
			stop(onSuccess) {
				state.stopCount++;
				onSuccess?.();
			},
			setOnRequestHandler(onRequest, onErrorHandler) {
				state.handler = onRequest;
				state.onError = onErrorHandler;
			},
		};
		state.instance = instance;
		state.instanceCount++;
		state.port = port;
		state.onSuccess = onSuccess;
		state.onStartError = onError;
		return instance;
	};
	factory.state = state;
	factory.request = async (req) => {
		const requestId = req.requestId ?? `req-${++state.seq}`;
		state.responses.delete(requestId);
		state.handler({
			requestId,
			path: "/mcp",
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "",
			...req,
		});
		for (let i = 0; i < 200; i++) {
			if (state.responses.has(requestId)) {
				const response = state.responses.get(requestId);
				state.responses.delete(requestId);
				return response;
			}
			await new Promise((resolve) => setTimeout(resolve, 1));
		}
		throw new Error(`Timed out waiting for response to ${requestId}`);
	};
	return factory;
}

function createServerHarness(settingsPatch = {}) {
	let settings = baseSettings(settingsPatch);
	const registry = createRegistry();
	const factory = createMockNativeFactory();
	const server = new McpBridgeServer(
		() => settings,
		registry,
		factory,
	);
	return {
		server,
		registry,
		factory,
		getSettings: () => settings,
		setSettings: (patch) => {
			settings = { ...settings, ...patch };
		},
	};
}

async function postJson(factory, body, headers = {}) {
	const response = await factory.request({
		method: "POST",
		path: "/mcp",
		headers: { "content-type": "application/json", ...headers },
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
	return {
		status: response.status,
		headers: response.headers,
		body: response.body,
		json: () => JSON.parse(response.body),
	};
}

test("initialize reports Acode MCP serverInfo with icon.png as an MCP icon", async () => {
	assert.equal(SERVER_NAME, "Acode MCP");
	assert.equal(SERVER_VERSION, PLUGIN.version);
	assert.equal(SERVER_ICON, ICON_DATA_URI);
	assert.equal(SERVER_ICON_MIME_TYPE, "image/png");
	assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes("2025-11-25"));

	const { server, factory } = createServerHarness();
	server.start();
	factory.state.onSuccess();

	const init = await postJson(factory, {
		jsonrpc: "2.0",
		id: 1,
		method: "initialize",
		params: {
			protocolVersion: "2025-11-25",
			capabilities: {},
			clientInfo: { name: "test-client", version: "1.0.0" },
		},
	});
	assert.equal(init.status, 200);
	const body = init.json();
	assert.equal(body.jsonrpc, "2.0");
	assert.equal(body.id, 1);
	assert.equal(body.result.protocolVersion, "2025-11-25");
	assert.equal(body.result.serverInfo.name, "Acode MCP");
	assert.equal(body.result.serverInfo.version, PLUGIN.version);
	assert.deepEqual(body.result.serverInfo.icons, [
		{
			src: ICON_DATA_URI,
			mimeType: "image/png",
		},
	]);
	assert.equal(body.result.serverInfo.icons[0].src.slice(0, 22), "data:image/png;base64,");

	// Older protocol versions and unknown versions still negotiate cleanly.
	const oldInit = await postJson(factory, {
		jsonrpc: "2.0",
		id: 2,
		method: "initialize",
		params: { protocolVersion: "2024-11-05" },
	});
	assert.equal(oldInit.json().result.protocolVersion, "2024-11-05");
	assert.equal(oldInit.json().result.serverInfo.icons[0].src, ICON_DATA_URI);

	const fallbackInit = await postJson(factory, {
		jsonrpc: "2.0",
		id: 3,
		method: "initialize",
		params: { protocolVersion: "9999-01-01" },
	});
	assert.equal(fallbackInit.json().result.protocolVersion, SUPPORTED_PROTOCOL_VERSIONS[0]);
	assert.deepEqual(fallbackInit.json().result.serverInfo.icons, [
		{ src: ICON_DATA_URI, mimeType: "image/png" },
	]);

	server.dispose();
});

test("HTTP server needs no sign-in and handles health, CORS, notifications, and errors", async () => {
	const { server, factory } = createServerHarness();
	server.start();
	factory.state.onSuccess();
	assert.equal(server.getStatus().state, "running");
	assert.equal(server.getStatus().url, "http://127.0.0.1:8765/mcp");

	// No Authorization header (and even a stale header) is accepted.
	const unauthPing = await postJson(factory, {
		jsonrpc: "2.0",
		id: 1,
		method: "ping",
	});
	assert.equal(unauthPing.status, 200);
	assert.deepEqual(unauthPing.json(), { jsonrpc: "2.0", id: 1, result: {} });

	const bogusAuth = await postJson(
		factory,
		{ jsonrpc: "2.0", id: 2, method: "ping" },
		{ authorization: "Bearer wrong-token" },
	);
	assert.equal(bogusAuth.status, 200);

	const options = await factory.request({
		method: "OPTIONS",
		path: "/mcp",
		headers: {},
		body: "",
	});
	assert.equal(options.status, 204);
	assert.equal(options.headers["Access-Control-Allow-Origin"], "*");

	const notification = await postJson(factory, {
		jsonrpc: "2.0",
		method: "notifications/initialized",
	});
	assert.equal(notification.status, 202);
	assert.equal(notification.body, "");

	const health = await factory.request({
		method: "GET",
		path: "/health",
		headers: {},
		body: "",
	});
	assert.equal(health.status, 200);
	const healthBody = JSON.parse(health.body);
	assert.equal(healthBody.ok, true);
	assert.equal(healthBody.server, "Acode MCP");
	assert.equal(healthBody.version, PLUGIN.version);
	assert.equal(healthBody.toolCount, TOOLS.length);

	const notFound = await factory.request({
		method: "GET",
		path: "/nope",
		headers: {},
		body: "",
	});
	assert.equal(notFound.status, 404);

	const wrongMethod = await factory.request({
		method: "GET",
		path: "/mcp",
		headers: {},
		body: "",
	});
	assert.equal(wrongMethod.status, 405);

	const badJson = await postJson(factory, "{not-json");
	assert.equal(badJson.status, 400);
	assert.equal(badJson.json().error.code, -32700);

	server.dispose();
});

test("tools/list returns all 31 tools and tools/call dispatches with activity logs", async () => {
	const registry = createRegistry(async (name, args) => {
		if (name === "read_file") {
			await new Promise((resolve) => setTimeout(resolve, 5));
			return { path: args.path, content: "hello" };
		}
		if (name === "delete_path") {
			throw new Error("Delete cancelled by user.");
		}
		return { ok: true, name, args };
	});
	let settings = baseSettings();
	const factory = createMockNativeFactory();
	const server = new McpBridgeServer(() => settings, registry, factory);
	server.start();
	factory.state.onSuccess();

	const list = await postJson(factory, {
		jsonrpc: "2.0",
		id: 1,
		method: "tools/list",
	});
	assert.equal(list.status, 200);
	const tools = list.json().result.tools;
	assert.equal(tools.length, 31);
	assert.equal(tools.length, TOOLS.length);
	assert.deepEqual(
		tools.map((tool) => tool.name),
		TOOLS.map((tool) => tool.name),
	);
	for (const tool of tools) {
		assert.equal(typeof tool.name, "string");
		assert.equal(typeof tool.description, "string");
		assert.equal(tool.inputSchema.type, "object");
	}

	const called = await postJson(factory, {
		jsonrpc: "2.0",
		id: 2,
		method: "tools/call",
		params: { name: "read_file", arguments: { path: "a.txt" } },
	});
	assert.equal(called.status, 200);
	const callResult = called.json().result;
	assert.equal(callResult.isError, false);
	assert.deepEqual(JSON.parse(callResult.content[0].text), {
		path: "a.txt",
		content: "hello",
	});
	assert.equal(registry.calls.at(-1).name, "read_file");
	assert.equal(server.getStatus().totalCalls, 1);
	assert.equal(server.getLogs()[0].tool, "read_file");
	assert.equal(server.getLogs()[0].ok, true);

	const failed = await postJson(factory, {
		jsonrpc: "2.0",
		id: 3,
		method: "tools/call",
		params: { name: "delete_path", arguments: { path: "x" } },
	});
	assert.equal(failed.status, 200);
	assert.equal(failed.json().result.isError, true);
	assert.equal(failed.json().result.content[0].text, "Delete cancelled by user.");
	assert.equal(server.getStatus().totalCalls, 2);
	assert.equal(server.getLogs()[0].tool, "delete_path");
	assert.equal(server.getLogs()[0].ok, false);

	const missingName = await postJson(factory, {
		jsonrpc: "2.0",
		id: 4,
		method: "tools/call",
		params: { arguments: {} },
	});
	assert.equal(missingName.json().error.code, -32602);

	const unknownMethod = await postJson(factory, {
		jsonrpc: "2.0",
		id: 5,
		method: "does/not/exist",
	});
	assert.equal(unknownMethod.json().error.code, -32601);

	server.dispose();
});

test("handleMcpRequest supports direct JSON-RPC use and rejects invalid requests", async () => {
	const registry = createRegistry();
	const ctx = { registry, getSettings: () => baseSettings() };

	assert.equal(
		await handleMcpRequest(
			{ jsonrpc: "2.0", method: "notifications/initialized" },
			ctx,
		),
		null,
	);

	const invalid = await handleMcpRequest({ jsonrpc: "1.0", id: 1 }, ctx);
	assert.equal(invalid.error.code, -32600);

	const init = await handleMcpRequest(
		{
			jsonrpc: "2.0",
			id: "abc",
			method: "initialize",
			params: { protocolVersion: "2025-06-18" },
		},
		ctx,
	);
	assert.equal(init.id, "abc");
	assert.equal(init.result.protocolVersion, "2025-06-18");
	assert.equal(init.result.serverInfo.icons[0].src, ICON_DATA_URI);

	const toolError = await handleMcpRequest(
		{
			jsonrpc: "2.0",
			id: 2,
			method: "tools/call",
			params: { name: "read_file", arguments: {} },
		},
		{
			...ctx,
			registry: {
				dispatch: async () => {
					throw new Error("boom");
				},
			},
		},
	);
	assert.equal(toolError.result.isError, true);
	assert.equal(toolError.result.content[0].text, "boom");
});

test("McpBridgeServer starts, restarts on port change, stops cleanly, and reports errors", async () => {
	const { server, factory, setSettings } = createServerHarness();
	assert.equal(server.getStatus().state, "stopped");
	server.start();
	assert.equal(server.getStatus().state, "starting");
	factory.state.onSuccess();
	assert.equal(server.getStatus().state, "running");
	assert.equal(server.getStatus().port, 8765);
	assert.equal(server.getStatus().startedAt > 0, true);

	setSettings({ port: 9001 });
	server.restart();
	assert.equal(factory.state.stopCount, 1);
	assert.equal(factory.state.instanceCount, 2);
	assert.equal(factory.state.port, 9001);
	factory.state.onSuccess();
	assert.equal(server.getStatus().state, "running");
	assert.equal(server.getStatus().url, "http://127.0.0.1:9001/mcp");

	server.stop();
	assert.equal(server.getStatus().state, "stopped");
	assert.equal(factory.state.stopCount, 2);

	server.start();
	factory.state.onStartError(new Error("port in use"));
	assert.equal(server.getStatus().state, "error");
	assert.equal(server.getStatus().lastError, "port in use");

	server.dispose();
	server.start();
	assert.equal(server.getStatus().state, "error");
});

test("McpBridgeServer errors when the Acode native server API is missing", () => {
	const previous = globalThis.CreateServer;
	delete globalThis.CreateServer;
	try {
		const registry = createRegistry();
		const server = new McpBridgeServer(() => baseSettings(), registry);
		server.start();
		assert.equal(server.getStatus().state, "error");
		assert.match(server.getStatus().lastError, /CreateServer/);
		server.dispose();
	} finally {
		if (previous !== undefined) globalThis.CreateServer = previous;
	}
});
