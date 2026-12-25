import type { McpBridgeSettings, TunnelProvider } from "../types";

export type { TunnelProvider };

export type TunnelState = "stopped" | "installing" | "starting" | "active" | "error";

export interface TunnelStatusSnapshot {
	state: TunnelState;
	/** Full public MCP endpoint, e.g. https://abc.example.com/mcp */
	publicUrl: string | null;
	/** Public tunnel origin, e.g. https://abc.example.com */
	host: string | null;
	token?: string;
	command: string;
	lastError: string | null;
	startedAt: number | null;
}

type StatusListener = (snapshot: TunnelStatusSnapshot) => void;

/** Subset of Acode's global `Executor` API. */
export interface ExecutorLike {
	execute(command: string, alpine: boolean): Promise<string>;
	start(
		command: string,
		onData: (type: string, data: string) => void,
		alpine: boolean,
	): Promise<string>;
	write(uuid: string, input: string): Promise<void>;
	stop(uuid: string): Promise<void>;
}

interface ExecutorPair {
	/** Foreground Executor: long-running processes (kept alive under a foreground service). */
	foreground: ExecutorLike;
	/** BackgroundExecutor: short, self-contained commands (install). */
	background: ExecutorLike;
}

interface SshRuntime {
	sshPath: string;
	alpine: boolean;
}

interface TerminalApi {
	isInstalled?: () => Promise<boolean>;
	isSupported?: () => Promise<boolean>;
	install?: (
		logger?: (message: string) => void,
		errorLogger?: (...parts: unknown[]) => void,
	) => Promise<boolean>;
	startAxs?: (
		installing?: boolean,
		logger?: (message: string) => void,
		errorLogger?: (...parts: unknown[]) => void,
		failsafe?: boolean,
	) => Promise<boolean | void>;
	lastInstallError?: string;
}

const SSH_BIN_MARKER = "__SSH_BIN__";
const RETRY_MARKER = "__MCP_TUNNEL_RETRY__";
const AUTO_PROVIDERS: Array<"ssh-serveo" | "ssh-pinggy" | "ssh-localhost-run"> = [
	"ssh-serveo",
	"ssh-pinggy",
	"ssh-localhost-run",
];
const DOH_HOSTS = [
	"dl-cdn.alpinelinux.org",
	"serveo.net",
	"a.pinggy.io",
	"localhost.run",
];

/**
 * Strict URL patterns so help text such as https://admin.localhost.run or
 * https://dashboard.pinggy.io is never mistaken for the public tunnel URL.
 */
