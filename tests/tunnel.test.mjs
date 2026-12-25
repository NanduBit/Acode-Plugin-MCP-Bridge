import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { before } from "node:test";
import { pathToFileURL } from "node:url";
import * as esbuild from "esbuild";

const ROOT = process.cwd();
const BUNDLE = path.join(os.tmpdir(), `acode-mcp-tunnel-test-${process.pid}.mjs`);

let tunnelModule;

before(async () => {
	await esbuild.build({
		entryPoints: [path.join(ROOT, "src/bridge/tunnel.ts")],
		bundle: true,
		format: "esm",
		platform: "node",
		target: "node20",
		outfile: BUNDLE,
		logLevel: "silent",
	});
	tunnelModule = await import(pathToFileURL(BUNDLE).href);
	test.after(() => fs.rmSync(BUNDLE, { force: true }));
});

const tick = () => new Promise((resolve) => setImmediate(resolve));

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
		showStatusToasts: true,
		...patch,
	};
}

/**
 * Mirrors Acode's Executor / BackgroundExecutor contract:
 * `execute()` runs short install commands; `start()` streams tunnel output.
 */
function createMockExecutor(installOutput = "__SSH_BIN__=/usr/bin/ssh\n") {
	const processes = new Map();
	let seq = 0;
	return {
		installCommands: [],
		installAlpine: [],
		startCommands: [],
		startAlpine: [],
		stoppedIds: [],
		async execute(command, alpine) {
			this.installCommands.push(command);
			this.installAlpine.push(alpine);
			return installOutput;
		},
		async start(command, onData, alpine) {
			this.startCommands.push(command);
			this.startAlpine.push(alpine);
			const uuid = `uuid-${++seq}`;
			processes.set(uuid, onData);
			return uuid;
		},
		async stop(uuid) {
			this.stoppedIds.push(uuid);
			processes.delete(uuid);
		},
		emit(uuid, type, data) {
			processes.get(uuid)?.(type, data);
		},
		async write() {},
	};
}

test("buildSshInstallCommand auto-installs OpenSSH in Alpine with DoH fallback", () => {
	const script = tunnelModule.buildSshInstallCommand();
	assert.match(script, /MARKER="__SSH_BIN__"/);
	assert.match(script, /ssh -V/);
	assert.match(script, /apk add --no-cache openssh-client-default/);
	assert.match(script, /apk add --no-cache openssh-client/);
	assert.match(script, /cloudflare-dns\.com:443:1\.1\.1\.1/);
	assert.match(script, /dns\.google:443:8\.8\.8\.8/);
	assert.match(script, /for host in dl-cdn\.alpinelinux\.org serveo\.net a\.pinggy\.io localhost\.run/);
	assert.match(script, /resolv\.conf/);
	assert.doesNotMatch(script, /cloudflared/);
});

test("buildTunnelCommand builds SSH providers, chains auto mode, and substitutes custom placeholders", () => {
	const auto = tunnelModule.buildTunnelCommand(baseSettings());
	assert.match(auto, /serveo\.net/);
	assert.match(auto, /a\.pinggy\.io/);
	assert.match(auto, /nokey@localhost\.run/);
	assert.match(auto, /-p 443 -R 80:127\.0\.0\.1:8765 serveo\.net/);

	assert.match(
		tunnelModule.buildTunnelCommand(baseSettings(), null, "ssh-pinggy"),
		/ssh -n -T .* -p 443 -R 0:127\.0\.0\.1:8765 a\.pinggy\.io/,
	);
	assert.match(
		tunnelModule.buildTunnelCommand(baseSettings(), null, "ssh-serveo"),
		/-p 443 -R 80:127\.0\.0\.1:8765 serveo\.net/,
	);
	assert.match(
		tunnelModule.buildTunnelCommand(baseSettings(), null, "ssh-localhost-run"),
		/-R 80:127\.0\.0\.1:8765 nokey@localhost\.run/,
	);
	assert.equal(
		tunnelModule.buildTunnelCommand(
			baseSettings({
				port: 9001,
				tunnelCommand:
					"cloudflared tunnel --config /sdcard/config.yml run my-tunnel --url {url}",
			}),
		),
		"cloudflared tunnel --config /sdcard/config.yml run my-tunnel --url http://127.0.0.1:9001",
	);
	assert.equal(tunnelModule.buildTunnelCommand(baseSettings({ tunnelProvider: "custom" })), "");
	assert.equal(
		tunnelModule.wrapShellCommand('echo hi; echo "ok"', true),
		'sh -c "echo hi; echo \\"ok\\""',
	);
	assert.equal(
		tunnelModule.normalizeTunnelHost("https://demo.trycloudflare.com)."),
		"https://demo.trycloudflare.com",
	);
});

