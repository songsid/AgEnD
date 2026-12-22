import assert from "node:assert/strict";
import { test } from "node:test";
import type { LocalRuntimeConfig } from "../../src/config.js";
import { RuntimeError } from "../../src/daemon-runtime.js";
import { DEFAULT_HEALTH_PORT, LocalRuntime, healthPortFrom, type ExecResult, type LocalRuntimeDeps } from "../../src/local-runtime.js";

const HOME = "/scratch/ag";
const TOKEN = "f".repeat(48);
const NODE = "/opt/agend/node_modules/@songsid/agend-node-linux-x64/bin/node";
const ENTRY = "/opt/agend/dist/cli.js";
const CONFIG: LocalRuntimeConfig = { kind: "local", agendHome: HOME, agendCommand: "/opt/agend/launcher/agend", env: { PATH: "/usr/bin", HOME: "/scratch/hm", AGEND_HOME: "/somewhere/else" } };

interface Recorded {
  runs: Array<{ file: string; args: string[]; env: Record<string, string> }>;
  spawns: Array<{ file: string; args: string[]; env: Record<string, string>; cwd: string; logPath: string }>;
  requests: Array<{ url: string; method: string; headers: Record<string, string> }>;
}

function harness(options: {
  files?: Record<string, string>;
  alive?: number[];
  select?: ExecResult;
  stop?: ExecResult;
  respond?: (url: string) => Response | Promise<Response>;
  ownExecutable?: string;
  realpath?: (path: string) => string;
} = {}): { deps: LocalRuntimeDeps; seen: Recorded } {
  const files: Record<string, string> = { [`${HOME}/fleet.yaml`]: "health_port: 29411\ninstances: {}\n", [`${HOME}/web.token`]: `${TOKEN}\n`, ...options.files };
  const seen: Recorded = { runs: [], spawns: [], requests: [] };
  const deps: LocalRuntimeDeps = {
    run: async (file, args, { env }) => {
      seen.runs.push({ file, args: [...args], env });
      if (args[0] === "--agend-select-json") return options.select ?? { code: 0, stdout: JSON.stringify({ node: NODE, source: "bundled", pkgDir: "/opt/agend", entry: ENTRY, warning: null }) + "\n", stderr: "" };
      return options.stop ?? { code: 0, stdout: "Fleet stopped\n", stderr: "" };
    },
    spawnDetached: (file, args, { env, cwd, logPath }) => {
      seen.spawns.push({ file, args: [...args], env, cwd, logPath });
      return { pid: 4242, exited: new Promise(() => { /* still running */ }) };
    },
    readFile: path => {
      const text = files[path];
      if (text === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      return text;
    },
    exists: path => path in files || path === HOME,
    realpath: options.realpath ?? (path => path),
    isAlive: pid => (options.alive ?? []).includes(pid),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      seen.requests.push({ url, method: init?.method ?? "GET", headers: { ...(init?.headers as Record<string, string> | undefined) } });
      if (!options.respond) throw new TypeError("fetch failed");
      return options.respond(url);
    }) as typeof fetch,
    ownExecutable: options.ownExecutable ?? "/opt/AgEnD Desktop/electron",
  };
  return { deps, seen };
}

const runtimeWith = (h: { deps: LocalRuntimeDeps }, config: LocalRuntimeConfig = CONFIG): LocalRuntime => new LocalRuntime(config, { PATH: "/shell/bin" }, "/shell/logs", h.deps);
const json = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

test("the fleet's address comes from its fleet.yaml, on 127.0.0.1", () => {
  assert.equal(runtimeWith(harness()).origin, "http://127.0.0.1:29411");
  assert.equal(healthPortFrom(null), DEFAULT_HEALTH_PORT);
  assert.equal(healthPortFrom("instances: {}\n"), DEFAULT_HEALTH_PORT);
  assert.equal(healthPortFrom("# only a comment\n"), DEFAULT_HEALTH_PORT);
  assert.equal(healthPortFrom("health_port: 30123\n"), 30123);
  for (const bad of ["health_port: 0\n", "health_port: 70000\n", "health_port: '29411'\n", "health_port: 1.5\n", "health_port: [1]\n", "a: [unclosed\n"]) {
    assert.throws(() => healthPortFrom(bad), RuntimeError, bad);
  }
  const noYaml = harness();
  noYaml.deps.exists = () => false;
  assert.equal(runtimeWith(noYaml).origin, `http://127.0.0.1:${DEFAULT_HEALTH_PORT}`);
});

