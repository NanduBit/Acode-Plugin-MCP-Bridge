#!/usr/bin/env node
/**
 * Acode MCP Bridge Companion Server
 *
 * Zero-dependency Node.js server bridging AI agents (Claude Code, Claude Desktop,
 * Cursor, OpenCode, etc.) to the Acode-Plugin-MCP-Bridge plugin via WebSocket.
 *
 * Transports:
 *   - stdio (default): JSON-RPC 2.0 over stdin/stdout (plus WebSocket bridge on --port)
 *   - Streamable HTTP (--http): POST /mcp (plus WebSocket bridge on the same port)
 */

import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import readline from "node:readline";
import { pathToFileURL } from "node:url";

const SERVER_NAME = "acode-mcp-bridge";
const SERVER_VERSION = "1.0.0";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-03-26", "2024-11-05"];
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_MESSAGE_BYTES = 32 * 1024 * 1024;
const MAX_HTTP_BODY_BYTES = 16 * 1024 * 1024;

const DEFAULT_TOOLS = JSON.parse(
	fs.readFileSync(new URL("./tools.json", import.meta.url), "utf8"),
);

export function parseArgs(argv) {
	const opts = {
		host: process.env.MCP_BRIDGE_HOST || "127.0.0.1",
		port: Number.parseInt(process.env.MCP_BRIDGE_PORT || "8765", 10),
		token: process.env.MCP_BRIDGE_TOKEN || "",
		http: false,
		timeoutMs: Number.parseInt(process.env.MCP_BRIDGE_TIMEOUT_MS || "120000", 10),
		help: false,
	};

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (arg === "--http") {
			opts.http = true;
		} else if (arg === "--host" && argv[i + 1]) {
			opts.host = argv[++i];
		} else if (arg === "--port" && argv[i + 1]) {
			opts.port = Number.parseInt(argv[++i], 10);
		} else if (arg === "--token" && argv[i + 1] !== undefined) {
			opts.token = argv[++i];
		} else if (arg === "--timeout" && argv[i + 1]) {
			opts.timeoutMs = Number.parseInt(argv[++i], 10);
		} else if (arg === "-h" || arg === "--help") {
			opts.help = true;
		}
	}

	if (!Number.isFinite(opts.port) || opts.port < 0 || opts.port > 65535) {
		throw new Error(`Invalid port: ${opts.port}`);
	}
	if (!Number.isFinite(opts.timeoutMs) || opts.timeoutMs < 1000) {
		opts.timeoutMs = 120000;
	}
	return opts;
}

function printHelp() {
	process.stderr.write(`Acode MCP Bridge Server v${SERVER_VERSION}

Usage:
  node mcp-server/index.mjs [options]

Options:
  --host <ip>        Host interface to bind WebSocket/HTTP server (default: 127.0.0.1)
  --port <port>      Port to listen on (default: 8765)
  --http             Enable Streamable HTTP MCP endpoint at POST /mcp
  --token <secret>   Optional shared bearer/query auth token
  --timeout <ms>     Tool call RPC timeout in ms (default: 120000)
  -h, --help         Show this help message

Environment variables:
  MCP_BRIDGE_HOST, MCP_BRIDGE_PORT, MCP_BRIDGE_TOKEN, MCP_BRIDGE_TIMEOUT_MS
`);
}

function constantTimeEquals(a, b) {
	const bufA = Buffer.from(String(a), "utf8");
	const bufB = Buffer.from(String(b), "utf8");
	if (bufA.length !== bufB.length) return false;
	return crypto.timingSafeEqual(bufA, bufB);
}

function extractBearerToken(req) {
	const header = req.headers.authorization;
	if (typeof header === "string" && header.startsWith("Bearer ")) {
		return header.slice(7).trim();
	}
	return "";
}

function encodeWsFrame(opcode, payloadBuf) {
	const len = payloadBuf.length;
	let header;
	if (len < 126) {
		header = Buffer.alloc(2);
		header[0] = 0x80 | opcode;
		header[1] = len;
	} else if (len < 65536) {
		header = Buffer.alloc(4);
		header[0] = 0x80 | opcode;
		header[1] = 126;
		header.writeUInt16BE(len, 2);
	} else {
		header = Buffer.alloc(10);
		header[0] = 0x80 | opcode;
		header[1] = 127;
		header.writeBigUInt64BE(BigInt(len), 2);
	}
	return Buffer.concat([header, payloadBuf]);
}