test("buildSshTunnelScript loops with auto-reconnect and fallback across providers", () => {
	const script = tunnelModule.buildSshTunnelScript(
		baseSettings({ port: 9000 }),
		"ssh-auto",
		"/usr/bin/ssh",
	);
	assert.match(script, /SSH="\/usr\/bin\/ssh"/);
	assert.match(script, /while true; do/);
	assert.match(script, /__MCP_TUNNEL_RETRY__/);
	assert.match(script, /StrictHostKeyChecking=accept-new/);
	assert.match(script, /ExitOnForwardFailure=yes/);
	assert.match(script, /ServerAliveInterval=30/);
	assert.match(script, /UserKnownHostsFile/);
	assert.match(script, /-p 443 -R 80:127\.0\.0\.1:9000 serveo\.net/);
	assert.match(script, /-p 443 -R 0:127\.0\.0\.1:9000 a\.pinggy\.io/);
	assert.match(script, /-R 80:127\.0\.0\.1:9000 nokey@localhost\.run/);
	assert.ok(script.indexOf("serveo.net") < script.indexOf("a.pinggy.io"));
	assert.ok(script.indexOf("a.pinggy.io") < script.indexOf("localhost.run"));

	const single = tunnelModule.buildSshTunnelScript(baseSettings(), "ssh-pinggy", "ssh");
	assert.doesNotMatch(single, /serveo\.net/);
	assert.doesNotMatch(single, /localhost\.run/);
	assert.match(single, /a\.pinggy\.io/);

	const wrapped = tunnelModule.buildSshStartCommand(script, true);
	assert.match(wrapped, /^sh -c "/);
});

test("findTunnelHost ignores help links and recognizes SSH tunnel URL formats", () => {
	const lhr = [
		"To set up and manage custom domains go to https://admin.localhost.run/",
		"https://localhost.run/docs/custom-domains",
		"98dd2cdd1d76ca.app.lhr.life tunneled with tls termination, https://98dd2cdd1d76ca.app.lhr.life",
	].join("\n");
	assert.equal(
		tunnelModule.findTunnelHost(lhr),
		"https://98dd2cdd1d76ca.app.lhr.life",
	);

	const pinggy = [
		"Upgrade to Pinggy Pro: https://dashboard.pinggy.io",
		"https://aedtl-223.free.pinggy.net",
		"https://ivupg-223.run.pinggy-free.link",
	].join("\n");
	assert.equal(
		tunnelModule.findTunnelHost(pinggy),
		"https://ivupg-223.run.pinggy-free.link",
	);

	const serveo =
		"\x1b[32mForwarding HTTP traffic from https://2dd9f7aaff8b6ae3-223.serveousercontent.com\n";
	assert.equal(
		tunnelModule.findTunnelHost(serveo),
		"https://2dd9f7aaff8b6ae3-223.serveousercontent.com",
	);
});

test("buildAlpineSeedHostsCommand writes managed host entries safely", () => {
	const cmd = tunnelModule.buildAlpineSeedHostsCommand([
		["dl-cdn.alpinelinux.org", "151.101.2.132"],
		["serveo.net", "37.27.37.254"],
		["bad host", "1.2.3.4"],
	]);
	assert.match(cmd, /\$PREFIX\/alpine\/etc\/hosts/);
	assert.match(cmd, /'151\.101\.2\.132 dl-cdn\.alpinelinux\.org'/);
	assert.match(cmd, /'37\.27\.37\.254 serveo\.net'/);
	assert.doesNotMatch(cmd, /bad host/);
	assert.equal(tunnelModule.buildAlpineSeedHostsCommand([["bad host", "nope"]]), "true");
});

test("TunnelManager auto-installs OpenSSH in background, parses URLs, updates on reconnect, and reports status", async () => {
	let settings = baseSettings();
	const executor = createMockExecutor();
	const toasts = [];
	const tunnel = new tunnelModule.TunnelManager(
		() => settings,
		(patch) => {
			settings = { ...settings, ...patch };
		},
		(msg) => toasts.push(msg),
		executor,
	);

	const states = [];
	const unsub = tunnel.onStatus((snap) => states.push(snap.state));

	tunnel.prepare();
	await tick();
	assert.equal(executor.installCommands.length, 1);
	assert.equal(
		executor.installCommands[0],
		tunnelModule.wrapShellCommand(tunnelModule.buildSshInstallCommand(), true),
	);
	assert.equal(executor.installAlpine[0], true);
	assert.equal(tunnel.getStatus().state, "stopped");

	await tunnel.start();
	assert.equal(executor.installCommands.length, 1);
	assert.equal(tunnel.getStatus().state, "starting");
	assert.ok(states.includes("installing"));
	assert.equal(
		executor.startCommands[0],
		tunnelModule.buildSshStartCommand(
			tunnelModule.buildSshTunnelScript(baseSettings(), "ssh-auto", "/usr/bin/ssh"),
			true,
		),
	);
	assert.equal(executor.startAlpine[0], true);

	executor.emit(
		"uuid-1",
		"stdout",
		"\x1b[32mForwarding HTTP traffic from https://abc-123.serveousercontent.com\n",
	);
	let snap = tunnel.getStatus();
	assert.equal(snap.state, "active");
	assert.equal(snap.host, "https://abc-123.serveousercontent.com");
	assert.equal(snap.publicUrl, "https://abc-123.serveousercontent.com/mcp");
	assert.ok(toasts.some((m) => m.includes("https://abc-123.serveousercontent.com/mcp")));

	// Connection dropped: reconnect marker resets host, next provider prints a new URL.
	executor.emit(
		"uuid-1",
		"stdout",
		"__MCP_TUNNEL_RETRY__ trying next public tunnel service...",
	);
	assert.equal(tunnel.getStatus().state, "starting");
	assert.equal(tunnel.getStatus().publicUrl, null);

	executor.emit(
		"uuid-1",
		"stdout",
		"https://aaa-1.free.pinggy.net\nhttps://bbb-2.run.pinggy-free.link\n",
	);
	snap = tunnel.getStatus();
	assert.equal(snap.state, "active");
	assert.equal(snap.host, "https://bbb-2.run.pinggy-free.link");

	executor.emit(
		"uuid-1",
		"stdout",
		"__MCP_TUNNEL_RETRY__ trying next public tunnel service...",
	);
	executor.emit(
		"uuid-1",
		"stdout",
		"To set up custom domains go to https://admin.localhost.run/\nhttps://98dd2cdd1d76ca.app.lhr.life tunneled with tls termination, https://98dd2cdd1d76ca.app.lhr.life\n",
	);
	snap = tunnel.getStatus();
	assert.equal(snap.state, "active");
	assert.equal(snap.host, "https://98dd2cdd1d76ca.app.lhr.life");

	tunnel.stop();
	await tick();
	assert.equal(tunnel.getStatus().state, "stopped");
	assert.equal(tunnel.getStatus().publicUrl, null);
	assert.deepEqual(executor.stoppedIds, ["uuid-1"]);
	assert.ok(states.includes("installing"));
	assert.ok(states.includes("active"));
	unsub();
	tunnel.dispose();
});

test("OpenSSH install falls back to Android shell when Alpine shell fails", async () => {
	let settings = baseSettings();
	const executor = createMockExecutor();
	let calls = 0;
	executor.execute = async (command, alpine) => {
		executor.installCommands.push(command);
		executor.installAlpine.push(alpine);
		calls++;
		if (calls === 1) throw new Error("alpine exec failed");
		return "__SSH_BIN__=/data/data/com.termux/files/usr/bin/ssh\n";
	};

	const tunnel = new tunnelModule.TunnelManager(
		() => settings,
		(patch) => {
			settings = { ...settings, ...patch };
		},
		() => {},
		executor,
	);

	await tunnel.start();
	assert.equal(executor.installCommands.length, 2);
	assert.equal(executor.installAlpine[0], true);
	assert.equal(executor.installAlpine[1], false);
	assert.equal(
		executor.installCommands[0],
		tunnelModule.wrapShellCommand(tunnelModule.buildSshInstallCommand(), true),
	);
	assert.equal(executor.installCommands[1], tunnelModule.buildSshInstallCommand());
	assert.equal(executor.startAlpine[0], false);
	assert.equal(tunnel.getStatus().state, "starting");
	tunnel.dispose();
});

test("Start Tunnel joins an in-flight background install instead of ignoring the tap", async () => {
	let settings = baseSettings();
	const executor = createMockExecutor();
	let finishInstall;
	executor.execute = (command, alpine) => {
		executor.installCommands.push(command);
		executor.installAlpine.push(alpine);
		return new Promise((resolve) => {
			finishInstall = () => resolve("__SSH_BIN__=/usr/bin/ssh\n");
		});
	};

	const tunnel = new tunnelModule.TunnelManager(
		() => settings,
		(patch) => {
			settings = { ...settings, ...patch };
		},
		() => {},
		executor,
	);
	tunnel.prepare();
	await tick();
	assert.equal(tunnel.getStatus().state, "installing");

	const first = tunnel.start();
	const second = tunnel.start();
	assert.equal(first, second);

	finishInstall();
	await first;
	assert.equal(executor.installCommands.length, 1);
	assert.equal(executor.startCommands.length, 1);
	assert.equal(tunnel.getStatus().state, "starting");

	executor.emit(
		"uuid-1",
		"stdout",
		"Your tunnel will expire in 60 minutes.\nhttps://joined.run.pinggy-free.link\n",
	);
	assert.equal(tunnel.getStatus().publicUrl, "https://joined.run.pinggy-free.link/mcp");
	tunnel.dispose();
});

test("TunnelManager surfaces SSH errors and restarts on port change with public URL override", async () => {
	let settings = baseSettings();
	const executor = createMockExecutor();
	const tunnel = new tunnelModule.TunnelManager(
		() => settings,
		(patch) => {
			settings = { ...settings, ...patch };
		},
		() => {},
		executor,
	);

	await tunnel.start();
	assert.equal(executor.installCommands.length, 1);
	assert.equal(executor.installAlpine[0], true);

	executor.emit(
		"uuid-1",
		"stderr",
		"ssh: connect to host serveo.net port 443: Connection timed out\n",
	);
	executor.emit("uuid-1", "exit", "255");

	const err = tunnel.getStatus();
	assert.equal(err.state, "error");
	assert.match(err.lastError, /Connection timed out/);
	assert.match(err.lastError, /auto-installs OpenSSH/);

	settings = baseSettings({ port: 9000, tunnelPublicUrl: "https://my.example.com" });
	tunnel.restart();
	assert.equal(tunnel.getStatus().state, "stopped");

	await tunnel.start();
	assert.equal(tunnel.getStatus().state, "active");
	assert.equal(tunnel.getStatus().publicUrl, "https://my.example.com/mcp");
	assert.equal(executor.installCommands.length, 1);
	assert.equal(
		executor.startCommands[1],
		tunnelModule.buildSshStartCommand(
			tunnelModule.buildSshTunnelScript(
				baseSettings({ port: 9000 }),
				"ssh-auto",
				"/usr/bin/ssh",
			),
			true,
		),
	);

	// Public override is not replaced when provider output prints its own URL.
	executor.emit(
		"uuid-2",
		"stdout",
		"https://ignored-123.serveousercontent.com\n",
	);
	assert.equal(tunnel.getStatus().host, "https://my.example.com");

	tunnel.dispose();
	await tick();
	assert.ok(executor.stoppedIds.includes("uuid-2"));
});
