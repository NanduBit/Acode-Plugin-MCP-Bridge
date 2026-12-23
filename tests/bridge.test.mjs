import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import readline from "node:readline";
import test from "node:test";
import { createBridgeServer } from "../mcp-server/index.mjs";

async function connectMockAcode(url, handler) {
	const ws = new WebSocket(url);
	const received = [];
	await new Promise((resolve, reject) => {
		ws.onopen = () => resolve();
		ws.onerror = (err) => reject(err);
	});

	ws.onmessage = async (event) => {
		const msg = JSON.parse(String(event.data));
		received.push(msg);
		if (msg.type === "bridge/ping") {
			ws.send(JSON.stringify({ type: "bridge/pong", ts: msg.ts }));
			return;
		}
		if (msg.type === "bridge/call" && handler) {
			try {
				const result = await handler(msg.name, msg.arguments ?? {});
				ws.send(
					JSON.stringify({
						type: "bridge/result",
						id: msg.id,
						ok: true,
						result,
					}),
				);
			} catch (err) {
				ws.send(
					JSON.stringify({
						type: "bridge/result",
						id: msg.id,
						ok: false,
						error: err instanceof Error ? err.message : String(err),
					}),
				);
			}
		}
	};

	const helloAck = new Promise((resolve) => {
		const prev = ws.onmessage;
		ws.onmessage = (event) => {
			const parsed = JSON.parse(String(event.data));
			if (parsed.type === "bridge/welcome") {
				ws.onmessage = prev;
				resolve(parsed);
				return;
			}
			prev?.(event);
		};
	});

	ws.send(
		JSON.stringify({
			type: "bridge/hello",
			pluginId: "com.nandubit.acode.mcpbridge",
			pluginVersion: "1.0.0",
			platform: "acode",
			capabilities: {
				executor: true,
				alpineInstalled: true,
				terminal: true,
				fileIndex: true,
				allowShellCommands: true,
			},
			workspace: {
				folders: [{ id: "f1", name: "demo", url: "file:///tmp/demo" }],
				activeFile: "file:///tmp/demo/index.ts",
				openFileCount: 1,
			},
		}),
	);

	await helloAck;
	return { ws, received };
}

test("Streamable HTTP MCP + WebSocket bridge end-to-end with auth and large payloads", async () => {
	const notifications = [];
	const bridge = createBridgeServer({
		host: "127.0.0.1",
		port: 0,
		token: "secret-token-123",
		http: true,
		log: () => {},
		onNotify: (note) => notifications.push(note),
	});

	const { port } = await bridge.start();
	const baseHttp = `http://127.0.0.1:${port}`;
	const wsUrl = `ws://127.0.0.1:${port}/acode`;

	try {
		// Health before Acode connects
		const healthBefore = await fetch(`${baseHttp}/health`).then((r) => r.json());
		assert.equal(healthBefore.ok, true);
		assert.equal(healthBefore.acodeConnected, false);
		assert.ok(healthBefore.toolCount >= 30);

		// Reject unauthorized /mcp
		const unauthMcp = await fetch(`${baseHttp}/mcp`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
		});
		assert.equal(unauthMcp.status, 401);

		// Initialize via /mcp
		const authHeaders = {
			"Content-Type": "application/json",
			Authorization: "Bearer secret-token-123",
		};
		const initRes = await fetch(`${baseHttp}/mcp`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: "2025-03-26" },
			}),
		}).then((r) => r.json());
		assert.equal(initRes.result.protocolVersion, "2025-03-26");
		assert.equal(initRes.result.serverInfo.name, "acode-mcp-bridge");

		// tools/list returns all shared tools even before Acode connects
		const listRes = await fetch(`${baseHttp}/mcp`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
		}).then((r) => r.json());
		assert.ok(listRes.result.tools.some((t) => t.name === "read_file"));
		assert.ok(listRes.result.tools.some((t) => t.name === "run_command"));
		assert.ok(listRes.result.tools.some((t) => t.name === "edit_file"));

		// Tool call while disconnected returns isError: true
		const discRes = await fetch(`${baseHttp}/mcp`, {
			method: "POST",
			headers: authHeaders,
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 3,
				method: "tools/call",
				params: { name: "workspace_info", arguments: {} },
			}),
		}).then((r) => r.json());
		assert.equal(discRes.result.isError, true);
		assert.match(discRes.result.content[0].text, /not connected/i);

		// Reject unauthorized WebSocket upgrade
		await assert.rejects(
			() =>
				new Promise((resolve, reject) => {
					const bad = new WebSocket(`${wsUrl}?token=wrong`);
					bad.onopen = () => {
						bad.close();
						resolve();
					};
					bad.onerror = () => reject(new Error("rejected"));
				}),
		);

		// Connect mock Acode client with valid token
		const largeContent = "A".repeat(80000);
		const { ws } = await connectMockAcode(
			`${wsUrl}?token=secret-token-123`,
			async (name, args) => {
				if (name === "read_file") {
					await new Promise((r) => setTimeout(r, 10));
					return { path: args.path, content: largeContent };
				}
				if (name === "run_command") {
					await new Promise((r) => setTimeout(r, 5));
					return { exitCode: 0, stdout: `ran:${args.command}` };
				}
				if (name === "delete_path") {
					throw new Error("Delete cancelled by user.");
				}
				return { ok: true, name, args };
			},
		);

		// Health reflects connected Acode
		const healthAfter = await fetch(`${baseHttp}/health`).then((r) => r.json());
		assert.equal(healthAfter.acodeConnected, true);
		assert.equal(healthAfter.workspace.folders[0].name, "demo");
		assert.ok(
			notifications.some((n) => n.method === "notifications/tools/list_changed"),
		);

		// Concurrent tool calls (including >64KB payload frame)
		const [readRes, cmdRes, errRes] = await Promise.all([
			fetch(`${baseHttp}/mcp`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 10,
					method: "tools/call",
					params: { name: "read_file", arguments: { path: "big.txt" } },
				}),
			}).then((r) => r.json()),
			fetch(`${baseHttp}/mcp`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 11,
					method: "tools/call",
					params: { name: "run_command", arguments: { command: "echo hi" } },
				}),
			}).then((r) => r.json()),
			fetch(`${baseHttp}/mcp`, {
				method: "POST",
				headers: authHeaders,
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 12,
					method: "tools/call",
					params: { name: "delete_path", arguments: { path: "nope.txt" } },
				}),
			}).then((r) => r.json()),
		]);

		assert.equal(readRes.id, 10);
		assert.equal(readRes.result.isError, false);
		assert.equal(JSON.parse(readRes.result.content[0].text).content.length, 80000);

		assert.equal(cmdRes.id, 11);
		assert.equal(
			JSON.parse(cmdRes.result.content[0].text).stdout,
			"ran:echo hi",
		);

		assert.equal(errRes.id, 12);
		assert.equal(errRes.result.isError, true);
		assert.match(errRes.result.content[0].text, /cancelled/i);

		ws.close();
		await new Promise((r) => setTimeout(r, 40));
	} finally {
		await bridge.stop();
	}
});