class WsConnection {
	constructor(socket, onMessage, onClose) {
		this.socket = socket;
		this.onMessage = onMessage;
		this.onClose = onClose;
		this.closed = false;
		this.buffer = Buffer.alloc(0);
		this.fragments = [];
		this.fragmentOpcode = 0;

		socket.on("data", (chunk) => this.handleData(chunk));
		socket.on("close", () => this.finish());
		socket.on("end", () => this.finish());
		socket.on("error", () => this.finish());
	}

	sendText(text) {
		if (this.closed || this.socket.destroyed) return false;
		const frame = encodeWsFrame(0x1, Buffer.from(text, "utf8"));
		this.socket.write(frame);
		return true;
	}

	sendPing(payload = Buffer.alloc(0)) {
		if (this.closed || this.socket.destroyed) return;
		this.socket.write(encodeWsFrame(0x9, payload));
	}

	sendPong(payload = Buffer.alloc(0)) {
		if (this.closed || this.socket.destroyed) return;
		this.socket.write(encodeWsFrame(0xa, payload));
	}

	close(code = 1000, reason = "") {
		if (this.closed) return;
		this.closed = true;
		try {
			const reasonBuf = Buffer.from(reason, "utf8").slice(0, 123);
			const payload = Buffer.alloc(2 + reasonBuf.length);
			payload.writeUInt16BE(code, 0);
			reasonBuf.copy(payload, 2);
			if (!this.socket.destroyed) {
				this.socket.write(encodeWsFrame(0x8, payload));
				this.socket.end();
			}
		} catch {
			this.socket.destroy();
		}
		this.onClose();
	}

	finish() {
		if (this.closed) return;
		this.closed = true;
		this.buffer = Buffer.alloc(0);
		this.fragments = [];
		this.onClose();
	}

	handleData(chunk) {
		if (this.closed) return;
		this.buffer = Buffer.concat([this.buffer, chunk]);

		while (this.buffer.length >= 2) {
			const first = this.buffer[0];
			const second = this.buffer[1];
			const fin = (first & 0x80) !== 0;
			const opcode = first & 0x0f;
			const masked = (second & 0x80) !== 0;
			let payloadLen = second & 0x7f;
			let offset = 2;

			if (payloadLen === 126) {
				if (this.buffer.length < 4) return;
				payloadLen = this.buffer.readUInt16BE(2);
				offset = 4;
			} else if (payloadLen === 127) {
				if (this.buffer.length < 10) return;
				const bigLen = this.buffer.readBigUInt64BE(2);
				if (bigLen > BigInt(MAX_WS_MESSAGE_BYTES)) {
					this.close(1009, "Message too big");
					return;
				}
				payloadLen = Number(bigLen);
				offset = 10;
			}

			if (payloadLen > MAX_WS_MESSAGE_BYTES) {
				this.close(1009, "Message too big");
				return;
			}

			const maskLen = masked ? 4 : 0;
			const frameLen = offset + maskLen + payloadLen;
			if (this.buffer.length < frameLen) return;

			let maskKey = null;
			if (masked) {
				maskKey = this.buffer.subarray(offset, offset + 4);
				offset += 4;
			}

			const payload = Buffer.from(
				this.buffer.subarray(offset, offset + payloadLen),
			);
			this.buffer = this.buffer.subarray(frameLen);

			if (maskKey) {
				for (let i = 0; i < payload.length; i++) {
					payload[i] ^= maskKey[i & 3];
				}
			}

			if (opcode === 0x8) {
				this.close(1000, "Client closed");
				return;
			}
			if (opcode === 0x9) {
				this.sendPong(payload);
				continue;
			}
			if (opcode === 0xa) {
				continue;
			}

			if (opcode === 0x0) {
				this.fragments.push(payload);
				if (fin) {
					const full = Buffer.concat(this.fragments);
					this.fragments = [];
					if (this.fragmentOpcode === 0x1) {
						this.onMessage(full.toString("utf8"));
					}
					this.fragmentOpcode = 0;
				}
				continue;
			}

			if (!fin) {
				this.fragmentOpcode = opcode;
				this.fragments = [payload];
				continue;
			}

			if (opcode === 0x1) {
				this.onMessage(payload.toString("utf8"));
			}
		}
	}
}