const TUNNEL_URL_RES = [
	/https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.trycloudflare\.com/gi,
	/https:\/\/(?:[a-z0-9-]+\.)+lhr\.life/gi,
	/https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.serveousercontent\.com/gi,
	/https:\/\/(?:[a-z0-9-]+\.)+(?:free\.pinggy\.net|run\.pinggy-free\.link)/gi,
	/https:\/\/[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.ngrok(?:-free)?\.app/gi,
];

const TUNNEL_HINT =
	"The tunnel runs over SSH inside Acode's Alpine terminal and auto-installs OpenSSH on first use. Check the network, or choose another provider / custom command in Settings → Plugins → MCP Bridge.";

/**
 * Installs OpenSSH inside Acode's Alpine terminal with no manual commands.
 * Alpine ships apk and repositories, so `apk add openssh-client-default` is all
 * that is needed. If Alpine DNS is broken (common on mobile data), the script
 * resolves the package CDN and SSH endpoints over DNS-over-HTTPS using a fixed
 * bootstrap IP, adds them to /etc/hosts, and retries apk.
 */
export function buildSshInstallCommand(): string {
	return `export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PREFIX/local/bin:$PATH"
MARKER="${SSH_BIN_MARKER}"
if command -v ssh >/dev/null 2>&1 && ssh -V >/dev/null 2>&1; then
  echo "$MARKER=$(command -v ssh)"
  exit 0
fi
if [ -d /etc ] && [ -w /etc ] && [ ! -s /etc/resolv.conf ]; then
  printf 'nameserver 1.1.1.1\\nnameserver 8.8.8.8\\nnameserver 8.8.4.4\\n' > /etc/resolv.conf 2>/dev/null || true
fi
try_apk_install() {
  if command -v apk >/dev/null 2>&1; then
    apk update >/dev/null 2>&1 || true
    apk add --no-cache openssh-client-default >/dev/null 2>&1 || apk add --no-cache openssh-client >/dev/null 2>&1 || true
  fi
}
try_apk_install
if ! command -v ssh >/dev/null 2>&1 && command -v pkg >/dev/null 2>&1; then
  pkg install -y openssh >/dev/null 2>&1 || true
fi
if command -v ssh >/dev/null 2>&1 && ssh -V >/dev/null 2>&1; then
  echo "$MARKER=$(command -v ssh)"
  exit 0
fi
if command -v apk >/dev/null 2>&1 && command -v curl >/dev/null 2>&1 && [ -w /etc/hosts ]; then
  seed_host() {
    h="$1"
    ip=""
    resp=$(curl -fsSL --connect-timeout 8 --max-time 15 --resolve cloudflare-dns.com:443:1.1.1.1 -H 'accept: application/dns-json' "https://cloudflare-dns.com/dns-query?name=$h&type=A" 2>/dev/null || true)
    if [ -n "$resp" ]; then
      ip=$(printf '%s' "$resp" | tr ',' '\\n' | grep -A2 '"type":1$' | sed -n 's/.*"data":"\\([0-9][0-9.]*\\)".*/\\1/p' | head -n 1)
    fi
    if [ -z "$ip" ]; then
      resp=$(curl -fsSL --connect-timeout 8 --max-time 15 --resolve dns.google:443:8.8.8.8 -H 'accept: application/dns-json' "https://dns.google/resolve?name=$h&type=A" 2>/dev/null || true)
      if [ -n "$resp" ]; then
        ip=$(printf '%s' "$resp" | tr ',' '\\n' | grep -A2 '"type":1$' | sed -n 's/.*"data":"\\([0-9][0-9.]*\\)".*/\\1/p' | head -n 1)
      fi
    fi
    if [ -n "$ip" ]; then
      grep -q "[[:space:]]$h" /etc/hosts 2>/dev/null || echo "$ip $h" >> /etc/hosts
    fi
  }
  for host in dl-cdn.alpinelinux.org serveo.net a.pinggy.io localhost.run; do
    seed_host "$host"
  done
  try_apk_install
fi
if command -v ssh >/dev/null 2>&1 && ssh -V >/dev/null 2>&1; then
  echo "$MARKER=$(command -v ssh)"
  exit 0
fi
echo "OpenSSH install failed: apk=$(command -v apk || echo no) pkg=$(command -v pkg || echo no) curl=$(command -v curl || echo no) ssh=$(command -v ssh || echo no)" >&2
exit 1`;
}

function sshProviderArgs(
	provider: "ssh-serveo" | "ssh-pinggy" | "ssh-localhost-run",
	port: number,
): string {
	if (provider === "ssh-serveo") {
		return `-p 443 -R 80:127.0.0.1:${port} serveo.net`;
	}
	if (provider === "ssh-pinggy") {
		return `-p 443 -R 0:127.0.0.1:${port} a.pinggy.io`;
	}
	return `-R 80:127.0.0.1:${port} nokey@localhost.run`;
}

function sshDisplayPrefix(): string {
	return `ssh -n -T -F /dev/null -o StrictHostKeyChecking=accept-new -o UserKnownHostsFile=$PREFIX/local/etc/ssh-known-hosts -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ConnectTimeout=15`;
}

/**
 * Display/manual command for the selected provider. The actual long-running
 * tunnel is built by `buildSshTunnelScript`, which adds auto-reconnect.
 */
export function buildTunnelCommand(
	settings: McpBridgeSettings,
	_binaryPath?: string | null,
	provider: TunnelProvider = settings.tunnelProvider,
): string {
	const localUrl = `http://127.0.0.1:${settings.port}`;
	const custom = settings.tunnelCommand.trim();
	if (custom) {
		return custom
			.split("{port}")
			.join(String(settings.port))
			.split("{url}")
			.join(localUrl)
			.split("{bin}")
			.join("cloudflared");
	}
	if (provider === "custom") return "";
	if (provider === "ssh-auto") {
		return AUTO_PROVIDERS.map(
			(p) => `${sshDisplayPrefix()} ${sshProviderArgs(p, settings.port)}`,
		).join(" || ");
	}
	return `${sshDisplayPrefix()} ${sshProviderArgs(provider, settings.port)}`;
}

/**
 * Acode's Alpine Executor passes the command as argv to init-alpine.sh, which does
 * `exec "$@"` - so shell operators are NOT interpreted in Alpine mode. Android mode
 * runs through `sh -c` already. Wrap shell scripts explicitly when using Alpine.
 */
export function wrapShellCommand(script: string, alpine: boolean): string {
	if (!alpine) return script;
	// Escape for the outer Android `sh -c "source $PREFIX/init-sandbox.sh <cmd>"`.
	const escaped = script.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\$/g, "\\$").replace(/`/g, "\\`");
	return `sh -c "${escaped}"`;
}

/**
 * Long-running SSH tunnel script. It loops forever, auto-reconnecting when a
 * free tunnel expires or the network drops. `ssh-auto` walks through
 * serveo -> pinggy -> localhost.run until one prints a public URL.
 */
export function buildSshTunnelScript(
	settings: McpBridgeSettings,
	provider: TunnelProvider = settings.tunnelProvider,
	sshPath = "ssh",
): string {
	const safeSsh = sshPath && !/[\s"'`]/.test(sshPath) ? sshPath : "ssh";
	const providers =
		provider === "ssh-auto"
			? AUTO_PROVIDERS
			: provider === "ssh-serveo" ||
				  provider === "ssh-pinggy" ||
				  provider === "ssh-localhost-run"
				? [provider]
				: AUTO_PROVIDERS;
	const attempts = providers
		.map((p, index) => {
			const nextLabel =
				index + 1 < providers.length
					? "trying next public tunnel service..."
					: "reconnecting...";
			return `  run_ssh ${sshProviderArgs(p, settings.port)}
  echo "${RETRY_MARKER} ${nextLabel}"`;
		})
		.join("\n");

	return `export PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin:$PREFIX/local/bin:$PATH"
mkdir -p "$PREFIX/local/etc" 2>/dev/null || true
KNOWN="$PREFIX/local/etc/ssh-known-hosts"
SSH="${safeSsh}"
run_ssh() {
  "$SSH" -n -T -F /dev/null -o StrictHostKeyChecking=accept-new -o "UserKnownHostsFile=$KNOWN" -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 -o ConnectTimeout=15 "$@"
}
while true; do
${attempts}
  sleep 3
done`;
}

/** Wraps the SSH tunnel script for Acode's Alpine or Android Executor. */
export function buildSshStartCommand(script: string, alpine: boolean): string {
	if (alpine) return wrapShellCommand(script, true);
	return `sh -c '${script.replace(/'/g, "'\\''")}'`;
}

/**
 * Wraps a one-off custom tunnel command in a shell snippet that ensures Go's
 * `cloudflared` can find a CA bundle. Android/system shells often have no
 * SSL_CERT_FILE and Go does not read `/system/etc/security/cacerts` by default,
 * which otherwise fails with "x509: certificate signed by unknown authority".
 */
export function buildTunnelStartScript(command: string): string {
	return `if [ -z "$SSL_CERT_FILE" ] || [ ! -r "$SSL_CERT_FILE" ]; then
  for f in "$PREFIX/local/bin/.cloudflared-ca.pem" "$PREFIX/etc/tls/cert.pem" "$PREFIX/etc/ssl/certs/ca-certificates.crt" "$PREFIX/etc/ssl/cert.pem" "$PREFIX/etc/ca-certificates.crt" /etc/ssl/certs/ca-certificates.crt /etc/ssl/cert.pem /etc/pki/tls/certs/ca-bundle.crt; do
    if [ -r "$f" ]; then SSL_CERT_FILE="$f"; export SSL_CERT_FILE; break; fi
  done
fi
if [ -z "$SSL_CERT_FILE" ] && [ -z "$SSL_CERT_DIR" ]; then
  for d in /etc/ssl/certs /system/etc/security/cacerts /etc/security/cacerts; do
    set -- "$d"/*.0 "$d"/*.pem
    if [ -r "$1" ]; then SSL_CERT_DIR="$d"; export SSL_CERT_DIR; break; fi
  done
fi
exec ${command}`;
}

export function buildTunnelStartCommand(command: string, alpine: boolean): string {
	const script = buildTunnelStartScript(command);
	if (alpine) return wrapShellCommand(script, true);
	// Android mode runs directly through sh; single-quote the script so the
	// nested `sh -c` keeps operators/variables intact.
	return `sh -c '${script.replace(/'/g, "'\\''")}'`;
}

export function normalizeTunnelHost(raw: string): string | null {
	let value = raw.trim().replace(/[),.;"'|]+$/, "");
	if (!value) return null;
	if (!/^https?:\/\//i.test(value)) value = `https://${value}`;
	try {
		const url = new URL(value);
		if (url.protocol !== "https:" && url.protocol !== "http:") return null;
		return `${url.protocol}//${url.host}`;
	} catch {
		return null;
	}
}

/** Returns the most recent known public tunnel URL printed in a buffer. */
export function findTunnelHost(buffer: string): string | null {
	let bestIndex = -1;
	let bestHost: string | null = null;
	for (const re of TUNNEL_URL_RES) {
		re.lastIndex = 0;
		let match: RegExpExecArray | null;
		while ((match = re.exec(buffer))) {
			if (match.index > bestIndex) {
				const host = normalizeTunnelHost(match[0]);
				if (host) {
					bestIndex = match.index;
					bestHost = host;
				}
			}
			if (match[0].length === 0) re.lastIndex++;
		}
	}
	return bestHost;
}

/** Seeds Alpine's /etc/hosts from the Android shell (best effort, no root needed). */
export function buildAlpineSeedHostsCommand(
	pairs: Array<[host: string, ip: string]>,
): string {
	const valid = pairs.filter(
		([host, ip]) =>
			/^[a-z0-9.-]+$/i.test(host) &&
			/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip),
	);
	if (valid.length === 0) return "true";
	const patterns = valid
		.map(([host]) => host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
		.join("|");
	const lines = valid.map(([host, ip]) => `'${ip} ${host}'`).join(" ");
	return `mkdir -p "$PREFIX/alpine/etc" 2>/dev/null || exit 0
H="$PREFIX/alpine/etc/hosts"
touch "$H" 2>/dev/null || exit 0
grep -v -E '[[:space:]](${patterns})([[:space:]]|$)' "$H" > "$H.tmp" 2>/dev/null || true
cat "$H.tmp" > "$H" 2>/dev/null || true
rm -f "$H.tmp"
printf '%s\\n' ${lines} >> "$H" 2>/dev/null || true`;
}

async function resolveDohIp(host: string): Promise<string | null> {
	const endpoints = [
		`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=A`,
		`https://dns.google/resolve?name=${encodeURIComponent(host)}&type=A`,
	];
	for (const endpoint of endpoints) {
		const controller =
			typeof AbortController !== "undefined" ? new AbortController() : null;
		const timer = controller
			? setTimeout(() => controller.abort(), 6000)
			: null;
		try {
			const response = await fetch(endpoint, {
				headers: { accept: "application/dns-json" },
				signal: controller?.signal,
			});
			if (!response.ok) continue;
			const data = (await response.json()) as {
				Answer?: Array<{ type?: number; data?: string }>;
			};
			const answer = data.Answer?.find(
				(item) =>
					item.type === 1 &&
					typeof item.data === "string" &&
					/^\d{1,3}(?:\.\d{1,3}){3}$/.test(item.data),
			);
			if (answer?.data) return answer.data;
		} catch {
			// Try the next resolver.
		} finally {
			if (timer !== null) clearTimeout(timer);
		}
	}
	return null;
}



/**
 * Runs an automatically installed SSH reverse tunnel via Acode's native
 * Executor so the in-plugin MCP server on 127.0.0.1:<port> is reachable through
 * a public URL. No manual setup or companion server is required.
 */
export class TunnelManager {
	private executors: ExecutorPair | null = null;
	private processId: string | null = null;
	private state: TunnelState = "stopped";
	private host: string | null = null;
	private publicOverride: string | null = null;
	private lastError: string | null = null;
	private startedAt: number | null = null;
	private buffer = "";
	private sshRuntime: SshRuntime | null = null;
	private sshInstallPromise: Promise<SshRuntime> | null = null;
	private alpineInstallPromise: Promise<void> | null = null;
	private startPromise: Promise<void> | null = null;
	private statusListeners = new Set<StatusListener>();
	private disposed = false;
	private startSeq = 0;

	constructor(
		private getSettings: () => McpBridgeSettings,
		private updateSettings: (patch: Partial<McpBridgeSettings>) => void,
		private showToast: (message: string) => void = () => {},
		private executorOverride?: ExecutorLike | null,
	) {}

	getStatus(): TunnelStatusSnapshot {
		const settings = this.getSettings();
		const host = this.host ?? normalizeTunnelHost(settings.tunnelPublicUrl);
		return {
			state: this.state,
			host,
			publicUrl: host ? `${host}/mcp` : null,
			command: buildTunnelCommand(
				settings,
				null,
				settings.tunnelProvider,
			),
			lastError: this.lastError,
			startedAt: this.startedAt,
		};
	}

	onStatus(listener: StatusListener): () => void {
		this.statusListeners.add(listener);
		listener(this.getStatus());
		return () => this.statusListeners.delete(listener);
	}

	/** Starts setting up the SSH tunnel in the background so Start Tunnel is fast. */
	prepare(): void {
		if (this.disposed || this.sshInstallPromise || this.sshRuntime) return;
		const settings = this.getSettings();
		if (settings.tunnelCommand.trim() || settings.tunnelProvider === "custom") {
			this.setState("stopped", null);
			return;
		}
		this.setState("installing", null);
		void this.ensureSsh()
			.then(() => {
				if (
					!this.disposed &&
					!this.startPromise &&
					this.state === "installing"
				) {
					this.setState("stopped", null);
				}
			})
			.catch(() => {
				if (
					!this.disposed &&
					!this.startPromise &&
					this.state === "installing"
				) {
					this.setState("stopped", null);
				}
			});
	}

	start(): Promise<void> {
		if (this.disposed || this.state === "starting" || this.state === "active") {
			return this.startPromise ?? Promise.resolve();
		}
		if (this.startPromise) return this.startPromise;
		const promise = this.runStart().finally(() => {
			if (this.startPromise === promise) this.startPromise = null;
		});
		this.startPromise = promise;
		return promise;
	}

	private async runStart(): Promise<void> {
		const executors = this.resolveExecutors();
		if (!executors) {
			this.setState("error", "Acode Executor is unavailable in this build.");
			return;
		}

		const settings = this.getSettings();
		// intentionally do NOT auto-generate a token so the MCP server runs
		// without requiring a Bearer sign‑in. users can set one in Settings if desired.

		const provider = this.getSettings().tunnelProvider;
		const seq = ++this.startSeq;
		const publicOverride = normalizeTunnelHost(
			this.getSettings().tunnelPublicUrl,
		);
		const custom = this.getSettings().tunnelCommand.trim();

		this.buffer = "";
		this.publicOverride = publicOverride;
		this.host = publicOverride;
		this.processId = null;

		const startWithCommand = async (
			command: string,
			useAlpine: boolean,
		): Promise<void> => {
			const uuid = await executors.foreground.start(
				command,
				(type, data) => this.handleOutput(type, data, seq),
				useAlpine,
			);
			if (this.disposed || seq !== this.startSeq) {
				void executors.foreground.stop(uuid).catch(() => {});
				return;
			}
			this.processId = uuid;
			this.startedAt = Date.now();
			if (publicOverride) {
				this.setState("active", null);
				this.showToast(`Tunnel active: ${publicOverride}/mcp`);
			} else {
				this.emitStatus();
			}
		};

		if (custom || provider === "custom") {
			if (!custom) {
				this.setState(
					"error",
					"Custom tunnel command is empty. Set one in Settings → Plugins → MCP Bridge.",
				);
				return;
			}
			this.setState("starting", null);
			try {
				await startWithCommand(
					buildTunnelStartCommand(
						buildTunnelCommand(this.getSettings(), null, "custom"),
						true,
					),
					true,
				);
			} catch (err) {
				if (this.disposed || seq !== this.startSeq) return;
				const message = err instanceof Error ? err.message : String(err);
				this.setState("error", `${message}. ${TUNNEL_HINT}`);
			}
			return;
		}

		this.setState("installing", null);
		try {
			const runtime = await this.ensureSsh();
			if (this.disposed || seq !== this.startSeq) return;
			const script = buildSshTunnelScript(
				this.getSettings(),
				provider,
				runtime.sshPath,
			);
			this.setState("starting", null);
			await startWithCommand(
				buildSshStartCommand(script, runtime.alpine),
				runtime.alpine,
			);
		} catch (err) {
			if (this.disposed || seq !== this.startSeq) return;
			const message = err instanceof Error ? err.message : String(err);
			this.setState("error", `${message}. ${TUNNEL_HINT}`);
		}
	}

	stop(): void {
		this.startSeq++;
		const uuid = this.processId;
		this.processId = null;
		this.host = null;
		this.publicOverride = null;
		this.buffer = "";
		this.startedAt = null;
		if (uuid) {
			void this.executors?.foreground.stop(uuid).catch(() => {});
		}
		if (this.state !== "stopped") {
			this.setState("stopped", null);
			this.showToast("Tunnel stopped");
		} else {
			this.emitStatus();
		}
	}

	/** Restarts the tunnel after settings such as the MCP port or provider change. */
	restart(resetSetup = false): void {
		if (this.disposed) return;
		const wasActive =
			this.state === "active" ||
			this.state === "starting" ||
			this.state === "installing";
		if (resetSetup) {
			this.sshRuntime = null;
			this.sshInstallPromise = null;
		}
		this.stop();
		if (wasActive) void this.start();
	}

	dispose(): void {
		this.disposed = true;
		this.startSeq++;
		const uuid = this.processId;
		this.processId = null;
		if (uuid) {
			void this.executors?.foreground.stop(uuid).catch(() => {});
		}
		this.statusListeners.clear();
	}

	private ensureSsh(): Promise<SshRuntime> {
		if (this.sshRuntime) return Promise.resolve(this.sshRuntime);
		if (this.sshInstallPromise) return this.sshInstallPromise;
		const executors = this.resolveExecutors();
		if (!executors) {
			return Promise.reject(
				new Error("Acode Executor is unavailable in this build"),
			);
		}

		const promise = this.installSsh(executors)
			.then((runtime) => {
				this.sshRuntime = runtime;
				if (this.sshInstallPromise === promise) this.sshInstallPromise = null;
				return runtime;
			})
			.catch((err) => {
				if (this.sshInstallPromise === promise) this.sshInstallPromise = null;
				throw err;
			});
		this.sshInstallPromise = promise;
		return promise;
	}

	private async installSsh(executors: ExecutorPair): Promise<SshRuntime> {
		const settings = this.getSettings();
		const script = buildSshInstallCommand();
		const order: boolean[] = [true, false]; // Always try Alpine first
		const errors: string[] = [];

		for (const alpine of order) {
			if (alpine) {
				try {
					await this.ensureAlpineInstalled(executors);
				} catch (err) {
					const message = err instanceof Error ? err.message : String(err);
					errors.push(`alpine terminal: ${message.slice(0, 300)}`);
					continue;
				}
				await this.seedAlpineHostsDoh(executors);
			}
			const label = alpine ? "alpine" : "android";
			try {
				const output = await executors.background.execute(
					wrapShellCommand(script, alpine),
					alpine,
				);
				const sshPath = parseSshPath(output);
				if (sshPath) return { sshPath, alpine };
				errors.push(
					`${label}: ${String(output).trim().slice(0, 300) || "no output"}`,
				);
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				errors.push(`${label}: ${message.trim().slice(0, 300)}`);
			}
		}

		throw new Error(errors.join(" | ") || "OpenSSH install failed");
	}

	private ensureAlpineInstalled(executors: ExecutorPair): Promise<void> {
		const terminal = getTerminalApi();
		if (!terminal?.isInstalled) return Promise.resolve();
		if (this.alpineInstallPromise) return this.alpineInstallPromise;

		const promise = (async () => {
			if (await terminal.isInstalled!()) return;
			if (terminal.isSupported && !(await terminal.isSupported())) {
				throw new Error("Acode Terminal (Alpine) is not supported on this device");
			}
			if (!terminal.install) {
				throw new Error("Acode Terminal installer is unavailable in this build");
			}

			let lastLog = "";
			const onLog = (message: string) => {
				lastLog = String(message ?? "").slice(0, 500);
			};
			const onError = (...parts: unknown[]) => {
				lastLog = parts.map((part) => String(part ?? "")).join(" ").slice(0, 500);
			};

			let ok = false;
			try {
				ok = await terminal.install(onLog, onError);
			} catch (err) {
				lastLog = err instanceof Error ? err.message : String(err);
			}
			if (ok) return;

			// If Alpine's package step failed because PRoot DNS is blocked, seed
			// /etc/hosts through the Android shell and finish the install step.
			await this.seedAlpineHostsDoh(executors);
			if (terminal.startAxs) {
				try {
					const recovered = await terminal.startAxs(true, onLog, onError);
					if (recovered !== false) return;
				} catch (err) {
					lastLog = err instanceof Error ? err.message : String(err);
				}
			}
			throw new Error(
				terminal.lastInstallError ||
					lastLog ||
					"Acode Terminal (Alpine) installation failed",
			);
		})().finally(() => {
			if (this.alpineInstallPromise === promise) {
				this.alpineInstallPromise = null;
			}
		});
		this.alpineInstallPromise = promise;
		return promise;
	}

	private async seedAlpineHostsDoh(executors: ExecutorPair): Promise<boolean> {
		if (!getTerminalApi()) return false;
		try {
			const resolved = await Promise.all(
				DOH_HOSTS.map(async (host) => {
					const ip = await resolveDohIp(host);
					return ip ? ([host, ip] as [string, string]) : null;
				}),
			);
			const pairs = resolved.filter(
				(pair): pair is [string, string] => pair !== null,
			);
			if (pairs.length === 0) return false;
			await executors.background.execute(
				buildAlpineSeedHostsCommand(pairs),
				false,
			);
			return true;
		} catch {
			return false;
		}
	}

	private resolveExecutors(): ExecutorPair | null {
		if (this.executorOverride !== undefined) {
			this.executors = this.executorOverride
				? { foreground: this.executorOverride, background: this.executorOverride }
				: null;
			return this.executors;
		}
		const global = globalThis as Record<string, unknown>;
		const candidate = global.Executor as
			| (ExecutorLike & { BackgroundExecutor?: ExecutorLike })
			| undefined;
		if (!candidate) {
			this.executors = null;
			return null;
		}
		this.executors = {
			foreground: candidate,
			background: candidate.BackgroundExecutor ?? candidate,
		};
		return this.executors;
	}

	private handleOutput(type: string, data: string, seq: number): void {
		if (this.disposed || seq !== this.startSeq) return;
		const text = String(data ?? "");

		if (text.includes(RETRY_MARKER)) {
			this.buffer = "";
			this.host = this.publicOverride;
			this.lastError = null;
			if (this.state === "active") this.setState("starting", null);
			return;
		}

		this.buffer = (this.buffer + text).slice(-8192);

		const parsed = findTunnelHost(this.buffer);
		if (parsed) {
			if (!this.publicOverride) {
				if (this.host !== parsed) {
					this.host = parsed;
					this.startedAt = this.startedAt ?? Date.now();
					if (this.state !== "active") {
						this.setState("active", null);
						this.showToast(`Tunnel active: ${parsed}/mcp`);
					} else {
						this.emitStatus();
					}
				} else if (this.state !== "active") {
					this.setState("active", null);
				}
			}
			return;
		}

		if (
			/(failed to|error:|could not|cannot |not found|permission denied|address already in use|unable to|connection refused|connection timed out|operation timed out|connection reset|connection closed|no route to host|network is unreachable|host key verification failed|kex_exchange|banner exchange|ssh: connect|level=fatal)/i.test(
				text,
			)
		) {
			this.lastError = text.trim().slice(0, 240);
		}

		if (type === "exit") {
			this.processId = null;
			if (this.state === "active") {
				this.setState(
					"stopped",
					"Tunnel process exited; tap Start Tunnel to reconnect.",
				);
			} else {
				const code = text.trim();
				const reason =
					this.lastError ||
					(code && code !== "0"
						? `Tunnel process exited with code ${code}`
						: "Tunnel process exited before creating a public URL.");
				this.setState("error", `${reason}. ${TUNNEL_HINT}`);
			}
		}
	}

	private setState(state: TunnelState, error: string | null): void {
		this.state = state;
		this.lastError = error;
		this.emitStatus();
	}

	private emitStatus(): void {
		const snap = this.getStatus();
		for (const listener of this.statusListeners) listener(snap);
	}
}

// Backwards-compatible alias for older imports.
export { TunnelManager as CloudflareTunnel };

function parseSshPath(output: string): string | null {
	const lines = String(output ?? "")
		.split(/\r?\n/)
		.map((line) => line.trim())
		.filter(Boolean);
	const marker = [...lines]
		.reverse()
		.find((line) => line.startsWith(`${SSH_BIN_MARKER}=`));
	const last = lines[lines.length - 1] ?? "";
	const path = marker
		? marker.slice(SSH_BIN_MARKER.length + 1)
		: last || null;
	if (
		!path ||
		/\s/.test(path) ||
		path.includes("failed") ||
		path.includes("error")
	) {
		return null;
	}
	return path;
}

function getTerminalApi(): TerminalApi | null {
	const candidate = (globalThis as Record<string, unknown>).Terminal as
		| TerminalApi
		| undefined;
	return candidate ?? null;
}