test("start runs AgEnD's own Node on AgEnD's CLI, detached, for this fleet's folder", async () => {
  const h = harness();
  const runtime = runtimeWith(h);
  await runtime.start();
  assert.deepEqual(h.seen.runs.map(run => [run.file, ...run.args]), [["/opt/agend/launcher/agend", "--agend-select-json"]]);
  assert.equal(h.seen.spawns.length, 1);
  const spawned = h.seen.spawns[0]!;
  assert.equal(spawned.file, NODE);
  assert.deepEqual(spawned.args, [ENTRY, "fleet", "start"]);
  assert.equal(spawned.cwd, HOME);
  assert.equal(spawned.logPath, "/shell/logs/fleet-start.log");
  assert.equal(runtime.startLogPath, "/shell/logs/fleet-start.log");
  // The configured environment, and AGEND_HOME forced to this fleet whatever that environment said.
  assert.deepEqual(spawned.env, { PATH: "/usr/bin", HOME: "/scratch/hm", AGEND_HOME: HOME });
  // The launcher is asked once, not once per command.
  await runtime.stop();
  assert.equal(h.seen.runs.filter(run => run.args[0] === "--agend-select-json").length, 1);
});

test("without a configured environment the daemon inherits the shell's, minus Electron's", async () => {
  const h = harness();
  const runtime = new LocalRuntime({ kind: "local", agendHome: HOME, agendCommand: "agend" }, { PATH: "/shell/bin", ELECTRON_RUN_AS_NODE: "1", AGEND_HOME: "/other" }, "/shell/logs", h.deps);
  await runtime.start();
  assert.deepEqual(h.seen.spawns[0]!.env, { PATH: "/shell/bin", AGEND_HOME: HOME });
  assert.equal(h.seen.runs[0]!.file, "agend");
});

test("the daemon is never started on the shell's own binary", async () => {
  const h = harness({ ownExecutable: "/link/to/node", realpath: path => (path === "/link/to/node" ? NODE : path) });
  await assert.rejects(runtimeWith(h).start(), (err: unknown) => err instanceof RuntimeError && /this app/.test(err.message));
  assert.equal(h.seen.spawns.length, 0);
});

test("a launcher that cannot say what to run starts nothing, and is asked again next time", async () => {
  const refusing = harness({ select: { code: 1, stdout: JSON.stringify({ error: "its bundled Node is missing", recovery: "npm install -g @songsid/agend" }) + "\n", stderr: "" } });
  const runtime = runtimeWith(refusing);
  await assert.rejects(runtime.start(), (err: unknown) => err instanceof RuntimeError && /bundled Node is missing/.test(err.message) && /To repair: npm install/.test(err.message));
  await assert.rejects(runtime.stop(), RuntimeError);
  assert.equal(refusing.seen.runs.length, 2);
  assert.equal(refusing.seen.spawns.length, 0);

  const missing = harness({ select: { code: null, stdout: "", stderr: "" } });
  await assert.rejects(runtimeWith(missing).start(), (err: unknown) => err instanceof RuntimeError && /not found/.test(err.message));

  for (const answer of [{ node: "node", entry: ENTRY }, { node: NODE, entry: "dist/cli.js" }, { node: NODE }, []]) {
    const odd = harness({ select: { code: 0, stdout: JSON.stringify(answer), stderr: "" } });
    await assert.rejects(runtimeWith(odd).start(), RuntimeError, JSON.stringify(answer));
    assert.equal(odd.seen.spawns.length, 0);
  }
});

test("stop asks this fleet to stop through its own CLI, and reports a refusal in one line", async () => {
  const ok = harness();
  assert.deepEqual(await runtimeWith(ok).stop(), { ok: true, message: "" });
  const stop = ok.seen.runs.at(-1)!;
  assert.deepEqual([stop.file, ...stop.args], [NODE, ENTRY, "fleet", "stop"]);
  assert.equal(stop.env.AGEND_HOME, HOME);

  const refused = harness({ stop: { code: 1, stdout: "", stderr: "\nFleet is not running (no PID file found)\nmore\n" } });
  assert.deepEqual(await runtimeWith(refused).stop(), { ok: false, message: "Fleet is not running (no PID file found)" });
  const silent = harness({ stop: { code: null, stdout: "", stderr: "" } });
  assert.deepEqual(await runtimeWith(silent).stop(), { ok: false, message: "The stop command failed" });
});