export function createBridgeServer(options = {}) {
	const host = options.host || "127.0.0.1";
	const port = options.port ?? 8765;
	const token = options.token || "";
	const timeoutMs = options.timeoutMs ?? 120000;
	const enableHttpMcp = Boolean(options.http);
	const log =
		options.log ||
		((msg) => {
			process.stderr.write(`[acode-mcp-bridge] ${msg}\n`);
		});
	const onNotify = options.onNotify || (() => {});

	let acodeConn = null;
	let acodeHello = null;
	let nextCallId = 1;
	const pending = new Map();
	let pingTimer = null;

	function rejectAllPending(reason) {
		for (const [id, entry] of pending.entries()) {
			clearTimeout(entry.timer);
			entry.reject(new Error(reason));
			pending.delete(id);
		}
	}

	function getTools() {
		if (Array.isArray(acodeHello?.tools) && acodeHello.tools.length > 0) {
			return acodeHello.tools;
		}
		return DEFAULT_TOOLS;
	}

	function isAuthorized(req, urlObj) {
		if (!token) return true;
		const queryToken = urlObj.searchParams.get("token") || "";
		const bearer = extractBearerToken(req);
		return (
			(queryToken && constantTimeEquals(queryToken, token)) ||
			(bearer && constantTimeEquals(bearer, token))
		);
	}

	function callAcodeTool(name, args = {}, overrideTimeoutMs) {
		if (!acodeConn) {
			return Promise.reject(
				new Error(
					"Acode is not connected to the MCP bridge. Open Acode with the MCP Bridge plugin enabled and connect to this server.",
				),
			);
		}

		const id = nextCallId++;
		const waitMs =
			typeof overrideTimeoutMs === "number" && overrideTimeoutMs > 0
				? overrideTimeoutMs
				: timeoutMs;

		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				pending.delete(id);
				reject(new Error(`Tool call "${name}" timed out after ${waitMs}ms`));
			}, waitMs);

			pending.set(id, { resolve, reject, timer });

			const sent = acodeConn.sendText(
				JSON.stringify({
					type: "bridge/call",
					id,
					name,
					arguments: args,
					timeoutMs: waitMs,
				}),
			);
			if (!sent) {
				clearTimeout(timer);
				pending.delete(id);
				reject(new Error("Failed to send tool call to Acode."));
			}
		});
	}

	async function handleMcpRequest(msg) {
		if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
			return {
				jsonrpc: "2.0",
				id: msg?.id ?? null,
				error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
			};
		}

		const hasId = Object.prototype.hasOwnProperty.call(msg, "id");
		const { id, method, params } = msg;

		if (method === "notifications/initialized" || !hasId) {
			return null;
		}

		try {
			if (method === "initialize") {
				const requested = params?.protocolVersion;
				const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
					? requested
					: SUPPORTED_PROTOCOL_VERSIONS[0];
				return {
					jsonrpc: "2.0",
					id,
					result: {
						protocolVersion,
						capabilities: {
							tools: {
								listChanged: true,
							},
						},
						serverInfo: {
							name: SERVER_NAME,
							version: SERVER_VERSION,
						},
					},
				};
			}

			if (method === "ping") {
				return { jsonrpc: "2.0", id, result: {} };
			}

			if (method === "tools/list") {
				return {
					jsonrpc: "2.0",
					id,
					result: {
						tools: getTools(),
					},
				};
			}

			if (method === "tools/call") {
				const toolName = params?.name;
				const toolArgs =
					params?.arguments && typeof params.arguments === "object"
						? params.arguments
						: {};
				if (typeof toolName !== "string" || !toolName) {
					return {
						jsonrpc: "2.0",
						id,
						error: { code: -32602, message: "Missing tool name in tools/call" },
					};
				}

				try {
					const callTimeout =
						typeof toolArgs.timeoutMs === "number"
							? Math.max(timeoutMs, toolArgs.timeoutMs + 5000)
							: timeoutMs;
					const result = await callAcodeTool(toolName, toolArgs, callTimeout);
					return {
						jsonrpc: "2.0",
						id,
						result: {
							content: [
								{
									type: "text",
									text:
										typeof result === "string"
											? result
											: JSON.stringify(result, null, 2),
								},
							],
							isError: false,
						},
					};
				} catch (err) {
					return {
						jsonrpc: "2.0",
						id,
						result: {
							content: [
								{
									type: "text",
									text: err instanceof Error ? err.message : String(err),
								},
							],
							isError: true,
						},
					};
				}
			}

			return {
				jsonrpc: "2.0",
				id,
				error: { code: -32601, message: `Method not found: ${method}` },
			};
		} catch (err) {
			return {
				jsonrpc: "2.0",
				id,
				error: {
					code: -32603,
					message: err instanceof Error ? err.message : String(err),
				},
			};
		}
	}

	function setCorsHeaders(res) {
		res.setHeader("Access-Control-Allow-Origin", "*");
		res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
		res.setHeader(
			"Access-Control-Allow-Headers",
			"Content-Type, Authorization, MCP-Protocol-Version",
		);
	}

	function sendJson(res, status, data) {
		setCorsHeaders(res);
		res.writeHead(status, { "Content-Type": "application/json" });
		res.end(JSON.stringify(data));
	}

	function readBody(req) {
		return new Promise((resolve, reject) => {
			let size = 0;
			const chunks = [];
			req.on("data", (chunk) => {
				size += chunk.length;
				if (size > MAX_HTTP_BODY_BYTES) {
					reject(new Error("Request body too large"));
					req.destroy();
					return;
				}
				chunks.push(chunk);
			});
			req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
			req.on("error", reject);
		});
	}

	const httpServer = http.createServer(async (req, res) => {
		const urlObj = new URL(req.url || "/", `http://${req.headers.host || host}`);

		if (req.method === "OPTIONS") {
			setCorsHeaders(res);
			res.writeHead(204);
			res.end();
			return;
		}

		if (req.method === "GET" && (urlObj.pathname === "/health" || urlObj.pathname === "/status")) {
			sendJson(res, 200, {
				ok: true,
				server: SERVER_NAME,
				version: SERVER_VERSION,
				httpMcp: enableHttpMcp,
				acodeConnected: Boolean(acodeConn),
				toolCount: getTools().length,
				workspace: acodeHello?.workspace ?? null,
				capabilities: acodeHello?.capabilities ?? null,
			});
			return;
		}

		if (enableHttpMcp && urlObj.pathname === "/mcp") {
			if (!isAuthorized(req, urlObj)) {
				sendJson(res, 401, {
					jsonrpc: "2.0",
					error: { code: -32001, message: "Unauthorized" },
					id: null,
				});
				return;
			}

			if (req.method !== "POST") {
				setCorsHeaders(res);
				res.writeHead(405, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ error: "Use POST for MCP JSON-RPC requests" }));
				return;
			}

			try {
				const raw = await readBody(req);
				const parsed = JSON.parse(raw);
				const response = await handleMcpRequest(parsed);
				if (response === null) {
					setCorsHeaders(res);
					res.writeHead(202);
					res.end();
					return;
				}
				sendJson(res, 200, response);
			} catch (err) {
				sendJson(res, 400, {
					jsonrpc: "2.0",
					id: null,
					error: {
						code: -32700,
						message: err instanceof Error ? err.message : "Parse error",
					},
				});
			}
			return;
		}

		sendJson(res, 404, { error: "Not found" });
	});

	httpServer.on("upgrade", (req, socket) => {
		const urlObj = new URL(req.url || "/", `http://${req.headers.host || host}`);
		if (urlObj.pathname !== "/acode") {
			socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
			socket.destroy();
			return;
		}

		if (!isAuthorized(req, urlObj)) {
			socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
			socket.destroy();
			return;
		}

		const wsKey = req.headers["sec-websocket-key"];
		if (typeof wsKey !== "string" || !wsKey) {
			socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
			socket.destroy();
			return;
		}

		const accept = crypto
			.createHash("sha1")
			.update(wsKey + WS_GUID)
			.digest("base64");

		socket.write(
			[
				"HTTP/1.1 101 Switching Protocols",
				"Upgrade: websocket",
				"Connection: Upgrade",
				`Sec-WebSocket-Accept: ${accept}`,
				"\r\n",
			].join("\r\n"),
		);

		if (acodeConn) {
			log("Replacing existing Acode connection.");
			acodeConn.close(1000, "Replaced by new Acode connection");
		}

		const clientId = crypto.randomUUID();
		const conn = new WsConnection(
			socket,
			(text) => {
				let msg;
				try {
					msg = JSON.parse(text);
				} catch {
					return;
				}

				if (msg.type === "bridge/hello") {
					acodeHello = msg;
					log(
						`Acode connected (${msg.pluginId}@${msg.pluginVersion}, ${msg.workspace?.folders?.length ?? 0} folders, ${getTools().length} tools).`,
					);
					conn.sendText(
						JSON.stringify({
							type: "bridge/welcome",
							serverVersion: SERVER_VERSION,
							clientId,
						}),
					);
					onNotify({
						jsonrpc: "2.0",
						method: "notifications/tools/list_changed",
					});
					return;
				}

				if (msg.type === "bridge/result") {
					const entry = pending.get(msg.id);
					if (!entry) return;
					clearTimeout(entry.timer);
					pending.delete(msg.id);
					if (msg.ok) {
						entry.resolve(msg.result);
					} else {
						entry.reject(new Error(msg.error || "Tool call failed in Acode"));
					}
				}
			},
			() => {
				if (acodeConn === conn) {
					acodeConn = null;
					acodeHello = null;
					rejectAllPending("Acode disconnected before tool call finished.");
					log("Acode disconnected.");
					onNotify({
						jsonrpc: "2.0",
						method: "notifications/tools/list_changed",
					});
				}
			},
		);

		acodeConn = conn;
	});

	async function start() {
		await new Promise((resolve, reject) => {
			httpServer.once("error", reject);
			httpServer.listen(port, host, () => {
				httpServer.off("error", reject);
				resolve();
			});
		});

		const address = httpServer.address();
		const actualPort =
			typeof address === "object" && address ? address.port : port;

		pingTimer = setInterval(() => {
			if (acodeConn) {
				acodeConn.sendText(
					JSON.stringify({ type: "bridge/ping", ts: Date.now() }),
				);
			}
		}, 25000);
		pingTimer.unref?.();

		log(
			`WebSocket bridge listening on ws://${host}:${actualPort}/acode` +
				(enableHttpMcp ? ` | HTTP MCP on http://${host}:${actualPort}/mcp` : "") +
				(token ? " (token auth enabled)" : ""),
		);

		return { host, port: actualPort };
	}

	async function stop() {
		if (pingTimer) {
			clearInterval(pingTimer);
			pingTimer = null;
		}
		rejectAllPending("Bridge server shutting down.");
		if (acodeConn) {
			acodeConn.close(1001, "Server shutting down");
			acodeConn = null;
		}
		await new Promise((resolve) => httpServer.close(() => resolve()));
	}

	return {
		start,
		stop,
		handleMcpRequest,
		isAcodeConnected: () => Boolean(acodeConn),
		getTools,
	};
}

