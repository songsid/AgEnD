import assert from "node:assert/strict";
import { test } from "node:test";
import type { LocalRuntimeConfig } from "../../src/config.js";
import { RuntimeError, type FleetPresence } from "../../src/daemon-runtime.js";
import { FLEET_IDENTITY_PATH, fleetIdentityProof } from "../../src/fleet-identity-proof.js";
import { AGENT_BROWSER_MCP_CLI_ENV, agentBrowserDetection, agentBrowserForMessage } from "../../src/agent-browser-link.js";
import { DEFAULT_HEALTH_PORT, LocalRuntime, NO_PROOF_ROUTE, REPAIR_AND_REOPEN, DETECTION_FILE, agentBrowserSnapshotFrom, agentNamesFrom, browserDetectionFrom, healthPortFrom, isFleetStartCommandLine, type ExecResult, type LocalRuntimeDeps } from "../../src/local-runtime.js";
import type { LoopbackResponse } from "../../src/loopback-http.js";

const HOME = "/scratch/ag";
const TOKEN = "f".repeat(48);
const NODE = "/opt/agend/node_modules/@songsid/agend-node-linux-x64/bin/node";
const ENTRY = "/opt/agend/dist/cli.js";
const CONFIG: LocalRuntimeConfig = { kind: "local", agendHome: HOME, agendCommand: "/opt/agend/launcher/agend", env: { PATH: "/usr/bin", HOME: "/scratch/hm", AGEND_HOME: "/somewhere/else" } };

const FLEET_PID = 4242;
const FLEET_CMD = `${NODE} ${ENTRY} fleet start`;
const GEN = "a1".repeat(16);
const lock = (over: Record<string, unknown> = {}): string => JSON.stringify({ pid: FLEET_PID, nonce: GEN, createdAt: "2026-12-01T10:00:05.000Z", role: "fleet", ...over }) + "\n";

interface Recorded {
  runs: Array<{ file: string; args: string[]; env: Record<string, string> }>;
  spawns: Array<{ file: string; args: string[]; env: Record<string, string>; cwd: string; logPath: string }>;
  requests: Array<{ url: string; method: string; headers: Record<string, string>; body?: string }>;
}

interface Options {
  /** Files of the fleet's folder by name; `undefined` removes a default, an Error makes the read fail with it. */
  files?: Record<string, string | Error | undefined>;
  /** Living processes: pid → command line ("" for one that cannot be inspected). */
  processes?: Record<number, string>;
  select?: ExecResult;
  stop?: ExecResult;
  respond?: (url: string) => LoopbackResponse;
  /** Whether this system lets command lines be read (Linux). Default: yes. */
  readsCommandLines?: boolean;
  ownExecutable?: string;
  realpath?: (path: string) => string;
  /** Runs when the launcher is asked: lets a test change the world between the look and the command. */
  onSelect?: (world: World) => void;
}
interface World {
  deps: LocalRuntimeDeps; seen: Recorded; files: Record<string, string | Error | undefined>; processes: Record<number, string>;
  /**
   * How what answers on the fleet's address deals with a challenge. "fleet": as this folder's fleet does, with its
   * token, the lock record on disk and its own port. Anything else is a way of not being it.
   */
  answers: "fleet" | "another token" | "another nonce" | "another pid" | "another port" | "no route" | "nonsense" | "silent";
  challenges: string[];
  /** What tells one process from a later one with the same id. Default: one value per id; null means "cannot be read". */
  /** Whether anything answers HTTP on the fleet's address; a test can switch it off between looks. */
  net: { up: boolean };
  /** Ends the process the shell started, as its exit would. */
  childExit: () => void;
}

/** A fleet that is up: lock, pid file, a living fleet-start process, and the listening socket is that process's own. */
const RUNNING: Options = {
  files: { "fleet.lock": lock(), "fleet.pid": `${FLEET_PID}\n` },
  processes: { [FLEET_PID]: FLEET_CMD },
  respond: () => json(200, { status: "ok", startupComplete: true }),
};

function harness(options: Options = {}): World {
  const files: Record<string, string | Error | undefined> = { "fleet.yaml": "health_port: 29411\ninstances: {}\n", "web.token": `${TOKEN}\n`, ...options.files };
  const processes = { ...options.processes };
  const seen: Recorded = { runs: [], spawns: [], requests: [] };
  const world = { seen, files, processes, answers: "fleet", challenges: [], net: { up: true }, childExit: () => { /* set by start */ } } as unknown as World;
  /** What a fleet on this address would answer: it reads its own lock record, as the real one keeps it in memory. */
  const prove = (body: string | undefined): LoopbackResponse => {
    if (world.answers === "no route") return json(404, { error: "not found" });
    if (world.answers === "nonsense") return json(200, { proof: "yes, it is me" });
    const challenge = (JSON.parse(body ?? "{}") as { challenge: string }).challenge;
    const record = JSON.parse(String(files["fleet.lock"])) as { nonce: string; pid: number };
    return json(200, { proof: fleetIdentityProof(world.answers === "another token" ? "e".repeat(48) : TOKEN, {
      port: world.answers === "another port" ? 29412 : 29411, challenge,
      nonce: world.answers === "another nonce" ? "9f".repeat(16) : record.nonce, pid: world.answers === "another pid" ? record.pid + 1 : record.pid }) });
  };
  world.deps = {
    run: async (file, args, { env }) => {
      seen.runs.push({ file, args: [...args], env });
      if (args[0] === "--agend-select-json") {
        options.onSelect?.(world);
        return options.select ?? { code: 0, stdout: JSON.stringify({ node: NODE, source: "bundled", pkgDir: "/opt/agend", entry: ENTRY, warning: null }) + "\n", stderr: "" };
      }
      return options.stop ?? { code: 0, stdout: "Fleet stopped\n", stderr: "" };
    },
    spawnDetached: (file, args, { env, cwd, logPath }) => {
      seen.spawns.push({ file, args: [...args], env, cwd, logPath });
      return { pid: FLEET_PID, exited: new Promise(resolve => { world.childExit = () => resolve({ code: 0, signal: null }); }) };
    },
    readFile: path => {
      assert.ok(path.startsWith(`${HOME}/`), `read outside the fleet's folder: ${path}`);
      const content = files[path.slice(HOME.length + 1)];
      if (content === undefined) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if (content instanceof Error) throw content;
      return content;
    },
    exists: path => path === HOME || files[path.slice(HOME.length + 1)] !== undefined,
    realpath: options.realpath ?? (path => path),
    isAlive: pid => pid in processes,
    commandLine: pid => processes[pid] ?? "",
    readsCommandLines: options.readsCommandLines !== false,
    newChallenge: () => { const challenge = (world.challenges.length + 1).toString(16).padStart(64, "0"); world.challenges.push(challenge); return challenge; },
    request: async (url, init) => {
      seen.requests.push({ url, method: init.method ?? "GET", headers: { ...init.headers }, ...(init.body === undefined ? {} : { body: init.body }) });
      if (!options.respond || !world.net.up) throw Object.assign(new Error("ConnectionError"), { name: "ConnectionError" });
      if (url.endsWith(FLEET_IDENTITY_PATH)) {
        if (world.answers === "silent") throw Object.assign(new Error("TimeoutError"), { name: "TimeoutError" });
        return prove(init.body);
      }
      return options.respond(url);
    },
    ownExecutable: options.ownExecutable ?? "/opt/AgEnD Desktop/electron",
  };
  return world;
}