test("a probe tells answering from ready, and this fleet's process from a stale or foreign pid file", async () => {
  const starting = harness({ respond: () => json(503, { status: "degraded", startupComplete: false }), files: { [`${HOME}/fleet.pid`]: "4242\n" }, alive: [4242] });
  assert.deepEqual(await runtimeWith(starting).probe(), { answering: true, startupComplete: false, pid: 4242 });
  assert.equal(starting.seen.requests[0]!.url, "http://127.0.0.1:29411/health");

  const ready = harness({ respond: () => json(200, { status: "ok", startupComplete: true }), files: { [`${HOME}/fleet.pid`]: "4242" }, alive: [4242] });
  assert.deepEqual(await runtimeWith(ready).probe(), { answering: true, startupComplete: true, pid: 4242 });

  // Ready means the fleet says so itself: a truthy look-alike or a page that is not JSON is not ready.
  for (const respond of [() => json(200, { startupComplete: "true" }), () => json(200, { status: "ok" }), () => new Response("<html>", { status: 200 })]) {
    assert.equal((await runtimeWith(harness({ respond })).probe()).startupComplete, false);
  }

  const down = harness({ files: { [`${HOME}/fleet.pid`]: "4242" }, alive: [] });
  assert.deepEqual(await runtimeWith(down).probe(), { answering: false, startupComplete: false, pid: null });

  const foreign = harness({ respond: () => json(200, { startupComplete: true }) });
  assert.deepEqual(await runtimeWith(foreign).probe(), { answering: true, startupComplete: true, pid: null });

  for (const text of ["", "abc", "-5", "1", "0", "42 43", "4242abc"]) {
    const odd = harness({ files: { [`${HOME}/fleet.pid`]: text }, alive: [1, 42, 4242, 5] });
    assert.equal((await runtimeWith(odd).probe()).pid, null, JSON.stringify(text));
  }
});

test("a sign-in code is asked for with the token in a header, and comes back wrapped", async () => {
  const h = harness({ respond: () => json(200, { code: "AB12-cd34", expiresAt: 1 }) });
  const code = await runtimeWith(h).issueSigninCode();
  assert.equal(code.reveal(), "AB12-cd34");
  assert.equal(String(code), "[secret]");
  const request = h.seen.requests[0]!;
  assert.equal(request.url, "http://127.0.0.1:29411/auth/issue-code");
  assert.equal(request.method, "POST");
  assert.deepEqual(request.headers, { "X-Agend-Token": TOKEN, "X-Agend-Code-Delivery": "url" });
  assert.ok(!request.url.includes(TOKEN));
  // Nothing was run to get it: the token is in no command line.
  assert.equal(h.seen.runs.length + h.seen.spawns.length, 0);
});

test("a failed sign-in request is reported without the token or anything the fleet sent back", async () => {
  const cases: Array<[string, Parameters<typeof harness>[0], RegExp]> = [
    ["refused", { respond: () => json(401, { error: `bad token ${TOKEN}` }) }, /HTTP 401/],
    ["no code", { respond: () => json(200, { note: TOKEN }) }, /HTTP 200/],
    ["odd code", { respond: () => json(200, { code: `${TOKEN}` }) }, /HTTP 200/],
    ["not json", { respond: () => new Response(TOKEN, { status: 500 }) }, /HTTP 500/],
    ["network", { respond: () => { throw new TypeError(`connect ECONNREFUSED 127.0.0.1:29411 with header ${TOKEN}`); } }, /^The fleet did not answer the sign-in request \(TypeError\)$/],
    ["no token file", { files: { [`${HOME}/web.token`]: undefined as unknown as string } }, /web token cannot be read/],
    ["empty token file", { files: { [`${HOME}/web.token`]: "\n" } }, /web token is empty/],
  ];
  for (const [what, options, expected] of cases) {
    const h = harness(options);
    if (what === "no token file") h.deps.readFile = path => { if (path.endsWith("web.token")) throw new Error("ENOENT"); return "health_port: 29411\n"; };
    await assert.rejects(runtimeWith(h).issueSigninCode(), (err: unknown) => {
      assert.ok(err instanceof RuntimeError, what);
      assert.match(err.message, expected, what);
      assert.ok(!err.message.includes(TOKEN), `${what} leaked the token`);
      return true;
    });
  }
});