function startStdioLoop(bridge) {
	const rl = readline.createInterface({
		input: process.stdin,
		crlfDelay: Infinity,
	});

	rl.on("line", (line) => {
		const trimmed = line.trim();
		if (!trimmed) return;
		let parsed;
		try {
			parsed = JSON.parse(trimmed);
		} catch (err) {
			process.stdout.write(
				JSON.stringify({
					jsonrpc: "2.0",
					id: null,
					error: {
						code: -32700,
						message: err instanceof Error ? err.message : "Parse error",
					},
				}) + "\n",
			);
			return;
		}

		void bridge.handleMcpRequest(parsed).then((response) => {
			if (response !== null) {
				process.stdout.write(JSON.stringify(response) + "\n");
			}
		});
	});

	rl.on("close", () => {
		void bridge.stop().finally(() => process.exit(0));
	});
}

async function main() {
	const opts = parseArgs(process.argv.slice(2));
	if (opts.help) {
		printHelp();
		process.exit(0);
	}

	const bridge = createBridgeServer({
		...opts,
		onNotify: (note) => {
			if (!opts.http) {
				process.stdout.write(JSON.stringify(note) + "\n");
			}
		},
	});

	await bridge.start();

	if (!opts.http) {
		startStdioLoop(bridge);
	}

	const shutdown = () => {
		void bridge.stop().finally(() => process.exit(0));
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

const isMain =
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
	main().catch((err) => {
		process.stderr.write(
			`[acode-mcp-bridge] Fatal error: ${err instanceof Error ? err.message : String(err)}\n`,
		);
		process.exit(1);
	});
}