test("stdio MCP transport handles initialize, tools/list, and tools/call", async () => {
	const testPort = 18765 + Math.floor(Math.random() * 1000);
	const child = spawn(
		process.execPath,
		["mcp-server/index.mjs", "--host", "127.0.0.1", "--port", String(testPort)],
		{ stdio: ["pipe", "pipe", "pipe"] },
	);

	const lines = [];
	const waiters = [];
	const rl = readline.createInterface({ input: child.stdout });
	rl.on("line", (line) => {
		const msg = JSON.parse(line);
		if (waiters.length > 0) waiters.shift()(msg);
		else lines.push(msg);
	});

	const nextMsg = () =>
		lines.length > 0
			? Promise.resolve(lines.shift())
			: new Promise((resolve) => waiters.push(resolve));

	// Wait for stderr listening line
	await new Promise((resolve, reject) => {
		let stderrBuf = "";
		child.stderr.on("data", (d) => {
			stderrBuf += d.toString();
			if (stderrBuf.includes("listening on")) resolve();
		});
		child.once("exit", (code) =>
			reject(new Error(`Server exited early with ${code}: ${stderrBuf}`)),
		);
	});

	try {
		child.stdin.write(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "initialize",
				params: { protocolVersion: "2024-11-05" },
			}) + "\n",
		);
		const initMsg = await nextMsg();
		assert.equal(initMsg.id, 1);
		assert.equal(initMsg.result.protocolVersion, "2024-11-05");

		const { ws } = await connectMockAcode(
			`ws://127.0.0.1:${testPort}/acode`,
			async (name, args) => ({ echoed: { name, args } }),
		);

		const notifyMsg = await nextMsg();
		assert.equal(notifyMsg.method, "notifications/tools/list_changed");

		child.stdin.write(
			JSON.stringify({
				jsonrpc: "2.0",
				id: 2,
				method: "tools/call",
				params: { name: "stat_path", arguments: { path: "src/main.ts" } },
			}) + "\n",
		);
		const callMsg = await nextMsg();
		assert.equal(callMsg.id, 2);
		assert.equal(callMsg.result.isError, false);
		assert.deepEqual(JSON.parse(callMsg.result.content[0].text), {
			echoed: { name: "stat_path", args: { path: "src/main.ts" } },
		});

		ws.close();
	} finally {
		rl.close();
		child.stdin.end();
		child.kill("SIGTERM");
		await new Promise((resolve) => child.once("exit", () => resolve()));
	}
});
