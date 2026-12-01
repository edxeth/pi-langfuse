import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runLangfuseInit } from "./local-init.js";

const CLICKHOUSE_SYSTEM_LOGS_MOUNT =
	"      - ./clickhouse-system-logs.xml:/etc/clickhouse-server/config.d/pi-langfuse-system-logs.xml:ro\n";

function composeService(compose: string, service: string) {
	return compose
		.split(new RegExp(`^  ${service}:\\n`, "m"))[1]
		?.split(/^ {2}\S|^\S/m)[0];
}

type Notification = { message: string; type?: string };

function createContext(
	notifications: Notification[] = [],
	overrides: Record<string, unknown> = {},
) {
	return {
		hasUI: false,
		ui: {
			notify: (message: string, type?: string) => {
				notifications.push({ message, type });
			},
			input: async () => undefined,
			confirm: async () => false,
			select: async () => undefined,
		},
		...overrides,
	} as never;
}

describe("/langfuse-init", () => {
	let agentDir: string;
	let oldAgentDir: string | undefined;

	beforeEach(async () => {
		agentDir = await mkdtemp(join(tmpdir(), "pi-langfuse-init-test-"));
		oldAgentDir = process.env.PI_CODING_AGENT_DIR;
		process.env.PI_CODING_AGENT_DIR = agentDir;
	});

	afterEach(async () => {
		if (oldAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = oldAgentDir;
		await rm(agentDir, { recursive: true, force: true });
	});

	it("creates a local Docker stack config by default", async () => {
		const notifications: Notification[] = [];

		await runLangfuseInit("--yes --no-start", createContext(notifications));

		const config = JSON.parse(
			await readFile(join(agentDir, "langfuse", "pi-langfuse.json"), "utf-8"),
		);
		// The stack publishes IPv4 loopback only. `localhost` resolves to ::1
		// first on many hosts, and every new connection then waits about 250 ms
		// for the IPv6 attempt to give up.
		expect(config).toMatchObject({
			enabled: true,
			host: "http://127.0.0.1:3100",
			localAutostart: true,
		});
		expect(config.publicKey).toMatch(/^pk-lf-local-/);
		expect(config.secretKey).toMatch(/^sk-lf-local-/);
		const compose = await readFile(
			join(agentDir, "langfuse", "docker-compose.yml"),
			"utf-8",
		);
		expect(compose).toContain("langfuse-web");
		for (const [service, test, timeout, startPeriod] of [
			["minio", '["CMD", "mc", "ready", "local"]', "5s", "60s"],
			["redis", '["CMD", "redis-cli", "ping"]', "10s", "60s"],
			["postgres", '["CMD-SHELL", "pg_isready -U postgres"]', "3s", "60s"],
			[
				"clickhouse",
				"wget --no-verbose --tries=1 --spider http://localhost:8123/ping || exit 1",
				"5s",
				"120s",
			],
		]) {
			const serviceConfig = compose
				.split(new RegExp(`^  ${service}:\\n`, "m"))[1]
				?.split(/^ {2}\S|^\S/m)[0];
			expect(serviceConfig).toContain(`      test: ${test}\n`);
			expect(serviceConfig).toContain(`      timeout: ${timeout}\n`);
			expect(serviceConfig).toContain("      interval: 30s\n");
			expect(serviceConfig).toContain("      start_interval: 2s\n");
			expect(serviceConfig).toContain(`      start_period: ${startPeriod}\n`);
			expect(serviceConfig).toContain("      retries: 3\n");
		}
		expect(notifications.map((n) => n.message).join("\n")).toContain(
			"Local Langfuse initialized",
		);
	});

	it("writes secret-bearing files with owner-only permissions", async () => {
		await runLangfuseInit("--yes --no-start", createContext([]));

		const dir = join(agentDir, "langfuse");
		const configMode = (await stat(join(dir, "pi-langfuse.json"))).mode & 0o777;
		const envMode = (await stat(join(dir, ".env"))).mode & 0o777;
		const composeMode =
			(await stat(join(dir, "docker-compose.yml"))).mode & 0o777;
		const dirMode = (await stat(dir)).mode & 0o777;

		// umask-independent: no access for group or other on secrets or the container dir
		expect(configMode & 0o077).toBe(0);
		expect(envMode & 0o077).toBe(0);
		expect(dirMode & 0o077).toBe(0);
		expect(composeMode & 0o022).toBe(0);
	});

	// Requirement: ClickHouse (UID 101 in its container) reads a config.d file
	// that bounds its system logs; init ships it and Compose mounts it read-only.
	it("local init ships a ClickHouse config that bounds system logs", async () => {
		await runLangfuseInit("--yes --no-start", createContext([]));

		const dir = join(agentDir, "langfuse");
		const xmlMode =
			(await stat(join(dir, "clickhouse-system-logs.xml"))).mode & 0o777;
		expect(xmlMode).toBe(0o644);
		const compose = await readFile(join(dir, "docker-compose.yml"), "utf-8");
		const clickhouse = composeService(compose, "clickhouse");
		expect(clickhouse).toContain(CLICKHOUSE_SYSTEM_LOGS_MOUNT);
		expect(compose.split("clickhouse-system-logs.xml")).toHaveLength(2);
	});

	// Requirement: the ClickHouse config stays readable by UID 101 under a strict
	// umask, while secrets stay owner-only.
	it("keeps the ClickHouse config world-readable and secrets owner-only under umask 077", async () => {
		const script = join(agentDir, "init-under-umask.mjs");
		await writeFile(
			script,
			`process.umask(0o077);
const { runLangfuseInit } = await import(process.argv[2]);
const ctx = { hasUI: false, ui: { notify() {}, input: async () => undefined, confirm: async () => false, select: async () => undefined } };
await runLangfuseInit("--yes --no-start", ctx);
`,
		);
		const moduleUrl = new URL("./local-init.ts", import.meta.url).href;
		// vite-node loads the TypeScript module on every supported Node (>=22),
		// with or without native type stripping. The child inherits the
		// sandboxed environment pinned by test/setup.ts.
		const viteNode = fileURLToPath(
			new URL("../node_modules/.bin/vite-node", import.meta.url),
		);
		const child = spawn(viteNode, [script, moduleUrl], {
			env: { ...process.env, PI_CODING_AGENT_DIR: agentDir },
			stdio: ["ignore", "ignore", "pipe"],
		});
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		const code = await new Promise<number | null>((resolve, reject) => {
			child.on("error", reject);
			child.on("close", resolve);
		});
		expect(code, stderr).toBe(0);

		const dir = join(agentDir, "langfuse");
		const mode = async (name: string) =>
			(await stat(join(dir, name))).mode & 0o777;
		expect(await mode("clickhouse-system-logs.xml")).toBe(0o644);
		expect(await mode(".env")).toBe(0o600);
		expect(await mode("pi-langfuse.json")).toBe(0o600);
	}, 15000);

	it("writes remote pi-langfuse.json with owner-only permissions", async () => {
		await runLangfuseInit(
			"--yes --remote --public-key pk-test --secret-key sk-test",
			createContext([]),
		);

		const configMode =
			(await stat(join(agentDir, "langfuse", "pi-langfuse.json"))).mode & 0o777;
		expect(configMode & 0o077).toBe(0);
	});

	function envPassword(dir: string) {
		return readFile(join(dir, ".env"), "utf-8").then((content) =>
			content
				.split("\n")
				.find((line) => line.startsWith("LANGFUSE_INIT_USER_PASSWORD="))
				?.slice("LANGFUSE_INIT_USER_PASSWORD=".length),
		);
	}

	it("generates a unique login password when none is provided", async () => {
		const notifications: Notification[] = [];

		await runLangfuseInit("--yes --no-start", createContext(notifications));
		const first = await envPassword(join(agentDir, "langfuse"));

		expect(first).toBeTruthy();
		expect(first).not.toBe("local-langfuse");
		expect(first?.length).toBeGreaterThanOrEqual(12);
		expect(notifications.map((n) => n.message).join("\n")).toContain(first);

		const secondAgentDir = `${agentDir}-second`;
		process.env.PI_CODING_AGENT_DIR = secondAgentDir;
		try {
			await runLangfuseInit("--yes --no-start", createContext([]));
		} finally {
			process.env.PI_CODING_AGENT_DIR = agentDir;
		}
		const second = await envPassword(join(secondAgentDir, "langfuse"));
		await rm(secondAgentDir, { recursive: true, force: true });
		expect(second).toBeTruthy();
		expect(second).not.toBe(first);
	});

	it("keeps an explicitly provided login password", async () => {
		const notifications: Notification[] = [];

		await runLangfuseInit(
			"--yes --no-start --password correct-horse-battery",
			createContext(notifications),
		);

		await expect(envPassword(join(agentDir, "langfuse"))).resolves.toBe(
			"correct-horse-battery",
		);
		expect(notifications.at(-1)?.message).toContain("correct-horse-battery");
	});

	it("tells the user how to recover the generated password when Compose start fails", async () => {
		const notifications: Notification[] = [];
		const realPath = process.env.PATH;
		// Hidden PATH makes execFile("docker") fail with ENOENT; no real Docker runs.
		process.env.PATH = "";
		try {
			await runLangfuseInit("--yes", createContext(notifications));
		} finally {
			process.env.PATH = realPath;
		}

		const messages = notifications.map((n) => n.message).join("\n");
		expect(notifications.some((n) => n.type === "error")).toBe(true);
		expect(messages).toContain("docker compose up -d");
		expect(messages).toContain("LANGFUSE_INIT_USER_PASSWORD");
		expect(messages).toContain(join(agentDir, "langfuse", ".env"));
		// The generated credentials were still written for later recovery.
		const env = await readFile(join(agentDir, "langfuse", ".env"), "utf-8");
		expect(env).toMatch(/LANGFUSE_INIT_USER_PASSWORD=.+/);
	}, 15000);
	it("points at PI_LANGFUSE_CONFIG when init targets a custom directory", async () => {
		const notifications: Notification[] = [];
		const customDir = join(agentDir, "custom-langfuse");

		await runLangfuseInit(
			`--yes --remote --dir ${customDir} --public-key pk-custom --secret-key sk-custom`,
			createContext(notifications),
		);

		const messages = notifications.map((n) => n.message).join("\n");
		expect(messages).toContain("PI_LANGFUSE_CONFIG");
		expect(messages).toContain(join(customDir, "pi-langfuse.json"));

		const config = JSON.parse(
			await readFile(join(customDir, "pi-langfuse.json"), "utf-8"),
		);
		expect(config.publicKey).toBe("pk-custom");
	});

	it("derives the Compose web port from a custom loopback host", async () => {
		await runLangfuseInit(
			"--yes --local --no-start --host http://localhost:3200",
			createContext([]),
		);

		const dir = join(agentDir, "langfuse");
		await expect(
			readFile(join(dir, "docker-compose.yml"), "utf-8"),
		).resolves.toContain("127.0.0.1:3200:3000");
		const config = JSON.parse(
			await readFile(join(dir, "pi-langfuse.json"), "utf-8"),
		);
		expect(config.host).toBe("http://localhost:3200");
		await expect(readFile(join(dir, ".env"), "utf-8")).resolves.toContain(
			"NEXTAUTH_URL=http://localhost:3200",
		);
	});

	it("rejects local hosts that are not loopback http URLs", async () => {
		const notifications: Notification[] = [];

		await runLangfuseInit(
			"--yes --local --no-start --host http://0.0.0.0:3100",
			createContext(notifications),
		);
		expect(notifications.at(-1)?.type).toBe("error");
		expect(notifications.at(-1)?.message).toContain("loopback");
		await expect(
			readFile(join(agentDir, "langfuse", "pi-langfuse.json"), "utf-8"),
		).rejects.toThrow();

		await runLangfuseInit(
			"--yes --local --no-start --host https://localhost:3100",
			createContext(notifications),
		);
		expect(notifications.at(-1)?.type).toBe("error");
		await expect(
			readFile(join(agentDir, "langfuse", "pi-langfuse.json"), "utf-8"),
		).rejects.toThrow();

		// The generated stack publishes 127.0.0.1 only, so [::1] would be unreachable.
		await runLangfuseInit(
			"--yes --local --no-start --host http://[::1]:3100",
			createContext(notifications),
		);
		expect(notifications.at(-1)?.type).toBe("error");
		expect(notifications.at(-1)?.message).toContain("[::1]");
		await expect(
			readFile(join(agentDir, "langfuse", "pi-langfuse.json"), "utf-8"),
		).rejects.toThrow();
	});

	it("lets the interactive wizard choose remote setup", async () => {
		const notifications: Notification[] = [];
		const inputs = ["https://cloud.langfuse.com", "pk-wizard", "sk-wizard"];

		await runLangfuseInit(
			"",
			createContext(notifications, {
				hasUI: true,
				ui: {
					notify: (message: string, type?: string) => {
						notifications.push({ message, type });
					},
					select: async () => "Remote / Langfuse Cloud",
					input: async () => inputs.shift(),
					confirm: async () => true,
				},
			}),
		);

		const config = JSON.parse(
			await readFile(join(agentDir, "langfuse", "pi-langfuse.json"), "utf-8"),
		);
		expect(config).toMatchObject({
			publicKey: "pk-wizard",
			secretKey: "sk-wizard",
			host: "https://cloud.langfuse.com",
			localAutostart: false,
		});
		expect(notifications.at(-1)?.message).toContain(
			"Remote Langfuse configured",
		);
	});

	it("configures a remote Langfuse endpoint without creating a local Docker stack", async () => {
		const notifications: Notification[] = [];

		await runLangfuseInit(
			"--yes --remote --host https://cloud.langfuse.com --public-key pk-test --secret-key sk-test",
			createContext(notifications),
		);

		const config = JSON.parse(
			await readFile(join(agentDir, "langfuse", "pi-langfuse.json"), "utf-8"),
		);
		expect(config).toMatchObject({
			enabled: true,
			publicKey: "pk-test",
			secretKey: "sk-test",
			host: "https://cloud.langfuse.com",
			localAutostart: false,
		});
		await expect(
			readFile(join(agentDir, "langfuse", "docker-compose.yml"), "utf-8"),
		).rejects.toThrow();
		expect(notifications.at(-1)?.message).toContain(
			"Remote Langfuse configured",
		);
	});
});