const runtimeWith = (h: { deps: LocalRuntimeDeps }, config: LocalRuntimeConfig = CONFIG): LocalRuntime => new LocalRuntime(config, { PATH: "/shell/bin" }, "/shell/logs", h.deps);
function json(status: number, body: unknown): LoopbackResponse { return { status, text: JSON.stringify(body) }; }
const presence = async (options: Options): Promise<FleetPresence> => (await runtimeWith(harness(options)).probe()).fleet;
const credentialed = (seen: Recorded): number => seen.requests.filter(request => Object.keys(request.headers).some(name => /^(x-agend-token|cookie|authorization)$/i.test(name))).length;

test("the fleet's address comes from its fleet.yaml, on 127.0.0.1, written as pages report their origin", () => {
  assert.equal(runtimeWith(harness()).origin, "http://127.0.0.1:29411");
  assert.equal(healthPortFrom(null), DEFAULT_HEALTH_PORT);
  assert.equal(healthPortFrom("instances: {}\n"), DEFAULT_HEALTH_PORT);
  assert.equal(healthPortFrom("# only a comment\n"), DEFAULT_HEALTH_PORT);
  assert.equal(healthPortFrom("health_port: 30123\n"), 30123);
  for (const bad of ["health_port: 0\n", "health_port: 70000\n", "health_port: '29411'\n", "health_port: 1.5\n", "health_port: [1]\n", "a: [unclosed\n"]) {
    assert.throws(() => healthPortFrom(bad), RuntimeError, bad);
  }
  const noYaml = harness({ files: { "fleet.yaml": undefined } });
  assert.equal(runtimeWith(noYaml).origin, `http://127.0.0.1:${DEFAULT_HEALTH_PORT}`);
  // Port 80 is HTTP's default: a page there reports its origin without a port, and so must the runtime, or the
  // fleet's own pages would be taken for another site.
  const eighty = runtimeWith(harness({ files: { "fleet.yaml": "health_port: 80\n" } }));
  assert.equal(eighty.origin, "http://127.0.0.1");
  assert.equal(eighty.origin, new URL("http://127.0.0.1:80/ui").origin);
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
  await runtime.start();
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
  await assert.rejects(runtime.start(), RuntimeError);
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

test("a fleet command line is told by AgEnD's own rule", () => {
  for (const yes of [FLEET_CMD, "agend fleet start", "/usr/bin/node /x/dist/cli.js fleet  start general", "tsx src/cli.ts fleet start"]) assert.ok(isFleetStartCommandLine(yes), yes);
  for (const no of ["", "Xvfb :99 -screen 0 1280x860x24", "node server.js", `${NODE} ${ENTRY} fleet stop`, "vim fleet start notes.txt", `${NODE} ${ENTRY} web`]) assert.ok(!isFleetStartCommandLine(no), no);
});

test("a pid file that names another living program contradicts a live fleet's lock: unknown, whatever that program is", async () => {
  const withOther = (cmd: string): Options => ({ ...RUNNING, files: { "fleet.lock": lock(), "fleet.pid": "5555" }, processes: { ...RUNNING.processes, 5555: cmd } });
  for (const cmd of ["sleep 600", "Xvfb :99", FLEET_CMD, ""]) {
    const look = await runtimeWith(harness(withOther(cmd))).probe();
    assert.equal(look.fleet.kind, "unknown", JSON.stringify(cmd));
    assert.match((look.fleet as { reason: string }).reason, /different programs/);
    assert.equal(look.listenerIsFleet, null);
  }
  // A pid file left by an earlier fleet, naming nobody alive, is only "not written yet".
  assert.deepEqual(await presence({ ...RUNNING, files: { "fleet.lock": lock(), "fleet.pid": "5555" } }), { kind: "verified", pid: FLEET_PID, generation: GEN, pidFile: false });
  assert.deepEqual(await presence({ ...RUNNING, files: { "fleet.lock": lock(), "fleet.pid": "garbage" } }), { kind: "verified", pid: FLEET_PID, generation: GEN, pidFile: false });
  // With no fleet holding the lock, a leftover pid file naming an unrelated program still does not hold up Start.
  assert.deepEqual(await presence({ files: { "fleet.lock": lock(), "fleet.pid": "5555" }, processes: { 5555: "sleep 600" } }), { kind: "absent" });
});

test("nothing of the fleet: no files, leftovers of a fleet that is gone, or an id that another program got", async () => {
  const absent: Array<[string, Options]> = [
    ["no lock, no pid file", {}],
    ["lock and pid file of a dead process", { files: RUNNING.files }],
    ["pid file of a dead process", { files: { "fleet.pid": "4242" } }],
    ["garbage in the pid file", { files: { "fleet.pid": "abc" } }],
    // The stale-file case of both reviews: the number is alive again, as some unrelated program.
    ["stale pid file, the id is now another program", { files: { "fleet.pid": "4242" }, processes: { 4242: "Xvfb :99 -screen 0 1280x860x24" } }],
    ["stale lock and pid file, the id is now another program", { files: RUNNING.files, processes: { 4242: "/usr/bin/python3 server.py" } }],
    ["the same, with that program answering on the fleet's address", { files: RUNNING.files, processes: { 4242: "/usr/bin/python3 server.py" }, respond: RUNNING.respond }],
    ["stale lock, pid file names a second unrelated program", { files: { "fleet.lock": lock(), "fleet.pid": "5555" }, processes: { 5555: "sleep 600" } }],
  ];
  for (const [what, options] of absent) assert.deepEqual(await presence(options), { kind: "absent" }, what);
});

test("what cannot be shown to be a fleet at all is unknown, with a reason, and never verified", async () => {
  const unknown: Array<[string, Options, RegExp]> = [
    ["the lock's process cannot be inspected", { ...RUNNING, processes: { [FLEET_PID]: "" } }, /cannot be inspected/],
    ["the lock is not JSON", { ...RUNNING, files: { "fleet.lock": "{", "fleet.pid": "4242" } }, /not a lock/],
    ["the lock is not an object", { ...RUNNING, files: { "fleet.lock": "[1]", "fleet.pid": "4242" } }, /not a lock/],
    ["the lock has no nonce", { ...RUNNING, files: { "fleet.lock": lock({ nonce: undefined }) } }, /not a lock/],
    ["the lock's pid is not a process id", { ...RUNNING, files: { "fleet.lock": lock({ pid: 1 }) } }, /not a lock/],
    ["an update holds the folder", { ...RUNNING, files: { "fleet.lock": lock({ role: "update" }) } }, /update holds/],
    ["the setup page holds the folder", { ...RUNNING, files: { "fleet.lock": lock({ role: "setup-host" }) } }, /setup holds/],
    ["lock and pid file name two fleet-like programs", { ...RUNNING, files: { "fleet.lock": lock(), "fleet.pid": "5555" }, processes: { ...RUNNING.processes, 5555: FLEET_CMD } }, /different programs/],
    ["a pid file naming a fleet-like program, with no lock", { files: { "fleet.pid": "4242" }, processes: RUNNING.processes }, /lock is missing/],
    ["a pid file naming a program that cannot be inspected, with no lock", { files: { "fleet.pid": "4242" }, processes: { 4242: "" } }, /lock is missing/],
    ["the lock cannot be read", { ...RUNNING, files: { "fleet.lock": Object.assign(new Error("EACCES"), { code: "EACCES" }), "fleet.pid": "4242" } }, /cannot be read/],
    ["the pid file cannot be read", { ...RUNNING, files: { "fleet.lock": lock(), "fleet.pid": Object.assign(new Error("EIO"), { code: "EIO" }) } }, /cannot be read/],
  ];
  for (const [what, options, reason] of unknown) {
    const found = await presence(options);
    assert.equal(found.kind, "unknown", what);
    assert.match((found as { reason: string }).reason, reason, what);
  }
});

test("stop asks this fleet to stop through its own CLI, and reports a refusal in one line", async () => {
  const ok = harness(RUNNING);
  assert.deepEqual(await runtimeWith(ok).stop(GEN), { ok: true, message: "" });
  const stop = ok.seen.runs.at(-1)!;
  assert.deepEqual([stop.file, ...stop.args], [NODE, ENTRY, "fleet", "stop"]);
  assert.equal(stop.env.AGEND_HOME, HOME);

  const refused = harness({ ...RUNNING, stop: { code: 1, stdout: "", stderr: "\nRefusing: this is a fleet agent session\nmore\n" } });
  assert.deepEqual(await runtimeWith(refused).stop(GEN), { ok: false, message: "Refusing: this is a fleet agent session" });
  const silent = harness({ ...RUNNING, stop: { code: null, stdout: "", stderr: "" } });
  assert.deepEqual(await runtimeWith(silent).stop(GEN), { ok: false, message: "The stop command failed" });
});

test("a failed sign-in request is reported without the token or anything the fleet sent back", async () => {
  const afterLook = (answer: () => LoopbackResponse) => (url: string): LoopbackResponse => (url.endsWith("/health") ? json(200, { startupComplete: true }) : answer());
  const cases: Array<[string, Options, RegExp]> = [
    ["refused", { ...RUNNING, respond: afterLook(() => json(401, { error: `bad token ${TOKEN}` })) }, /^The fleet refused the sign-in request \(HTTP 401\)$/],
    ["no code", { ...RUNNING, respond: afterLook(() => json(200, { note: TOKEN })) }, /HTTP 200/],
    ["odd code", { ...RUNNING, respond: afterLook(() => json(200, { code: `${TOKEN}` })) }, /HTTP 200/],
    ["not json", { ...RUNNING, respond: afterLook(() => ({ status: 500, text: TOKEN })) }, /HTTP 500/],
    ["network", { ...RUNNING, respond: afterLook(() => { throw Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:29411 with header ${TOKEN}`), { name: "ConnectionError" }); }) }, /^The fleet did not answer the sign-in request \(ConnectionError\)$/],
    // Without the token the fleet's proof cannot even be checked, so nothing is asked of that address at all.
    ["no token file", { ...RUNNING, files: { ...RUNNING.files, "web.token": undefined } }, /could not be confirmed to be this fleet/],
    ["empty token file", { ...RUNNING, files: { ...RUNNING.files, "web.token": "\n" } }, /could not be confirmed to be this fleet/],
  ];
  for (const [what, options, expected] of cases) {
    await assert.rejects(runtimeWith(harness(options)).issueSigninCode(), (err: unknown) => {
      assert.ok(err instanceof RuntimeError, what);
      assert.match(err.message, expected, what);
      assert.ok(!err.message.includes(TOKEN), `${what} leaked the token`);
      return true;
    });
  }
});

test("the fleet's agents are the names under instances in its fleet.yaml, and only names a folder can be made from", () => {
  assert.deepEqual(agentNamesFrom(null), []);
  assert.deepEqual(agentNamesFrom("health_port: 29411\ninstances: {}\n"), []);
  assert.deepEqual(agentNamesFrom("instances:\n  alpha:\n    backend: mock\n  beta-2: {}\n"), ["alpha", "beta-2"]);
  // Names that could leave the folder, or that are not plain names, get no browser.
  assert.deepEqual(agentNamesFrom('instances:\n  "../up": {}\n  "a/b": {}\n  ".hidden": {}\n  "ok.name": {}\n  "": {}\n'), ["ok.name"]);
  for (const odd of ["instances: [a, b]\n", "instances: 5\n", "a: [unclosed\n", "just text\n"]) assert.deepEqual(agentNamesFrom(odd), [], odd);

  const world = harness({ files: { "fleet.yaml": "health_port: 29411\ninstances:\n  alpha: {}\n  beta: {}\n" } });
  const runtime = runtimeWith(world);
  assert.deepEqual(runtime.agents(), ["alpha", "beta"]);
  // Read afresh each time: an agent that was removed is gone from the next answer.
  world.files["fleet.yaml"] = "health_port: 29411\ninstances:\n  beta: {}\n";
  assert.deepEqual(runtime.agents(), ["beta"]);
  world.files["fleet.yaml"] = Object.assign(new Error("EACCES"), { code: "EACCES" });
  assert.deepEqual(runtime.agents(), []);
});

// ── The fleet's own proof of identity (AgEnD's POST /auth/fleet-identity), which replaced every look at /proc ──

const proofRequests = (world: { seen: Recorded }): Recorded["requests"] => world.seen.requests.filter(request => request.url.endsWith(FLEET_IDENTITY_PATH));

test("a fleet is this fleet when it proves it: a fresh challenge at every look, and no credential in the question", async () => {
  const world = harness(RUNNING);
  const runtime = runtimeWith(world);
  const look = await runtime.probe();
  assert.deepEqual(look, { answering: true, startupComplete: true, fleet: { kind: "verified", pid: FLEET_PID, generation: GEN, pidFile: true }, listenerIsFleet: true });
  await runtime.probe();
  const asked = proofRequests(world);
  assert.equal(asked.length, 2);
  for (const request of asked) {
    assert.equal(request.url, `http://127.0.0.1:29411${FLEET_IDENTITY_PATH}`);
    assert.equal(request.method, "POST");
    // The question carries the challenge and nothing of the fleet's: no token, no cookie, no nonce, no id.
    assert.deepEqual(Object.keys(request.headers), ["Content-Type"]);
    assert.deepEqual(Object.keys(JSON.parse(request.body ?? "{}") as object), ["challenge"]);
    assert.ok(!JSON.stringify(request).includes(TOKEN) && !JSON.stringify(request).includes(GEN));
  }
  // Never the same challenge twice.
  assert.equal(new Set(world.challenges).size, world.challenges.length);
  assert.deepEqual(asked.map(request => (JSON.parse(request.body ?? "{}") as { challenge: string }).challenge), world.challenges);
  assert.equal(runtime.tellsLeftovers, true);
});

test("what answers without the right proof is not this fleet, and what gives no proof cannot be confirmed", async () => {
  // A proof that does not fit: made with another token, for another lock record, another process or another port
  // (a relay from a fleet that listens elsewhere). It answered, and it is not this fleet.
  for (const answers of ["another token", "another nonce", "another pid", "another port", "nonsense"] as const) {
    const world = harness(RUNNING);
    world.answers = answers;
    const look = await runtimeWith(world).probe();
    assert.deepEqual([look.fleet.kind, look.listenerIsFleet, look.answering], ["candidate", false, true], answers);
  }
  // No proof at all: an AgEnD from before the proof, or another program. Not confirmed, with the reason.
  const old = harness(RUNNING);
  old.answers = "no route";
  assert.deepEqual((await runtimeWith(old).probe()).fleet, { kind: "unknown", reason: NO_PROOF_ROUTE });
  const silent = harness(RUNNING);
  silent.answers = "silent";
  const quiet = (await runtimeWith(silent).probe()).fleet;
  assert.equal(quiet.kind, "unknown");
  assert.match(quiet.kind === "unknown" ? quiet.reason : "", /did not answer when asked who it is/);
  // Without this folder's token the answer could not be checked: nothing is asked.
  const noToken = harness({ ...RUNNING, files: { ...RUNNING.files, "web.token": undefined } });
  const blind = await runtimeWith(noToken).probe();
  assert.equal(blind.fleet.kind, "unknown");
  assert.equal(proofRequests(noToken).length, 0);
});

test("nothing is asked of an address that does not answer, or of a folder without a fleet's lock", async () => {
  const starting = harness({ ...RUNNING, respond: undefined });
  assert.deepEqual((await runtimeWith(starting).probe()), { answering: false, startupComplete: false, fleet: { kind: "candidate", pid: FLEET_PID, generation: GEN }, listenerIsFleet: null });
  assert.equal(proofRequests(starting).length, 0);
  // Something answers, and the folder holds no lock: not this fleet, and it is not even asked.
  const squatter = harness({ respond: RUNNING.respond });
  const look = await runtimeWith(squatter).probe();
  assert.deepEqual([look.answering, look.fleet.kind, look.listenerIsFleet], [true, "absent", null]);
  assert.equal(proofRequests(squatter).length, 0);
});

test("the token goes out only after a proof of its own, taken right before it", async () => {
  const world = harness({ ...RUNNING, respond: url => (url.endsWith("/auth/issue-code") ? json(200, { code: "ABCD-EFGH" }) : json(200, { status: "ok", startupComplete: true })) });
  const runtime = runtimeWith(world);
  assert.equal((await runtime.issueSigninCode()).reveal(), "ABCD-EFGH");
  assert.equal((await runtime.issueSigninCode()).reveal(), "ABCD-EFGH");
  // Each request with the token is preceded by a proof with a challenge of its own.
  const order = world.seen.requests.map(request => new URL(request.url).pathname);
  assert.deepEqual(order, ["/health", FLEET_IDENTITY_PATH, "/auth/issue-code", "/health", FLEET_IDENTITY_PATH, "/auth/issue-code"]);
  assert.equal(new Set(world.challenges).size, 2);
  assert.equal(credentialed(world.seen), 2);

  // Whatever is wrong with the proof, no token and no cookie leaves.
  for (const answers of ["another token", "another nonce", "another pid", "another port", "nonsense", "no route", "silent"] as const) {
    const other = harness({ ...RUNNING, respond: url => (url.endsWith("/auth/issue-code") ? json(200, { code: "ABCD-EFGH" }) : json(200, { status: "ok", startupComplete: true })) });
    other.answers = answers;
    await assert.rejects(runtimeWith(other).issueSigninCode(), RuntimeError, answers);
    assert.equal(credentialed(other.seen), 0, answers);
    assert.ok(!other.seen.requests.some(request => request.url.endsWith("/auth/issue-code")), answers);
  }
});

test("stop is sent only to a fleet that proves itself at the last moment, for the lock record that was meant", async () => {
  const stops = (world: { seen: Recorded }): number => world.seen.runs.filter(run => run.args.includes("stop")).length;
  // It stops proving itself while the launcher is asked: another fleet has the address now.
  for (const answers of ["another nonce", "another pid", "another token", "no route", "silent"] as const) {
    const world = harness({ ...RUNNING, onSelect: w => { w.answers = answers; } });
    const outcome = await runtimeWith(world).stop(GEN);
    assert.deepEqual([outcome.ok, stops(world)], [false, 0], answers);
    assert.match(outcome.message, /nothing was sent/);
  }
  // It proves itself, for another lock record than the one that was meant: a new fleet took the folder meanwhile.
  const renewed = harness({ ...RUNNING, onSelect: w => { w.files["fleet.lock"] = lock({ nonce: "d4".repeat(16) }); } });
  assert.deepEqual([(await runtimeWith(renewed).stop(GEN)).ok, stops(renewed)], [false, 0]);
  // Proven, and its pid file not written yet: `fleet stop` would have nothing to act on.
  const noPidFile = harness({ ...RUNNING, files: { "fleet.lock": lock() } });
  assert.deepEqual([(await runtimeWith(noPidFile).stop(GEN)).ok, stops(noPidFile)], [false, 0]);
  const good = harness(RUNNING);
  assert.deepEqual([(await runtimeWith(good).stop(GEN)).ok, stops(good)], [true, 1]);
});

test("where command lines cannot be read, a living lock holder is taken for what the lock says, and the proof decides", async () => {
  // Windows: the lock's id is alive, as whatever program. Nothing is read about it.
  const options: Options = { ...RUNNING, readsCommandLines: false, processes: { [FLEET_PID]: "C:\\Windows\\System32\\notepad.exe" } };
  const proven = harness(options);
  const runtime = runtimeWith(proven);
  assert.equal(runtime.tellsLeftovers, false);
  assert.equal((await runtime.probe()).fleet.kind, "verified");
  // Silent: it may be starting, or a leftover whose id another program got. The controller decides what to offer.
  const silent = harness({ ...options, respond: undefined });
  assert.deepEqual((await runtimeWith(silent).probe()).fleet, { kind: "candidate", pid: FLEET_PID, generation: GEN });
  // The id is dead: a leftover for certain, on every system.
  const gone = harness({ ...options, processes: {}, respond: undefined });
  assert.deepEqual((await runtimeWith(gone).probe()).fleet, { kind: "absent" });
});

test("with Node and the entry named in the configuration the launcher is not asked, for start or for stop", async () => {
  // Windows: the launcher is a .cmd file there. The configuration says outright what to run.
  const named: LocalRuntimeConfig = { ...CONFIG, agendCommand: "agend", node: "C:\\agend3\\node\\node.exe", entry: "C:\\agend3\\agend\\dist\\cli.js" };
  const world = harness({ ...RUNNING, readsCommandLines: false, files: { ...RUNNING.files, "C-entry": "" } });
  const exists = world.deps.exists;
  world.deps.exists = path => path === named.entry || exists(path);
  const runtime = runtimeWith(world, named);
  await runtime.start();
  assert.deepEqual([world.seen.spawns[0]!.file, ...world.seen.spawns[0]!.args], [named.node, named.entry, "fleet", "start"]);
  assert.deepEqual(await runtime.stop(GEN), { ok: true, message: "" });
  assert.deepEqual(world.seen.runs.map(run => [run.file, ...run.args]), [[named.node, named.entry, "fleet", "stop"]]);
  assert.ok(!world.seen.runs.some(run => run.args.includes("--agend-select-json")), "the launcher was asked");

  // Never this app's own binary, and an entry that is not there is said so before anything is started.
  const own = harness({ ...RUNNING, ownExecutable: named.node });
  own.deps.exists = () => true;
  await assert.rejects(runtimeWith(own, named).start(), /names this app as AgEnD's Node/);
  const missing = harness(RUNNING);
  await assert.rejects(runtimeWith(missing, named).start(), /entry, as the configuration names it, is not there/);
  assert.equal(own.seen.spawns.length + missing.seen.spawns.length, 0);
});

test("a web token that cannot be read is not a token: nothing is asked with it, and the look says it cannot tell", async () => {
  // The read fails with something other than "not there" (rights, a lock by another program).
  const world = harness({ ...RUNNING, files: { ...RUNNING.files, "web.token": Object.assign(new Error("EACCES"), { code: "EACCES" }) } });
  const look = await runtimeWith(world).probe();
  assert.equal(look.fleet.kind, "unknown");
  assert.match((look.fleet as { reason: string }).reason, /web token cannot be read/);
  assert.equal(look.listenerIsFleet, null);
  assert.equal(proofRequests(world).length, 0, "no proof was asked for");
  // A token file that holds the very word is a token like any other: it is used, and does not fit.
  const word = harness({ ...RUNNING, files: { ...RUNNING.files, "web.token": "unreadable\n" } });
  const taken = await runtimeWith(word).probe();
  assert.equal(proofRequests(word).length, 1);
  assert.deepEqual([taken.fleet.kind, taken.listenerIsFleet], ["candidate", false]);
});

test("a fleet.yaml that cannot be used: it stops the construction, or, where a page comes first, every look says so and nothing is started", async () => {
  for (const [what, yaml, words] of [["not YAML", "health_port: [1\n", /cannot be read as YAML/], ["a bad port", "health_port: 70000\n", /not a port number/],
    ["unreadable", Object.assign(new Error("EACCES"), { code: "EACCES" }), /fleet.yaml cannot be read/]] as const) {
    const world = harness({ ...RUNNING, files: { ...RUNNING.files, "fleet.yaml": yaml } });
    assert.throws(() => runtimeWith(world), RuntimeError, what);
    const told = new LocalRuntime(CONFIG, { PATH: "/shell/bin" }, "/shell/logs", world.deps, "report");
    const look = await told.probe();
    assert.deepEqual([look.answering, look.fleet.kind, look.listenerIsFleet], [false, "unknown", null], what);
    assert.match((look.fleet as { reason: string }).reason, words, what);
    // The file is read once, when the app opens, so the reason says what to do about it.
    assert.ok((look.fleet as { reason: string }).reason.endsWith(`. ${REPAIR_AND_REOPEN}`), what);
    await assert.rejects(told.start(), words, what);
    const stopped = await told.stop(GEN);
    assert.equal(stopped.ok, false, what);
    assert.match(stopped.message, words, what);
    await assert.rejects(told.issueSigninCode(), RuntimeError, what);
    assert.deepEqual(told.agents(), [], what);
    assert.deepEqual([world.seen.requests.length, world.seen.spawns.length, world.seen.runs.length], [0, 0, 0], `${what}: nothing was asked, started or run`);
  }
});

test("a start or a stop that is no longer wanted when its moment comes runs nothing: the question is asked right before the command", async () => {
  // Finding out what to run takes a moment (the launcher is asked). Meanwhile the person chose another fleet.
  let wanted = true;
  const stopping = harness({ ...RUNNING, onSelect: () => { wanted = false; } });
  const outcome = await runtimeWith(stopping).stop(GEN, () => wanted);
  assert.equal(outcome.ok, false);
  assert.deepEqual(stopping.seen.runs.filter(run => run.args.includes("stop")), [], "no stop command was sent");
  wanted = true;
  const starting = harness({ onSelect: () => { wanted = false; } });
  await assert.rejects(runtimeWith(starting).start(() => wanted), RuntimeError);
  assert.deepEqual(starting.seen.spawns, [], "nothing was started");
  // Still wanted, or nobody asking: both go through as before.
  const kept = harness(RUNNING);
  assert.deepEqual(await runtimeWith(kept).stop(GEN, () => true), { ok: true, message: "" });
  assert.equal(kept.seen.runs.filter(run => run.args.includes("stop")).length, 1);
  const plain = harness();
  await runtimeWith(plain).start();
  assert.equal(plain.seen.spawns.length, 1);
});

test("S-467: what the app itself tells the AgEnD it starts is set whatever the settings' environment holds, and never replaces AGEND_HOME", async () => {
  const cli = "/opt/app/node_modules/@playwright/mcp/cli.js";
  // The settings name an environment, and name the same variable otherwise: the app's own value counts.
  const named = harness();
  const withSettings = new LocalRuntime({ ...CONFIG, env: { ...CONFIG.env, AGEND_AGENT_BROWSER_MCP_CLI: "/somewhere/else/cli.js" } }, { PATH: "/shell/bin" }, "/shell/logs", named.deps, "throw", { AGEND_AGENT_BROWSER_MCP_CLI: cli, AGEND_HOME: "/not/this" });
  await withSettings.start();
  assert.deepEqual(named.seen.spawns[0]!.env, { PATH: "/usr/bin", HOME: "/scratch/hm", AGEND_AGENT_BROWSER_MCP_CLI: cli, AGEND_HOME: HOME });
  // Nothing to tell: the environment is what it was.
  const plain = harness();
  await runtimeWith(plain).start();
  assert.deepEqual(plain.seen.spawns[0]!.env, { PATH: "/usr/bin", HOME: "/scratch/hm", AGEND_HOME: HOME });
});

/** A Windows agent AgEnD serves by itself, in its usual work folder beside the browsers' folder. */
const WIN_HOME = "C:\\Users\\ann\\.agend";
const served = (more = ""): string => `{ runtime: windows, backend: claude-code, native_sandbox: workspace-write, working_directory: 'C:\\Users\\ann\\work'${more} }`;
/** Every place is where it says it is, unless a test says otherwise. */
const asWritten = (path: string): string => path;
/**
 * AgEnD's kept detection as it writes it: the envelope and one row per CLI. `row` changes Claude Code's row, `supports`
 * what it supports, `envelope` the fields around the rows (undefined leaves a field out).
 */
const detected = (supports: Record<string, unknown> = {}, row: Record<string, unknown> = {}, envelope: Record<string, unknown> = {}): string => JSON.stringify({ home: "C:\\Users\\ann", probedAt: 1_800_000_000_000,
  clis: [{ id: "codex", runnable: true, authenticated: true, supports: { execution: true, mcp: true } },
    { id: "claude-code", path: "C:\\claude.cmd", version: "2.1.355", runnable: true, authenticated: true, supports: { execution: true, resume: true, model: true, mcp: true, denyTools: true, ...supports }, ...row }], ...envelope });
const DETECTED_YES = detected();
/**
 * This file's stand-in keeps its files under "/" paths, so a runtime made with it reads nothing on Windows (S-500).
 * The new checks that go through such a runtime are for the other systems until that is corrected; what they check
 * of the text itself runs everywhere.
 */
const STAND_IN_FILES_READABLE = process.platform !== "win32";

test("S-467: how each agent's browser reaches it is read from fleet.yaml: by AgEnD itself only for a Windows agent of this computer, once per message, Claude Code, workspace-write", () => {
  const yaml = [
    "instances:",
    `  scout: ${served()}`,
    "  reader: { runtime: windows, backend: claude-code, native_sandbox: read-only, working_directory: 'C:\\Users\\ann\\work' }",
    "  unsaid: { runtime: windows, backend: claude-code, working_directory: 'C:\\Users\\ann\\work' }",
    `  pane: ${served(", native_adapter: pane")}`,
    "  codex: { runtime: windows, backend: codex, native_sandbox: workspace-write, working_directory: 'C:\\Users\\ann\\work' }",
    `  far: ${served(", machine_id: 11111111-2222-3333-4444-555555555555")}`,
    "  linux: { backend: claude-code }",
    `  Twin: ${served()}`,
    `  twin: ${served()}`,
    "  empty:",
    `  ../x: ${served()}`,
    "",
  ].join("\n");
  const snapshot = agentBrowserSnapshotFrom(yaml, WIN_HOME, asWritten, DETECTED_YES);
  assert.deepEqual({ ...snapshot.facts }, { scout: "automatic", reader: "read-only", unsaid: "read-only", pane: "persistent", codex: "other-cli", far: "other-computer", linux: "manual", Twin: "same-name", twin: "same-name", empty: "manual" });
  // One read: the names, the facts and the count are of the same text, and every listed agent has a fact.
  assert.deepEqual(snapshot.agents, agentNamesFrom(yaml));
  assert.deepEqual(Object.keys(snapshot.facts), snapshot.agents);
  assert.equal(snapshot.unlisted, 1);
  for (const nothing of [null, "", "instances: []\n", "instances: 5\n", "health_port: [1\n"]) { const none = agentBrowserSnapshotFrom(nothing, WIN_HOME, asWritten); assert.deepEqual({ ...none, facts: { ...none.facts }, labels: { ...none.labels } }, { agents: [], facts: {}, labels: {}, unlisted: 0 }); }
  if (STAND_IN_FILES_READABLE) {
    const runtime = runtimeWith(harness({ files: { "fleet.yaml": `health_port: 29411\n${yaml}` } }));
    assert.equal(runtime.agentBrowserSnapshot().facts.reader, "read-only");
    assert.equal(runtime.agentBrowserSnapshot().facts.linux, "manual");
    assert.deepEqual(runtime.agentBrowserSnapshot().agents, runtime.agents());
  }
});

test("S-467: the app says 'automatic' only where AgEnD would give the browser: a work folder that touches the browsers' folder gets none", () => {
  const at = (cwd: string): string => `{ runtime: windows, backend: claude-code, native_sandbox: workspace-write, working_directory: '${cwd}' }`;
  const yaml = [
    "instances:",
    `  parent: ${at(WIN_HOME)}`,                                   // AgEnD's own home: contains the folder
    `  drive: ${at("C:\\")}`,
    `  itself: ${at(`${WIN_HOME}\\agent-browsers`)}`,
    `  child: ${at(`${WIN_HOME}\\agent-browsers\\child`)}`,        // inside it: its own "on" file would be in reach
    `  other-case: ${at("c:\\USERS\\Ann\\.AGEND")}`,
    `  alias: ${at("D:\\link-to-home")}`,                          // a link (junction) to AgEnD's home
    `  hidden: ${at("E:\\no-right-to-look")}`,                     // a place that cannot be looked at
    `  beside: ${at(`${WIN_HOME}\\workspaces\\beside`)}`,          // the usual work folder: inside the home, beside the folder
    `  near: ${at(`${WIN_HOME}\\agent-browsers-notes`)}`,
    "  nowhere: { runtime: windows, backend: claude-code, native_sandbox: workspace-write }",
    "",
  ].join("\n");
  const real = (path: string): string => {
    if (path.toLowerCase().startsWith("d:\\link-to-home")) return WIN_HOME + path.slice("d:\\link-to-home".length);
    if (path.toLowerCase().startsWith("e:\\")) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
    return path;
  };
  const facts = { ...agentBrowserSnapshotFrom(yaml, WIN_HOME, real, DETECTED_YES).facts };
  // A folder that cannot be looked at gets no browser either, but for what is true of it: "cannot be confirmed", not "overlaps".
  assert.deepEqual(facts, { parent: "work-folder", drive: "work-folder", itself: "work-folder", child: "work-folder", "other-case": "work-folder", alias: "work-folder", hidden: "unknown",
    beside: "automatic", near: "automatic", nowhere: "work-folder" });
  // The same question, asked of AgEnD's own rule with what AgEnD asks it with, gives the same yes and no.
  for (const [name, cwd] of [["parent", WIN_HOME], ["child", `${WIN_HOME}\\agent-browsers\\child`], ["alias", "D:\\link-to-home"], ["hidden", "E:\\no-right-to-look"], ["beside", `${WIN_HOME}\\workspaces\\beside`]] as const) {
    const given = agentBrowserForMessage({ home: WIN_HOME, name, agent: { cli: "claude-code", sandbox: "workspace-write", cwd }, env: { [AGENT_BROWSER_MCP_CLI_ENV]: "C:\\app\\cli.js" }, others: Object.keys(facts) }, { read: () => { throw Object.assign(new Error("ENOENT"), { code: "ENOENT" }); }, isFile: () => true, real });
    assert.equal(given.sentence === "fixed", facts[name] === "automatic", name);
  }
});

test("S-467: the panel offers On only where AgEnD's own reading of its kept detection says yes; otherwise it says what to do, and never offers On by mistake", () => {
  const yaml = ["instances:", `  scout: ${served()}`, "  reader: { runtime: windows, backend: claude-code, native_sandbox: read-only, working_directory: 'C:\\Users\\ann\\work' }", "  linux: { backend: claude-code }", ""].join("\n");
  const scout = (detection: string | null): string => agentBrowserSnapshotFrom(yaml, WIN_HOME, asWritten, detection).facts.scout!;
  assert.equal(scout(DETECTED_YES), "automatic");
  // A check that worked did not find the flag the denied tools need, or the flags AgEnD's own tools need: update first.
  assert.equal(scout(detected({ denyTools: false })), "cli-too-old");
  assert.equal(scout(detected({ mcp: false })), "cli-too-old");
  // Signed out: AgEnD would refuse the message itself, so the panel promises nothing and says what to do. Also when the flag is there.
  assert.equal(scout(detected({}, { authenticated: false, runnable: false })), "sign-in");
  // The last check failed (the help gave nothing usable, or only a part of it): the row could not run, and says nothing of the flag.
  assert.equal(scout(detected({ execution: false, mcp: false, denyTools: undefined }, { runnable: false, authenticated: null, reason: "The Windows CLI help check returned no usable output" })), "detect-again");
  assert.equal(scout(detected({ denyTools: true }, { runnable: false })), "detect-again", "a flag that came back in part of a failed check is no yes");
  // Nothing is said: kept from before the flag was looked at, missing, or not to be understood. Never a yes.
  const silent = [null, "", "{", "[]", "null", "5", JSON.stringify({ clis: 5 }), JSON.stringify({ clis: [] }), detected({ denyTools: undefined }), detected({ denyTools: "true" }), detected({ denyTools: 1 }), detected({ denyTools: null }),
    detected({}, { id: "claude" }), detected({}, { supports: "yes" }), detected({}, { supports: null })];
  for (const detection of silent) assert.equal(scout(detection), "detect-again", String(detection));
  // A kept file AgEnD itself throws away after a restart (a field of its envelope is missing or of another type) is no yes either.
  for (const envelope of [{ home: undefined }, { probedAt: undefined }, { home: 5 }, { probedAt: "1800000000000" }, { clis: undefined }])
    assert.equal(scout(detected({}, {}, envelope)), "detect-again", JSON.stringify(envelope));
  // The reading is AgEnD's own function, of which the app keeps an identical copy: the panel's answer is that function's answer.
  for (const detection of [DETECTED_YES, detected({ denyTools: false }), detected({}, { authenticated: false }), detected({}, { runnable: false }), detected({ denyTools: undefined }), detected({}, {}, { home: undefined })])
    assert.equal(browserDetectionFrom(detection), agentBrowserDetection(JSON.parse(detection)));
  assert.deepEqual([browserDetectionFrom(null), browserDetectionFrom("not json")], ["not-checked", "not-checked"]);
  // Only an agent that would otherwise get a browser is told so: the others keep their own reason, and a hand-connected one is as before.
  for (const detection of [DETECTED_YES, detected({ denyTools: false }), null]) {
    const facts = agentBrowserSnapshotFrom(yaml, WIN_HOME, asWritten, detection).facts;
    assert.deepEqual([facts.reader, facts.linux], ["read-only", "manual"]);
  }
  // Through the runtime: the file is read from AgEnD's home, beside fleet.yaml; with no such file the answer is "detect again".
  if (STAND_IN_FILES_READABLE) {
    const files = (detection?: string): Record<string, string> => ({ "fleet.yaml": `health_port: 29411\n${yaml}`, ...(detection === undefined ? {} : { [DETECTION_FILE]: detection }) });
    assert.equal(runtimeWith(harness({ files: files(DETECTED_YES) })).agentBrowserSnapshot().facts.scout, "automatic");
    assert.equal(runtimeWith(harness({ files: files(detected({ denyTools: false })) })).agentBrowserSnapshot().facts.scout, "cli-too-old");
    assert.equal(runtimeWith(harness({ files: files(detected({}, { authenticated: false })) })).agentBrowserSnapshot().facts.scout, "sign-in");
    assert.equal(runtimeWith(harness({ files: files() })).agentBrowserSnapshot().facts.scout, "detect-again");
    assert.equal(runtimeWith(harness({ files: files("not json") })).agentBrowserSnapshot().facts.scout, "detect-again");
  }
  assert.equal(DETECTION_FILE, "windows-cli-inventory.json");
});

test("S-467: names that differ only in capital letters get no browser whatever the agents' kind: a hand-connected one beside a Windows one too", () => {
  const yaml = ["instances:", "  Scout: { backend: claude-code }", `  scout: ${served()}`, "  mapper: { backend: claude-code }", "  Mapper: { backend: codex }", `  alone: ${served()}`, "  plain: {}", ""].join("\n");
  assert.deepEqual({ ...agentBrowserSnapshotFrom(yaml, WIN_HOME, asWritten, DETECTED_YES).facts }, { Scout: "same-name", scout: "same-name", mapper: "same-name", Mapper: "same-name", alone: "automatic", plain: "manual" });
  // An agent that is not listed (its name cannot be a folder's) still counts as a name another one can collide with.
  assert.equal(agentBrowserSnapshotFrom(`instances:\n  "sc out": {}\n  scout: ${served()}\n  SCOUT: {}\n`, WIN_HOME, asWritten).facts.scout, "same-name");
});

test("S-467: what the person called an agent is read from fleet.yaml, as a line of plain text and nothing else", () => {
  const yaml = [
    "instances:",
    "  windows-0a1b2c3d-1111-2222-3333-444455556666: { runtime: windows, display_name: 小幫手 }",
    "  scout: { display_name: '  Scout the reader  ' }",
    "  bare: { backend: claude-code }",
    "  empty: { display_name: '' }",
    "  number: { display_name: 5 }",
    `  long: { display_name: ${"x".repeat(81)} }`,
    '  broken: { display_name: "two\\nlines" }',
    "  ../x: { display_name: outside }",
    "",
  ].join("\n");
  assert.deepEqual({ ...agentBrowserSnapshotFrom(yaml, WIN_HOME, asWritten).labels }, { "windows-0a1b2c3d-1111-2222-3333-444455556666": "小幫手", scout: "Scout the reader" });
  if (STAND_IN_FILES_READABLE) assert.equal(runtimeWith(harness({ files: { "fleet.yaml": `health_port: 29411\n${yaml}` } })).agentBrowserSnapshot().labels.scout, "Scout the reader");
});

test("the agents that are left out of the list are counted: names a folder cannot safely be made from", () => {
  const yaml = "instances:\n  scout: {}\n  classic-小幫手-1234: {}\n  ../x: {}\n  windows-0a1b2c3d-1111-2222-3333-444455556666: {}\n";
  assert.equal(agentBrowserSnapshotFrom(yaml, WIN_HOME, asWritten).unlisted, 2);
  assert.deepEqual(agentNamesFrom(yaml), ["scout", "windows-0a1b2c3d-1111-2222-3333-444455556666"]);
  if (STAND_IN_FILES_READABLE) assert.equal(runtimeWith(harness({ files: { "fleet.yaml": `health_port: 29411\n${yaml}` } })).agentBrowserSnapshot().unlisted, 2);
});
