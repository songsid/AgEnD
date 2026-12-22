import assert from "node:assert/strict";
import { test } from "node:test";
import type { LocalRuntimeConfig } from "../../src/config.js";
import { RuntimeError, type FleetPresence } from "../../src/daemon-runtime.js";
import { DEFAULT_HEALTH_PORT, LocalRuntime, agentNamesFrom, healthPortFrom, isFleetStartCommandLine, type ExecResult, type LocalRuntimeDeps } from "../../src/local-runtime.js";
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
  requests: Array<{ url: string; method: string; headers: Record<string, string> }>;
}

interface Options {
  /** Files of the fleet's folder by name; `undefined` removes a default, an Error makes the read fail with it. */
  files?: Record<string, string | Error | undefined>;
  /** Living processes: pid → command line ("" for one that cannot be inspected). */
  processes?: Record<number, string>;
  select?: ExecResult;
  stop?: ExecResult;
  respond?: (url: string) => LoopbackResponse;
  listener?: boolean | null;
  ownExecutable?: string;
  realpath?: (path: string) => string;
  /** Runs when the launcher is asked: lets a test change the world between the look and the command. */
  onSelect?: (world: World) => void;
}
interface World {
  deps: LocalRuntimeDeps; seen: Recorded; files: Record<string, string | Error | undefined>; processes: Record<number, string>;
  listener: { owned: boolean | null };
  /** What tells one process from a later one with the same id. Default: one value per id; null means "cannot be read". */
  identities: Record<number, string | null>;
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
  listener: true,
};

function harness(options: Options = {}): World {
  const files: Record<string, string | Error | undefined> = { "fleet.yaml": "health_port: 29411\ninstances: {}\n", "web.token": `${TOKEN}\n`, ...options.files };
  const processes = { ...options.processes };
  const seen: Recorded = { runs: [], spawns: [], requests: [] };
  const listener = { owned: options.listener === undefined ? null : options.listener };
  const world = { seen, files, processes, listener, identities: {}, net: { up: true }, childExit: () => { /* set by start */ } } as World;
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
    processIdentity: pid => (pid in world.identities ? world.identities[pid]! : pid in processes ? `ticks:${pid}00` : null),
    listenerOwnedBy: () => listener.owned,
    request: async (url, init) => {
      seen.requests.push({ url, method: init.method ?? "GET", headers: { ...init.headers } });
      if (!options.respond || !world.net.up) throw Object.assign(new Error("ConnectionError"), { name: "ConnectionError" });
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

test("a lock holder is this fleet only when something ties it to the fleet: its listening socket, or this shell's own start", async () => {
  // It holds the listening socket on the fleet's address.
  assert.deepEqual(await presence(RUNNING), { kind: "verified", pid: FLEET_PID, generation: GEN, pidFile: true });
  assert.deepEqual(await presence({ ...RUNNING, files: { "fleet.lock": lock() } }), { kind: "verified", pid: FLEET_PID, generation: GEN, pidFile: false });
  // A record without a role is a fleet's.
  assert.equal((await presence({ ...RUNNING, files: { "fleet.lock": lock({ role: undefined }), "fleet.pid": `${FLEET_PID}` } })).kind, "verified");

  // A fleet-start process holds the lock and nothing ties it to this fleet: a candidate, not proven.
  const candidate = { kind: "candidate", pid: FLEET_PID, generation: GEN };
  assert.deepEqual(await presence({ ...RUNNING, respond: undefined }), candidate, "nothing listens yet");
  assert.deepEqual(await presence({ ...RUNNING, listener: false }), candidate, "another program holds the address");
  assert.deepEqual(await presence({ ...RUNNING, listener: null }), candidate, "this system cannot tell who listens");
});

test("the process this shell started is its fleet from the first moment, until that process ends", async () => {
  const world = harness({ ...RUNNING, respond: undefined, files: { "fleet.lock": lock() } });
  const runtime = runtimeWith(world);
  assert.equal((await runtime.probe()).fleet.kind, "candidate");
  await runtime.start();            // the fake start "spawns" the process the lock names
  assert.deepEqual((await runtime.probe()).fleet, { kind: "verified", pid: FLEET_PID, generation: GEN, pidFile: false });
  // Another process holding the lock, with a record of its own, is not the one this shell started.
  world.files["fleet.lock"] = lock({ pid: 5555, nonce: "c3".repeat(16) });
  world.processes[5555] = FLEET_CMD;
  assert.equal((await runtime.probe()).fleet.kind, "candidate");
  world.files["fleet.lock"] = lock();
  assert.equal((await runtime.probe()).fleet.kind, "verified");
  // The child ended (a hand-over to a service, or a fleet that stopped): its id may now be anyone's.
  world.childExit();
  await new Promise(resolve => setImmediate(resolve));
  world.files["fleet.lock"] = lock({ nonce: "d4".repeat(16) });
  assert.equal((await runtime.probe()).fleet.kind, "candidate");
});

test("once tied, the same lock record and process stay this fleet through a look that gets no answer", async () => {
  const world = harness(RUNNING);
  const runtime = runtimeWith(world);
  assert.equal((await runtime.probe()).fleet.kind, "verified");
  world.net.up = false;             // a busy fleet: one look times out
  assert.deepEqual(await runtime.probe().then(look => [look.answering, look.fleet.kind]), [false, "verified"]);
  // A different lock record is a different fleet process: nothing carries over to it.
  world.files["fleet.lock"] = lock({ nonce: "b2".repeat(16) });
  assert.equal((await runtime.probe()).fleet.kind, "candidate");
  // And once the tie is lost it is not remembered: the old record coming back does not restore it.
  world.files["fleet.lock"] = lock();
  assert.equal((await runtime.probe()).fleet.kind, "candidate");
  world.net.up = true;
  assert.equal((await runtime.probe()).fleet.kind, "verified");
  // Gone, then the same id as another program: absent, and the tie is dropped.
  world.processes[FLEET_PID] = "sleep 600";
  assert.equal((await runtime.probe()).fleet.kind, "absent");
  world.processes[FLEET_PID] = FLEET_CMD;
  world.net.up = false;
  assert.equal((await runtime.probe()).fleet.kind, "unknown", "a record seen without its fleet is a leftover for good");
});

test("after the shell's own child ended, another fleet that got its id is not this fleet, with lock and pid file unchanged", async () => {
  // Fleet A is started by this shell and crashes: its lock and pid file stay as they were. Before the next look,
  // fleet B (another folder, another port) starts and is given the same process id. A's address is silent.
  const world = harness({ ...RUNNING, respond: undefined });
  const runtime = runtimeWith(world);
  await runtime.start();
  assert.equal((await runtime.probe()).fleet.kind, "verified");
  world.childExit();
  await new Promise(resolve => setImmediate(resolve));
  world.identities[FLEET_PID] = "ticks:999999";           // the same number, a later process
  const look = await runtime.probe();
  assert.equal(look.fleet.kind, "unknown");
  assert.match(look.fleet.kind === "unknown" ? look.fleet.reason : "", /left by a fleet that has ended/);
  const outcome = await runtime.stop(GEN);
  assert.equal(outcome.ok, false);
  assert.equal(world.seen.runs.filter(run => run.args.includes("stop")).length, 0);

  // The same without any change of identity being visible: the exit alone ends what was known about that process.
  const quiet = harness({ ...RUNNING, respond: undefined });
  const second = runtimeWith(quiet);
  await second.start();
  assert.equal((await second.probe()).fleet.kind, "verified");
  quiet.childExit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await second.probe()).fleet.kind, "unknown");
});

test("a lock record known to be a leftover is never verified again, even by a process that holds the fleet's address", async () => {
  const stops = (world: { seen: { runs: Array<{ args: string[] }> } }): number => world.seen.runs.filter(run => run.args.includes("stop")).length;

  // The reviewer's case. Fleet A is verified through its listening socket. While the launcher is asked, A dies and
  // fleet B, of another folder, is given A's process id AND listens on A's port. Lock, nonce and pid file are A's,
  // unchanged, and the address answers throughout.
  const world = harness({ ...RUNNING, onSelect: w => { w.identities[FLEET_PID] = "ticks:777777"; } });
  const runtime = runtimeWith(world);
  const before = await runtime.probe();
  assert.deepEqual([before.fleet.kind, before.listenerIsFleet, before.answering], ["verified", true, true]);
  const outcome = await runtime.stop(GEN);
  assert.equal(outcome.ok, false);
  assert.match(outcome.message, /nothing was sent/);
  assert.equal(stops(world), 0, "fleet stop was sent to another fleet");
  // The look after it, and every later one: the socket still matches, and the record is still a leftover.
  for (let i = 0; i < 3; i += 1) {
    const look = await runtime.probe();
    assert.deepEqual([look.fleet.kind, look.listenerIsFleet, look.answering], ["unknown", true, true]);
  }
  assert.equal((await runtime.stop(GEN)).ok, false);
  assert.equal(stops(world), 0);
  // No sign-in data goes to it either.
  await assert.rejects(runtime.issueSigninCode());
  assert.equal(credentialed(world.seen), 0);
  // The old identity coming back does not bring the record back.
  delete world.identities[FLEET_PID];
  assert.equal((await runtime.probe()).fleet.kind, "unknown");
  // A new lock record is a new fleet's own, and its socket can prove it.
  world.files["fleet.lock"] = lock({ nonce: "e5".repeat(16) });
  assert.equal((await runtime.probe()).fleet.kind, "verified");
  assert.equal((await runtime.stop("e5".repeat(16))).ok, true);
  assert.equal(stops(world), 1);

  // The same after the shell's own child is known to have ended: B has its id and its port, the address answers.
  const own = harness({ ...RUNNING });
  const second = runtimeWith(own);
  await second.start();
  assert.equal((await second.probe()).fleet.kind, "verified");
  own.childExit();
  await new Promise(resolve => setImmediate(resolve));
  own.identities[FLEET_PID] = "ticks:888888";
  for (let i = 0; i < 2; i += 1) {
    const look = await second.probe();
    assert.deepEqual([look.fleet.kind, look.listenerIsFleet, look.answering], ["unknown", true, true]);
  }
  assert.equal((await second.stop(GEN)).ok, false);
  assert.equal(stops(own), 0);

  // And when the child ended before any look had tied it: the lock that names it at that moment is its own.
  const early = harness({ ...RUNNING });
  const third = runtimeWith(early);
  await third.start();
  early.childExit();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await third.probe()).fleet.kind, "unknown");
  assert.equal((await third.stop(GEN)).ok, false);
  assert.equal(stops(early), 0);

  // The child ended at a moment when its lock could not be read: the record it was tied to is still its own.
  const unreadable = harness({ ...RUNNING });
  const fifth = runtimeWith(unreadable);
  await fifth.start();
  assert.equal((await fifth.probe()).fleet.kind, "verified");
  const lockText = unreadable.files["fleet.lock"];
  unreadable.files["fleet.lock"] = Object.assign(new Error("EACCES"), { code: "EACCES" });
  unreadable.childExit();
  await new Promise(resolve => setImmediate(resolve));
  unreadable.files["fleet.lock"] = lockText;
  assert.equal((await fifth.probe()).fleet.kind, "unknown");
  assert.equal((await fifth.stop(GEN)).ok, false);
  assert.equal(stops(unreadable), 0);

  // A record whose process was seen gone, by a shell that never tied it, is a leftover too.
  const stale = harness({ ...RUNNING, processes: {} });
  const fourth = runtimeWith(stale);
  assert.equal((await fourth.probe()).fleet.kind, "absent");
  stale.processes[FLEET_PID] = FLEET_CMD;      // another fleet got the id, and the port
  assert.equal((await fourth.probe()).fleet.kind, "unknown");
});

test("a tie made through the listening socket is kept only for the same process, told by its identity and not its id", async () => {
  const world = harness(RUNNING);
  const runtime = runtimeWith(world);
  assert.equal((await runtime.probe()).fleet.kind, "verified");
  world.net.up = false;
  assert.equal((await runtime.probe()).fleet.kind, "verified", "the same process, one silent look");
  // The fleet died and another fleet-start process has its id: same lock, same number, another identity.
  world.identities[FLEET_PID] = "ticks:424299";
  assert.equal((await runtime.probe()).fleet.kind, "unknown");
  // Where the identity cannot be read, nothing is remembered: every look must prove the tie afresh.
  const blind = harness(RUNNING);
  blind.identities[FLEET_PID] = null;
  const unreadable = runtimeWith(blind);
  assert.equal((await unreadable.probe()).fleet.kind, "verified", "the socket proves it");
  blind.net.up = false;
  assert.equal((await unreadable.probe()).fleet.kind, "candidate", "and without it nothing does");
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
    ["the same, with that program answering on the fleet's address", { files: RUNNING.files, processes: { 4242: "/usr/bin/python3 server.py" }, respond: RUNNING.respond, listener: true }],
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

test("a probe tells answering from ready, and says whether the listener is the verified fleet", async () => {
  const starting = harness({ ...RUNNING, respond: () => json(503, { status: "degraded", startupComplete: false }) });
  const look = await runtimeWith(starting).probe();
  assert.deepEqual([look.answering, look.startupComplete, look.fleet.kind, look.listenerIsFleet], [true, false, "verified", true]);
  assert.deepEqual(starting.seen.requests, [{ url: "http://127.0.0.1:29411/health", method: "GET", headers: {} }]);

  assert.deepEqual(await runtimeWith(harness(RUNNING)).probe().then(p => [p.answering, p.startupComplete, p.listenerIsFleet]), [true, true, true]);
  // Ready means the fleet says so itself: a truthy look-alike or a page that is not JSON is not ready.
  for (const respond of [() => json(200, { startupComplete: "true" }), () => json(200, { status: "ok" }), (): LoopbackResponse => ({ status: 200, text: "<html>" })]) {
    assert.equal((await runtimeWith(harness({ ...RUNNING, respond })).probe()).startupComplete, false);
  }
  // Whose listener it is: asked only about the lock's holder, and only when something answers; "no" and "cannot tell" are passed on as they are.
  assert.equal((await runtimeWith(harness({ ...RUNNING, listener: false })).probe()).listenerIsFleet, false);
  assert.equal((await runtimeWith(harness({ ...RUNNING, listener: null })).probe()).listenerIsFleet, null);
  assert.equal((await runtimeWith(harness({ ...RUNNING, respond: undefined })).probe()).listenerIsFleet, null);
  const squatter = await runtimeWith(harness({ respond: RUNNING.respond, listener: true, files: { "fleet.pid": "4242" }, processes: { 4242: "python3 -m http.server" } })).probe();
  assert.deepEqual([squatter.answering, squatter.fleet.kind, squatter.listenerIsFleet], [true, "absent", null]);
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

test("stop sends nothing unless the same verified fleet is still there at the last moment", async () => {
  const sentStop = (world: World): number => world.seen.runs.filter(run => run.args.includes("stop")).length;
  const nothingSent = async (what: string, options: Options, generation = GEN): Promise<void> => {
    const world = harness(options);
    const outcome = await runtimeWith(world).stop(generation);
    assert.equal(outcome.ok, false, what);
    assert.match(outcome.message, /nothing was sent/, what);
    assert.equal(sentStop(world), 0, what);
  };
  // The case both reviews reproduced: a stale pid file whose number is some unrelated living program.
  await nothingSent("stale pid file, unrelated live process, no lock", { files: { "fleet.pid": "4242" }, processes: { 4242: "Xvfb :99" } });
  await nothingSent("stale lock and pid file, unrelated live process", { files: RUNNING.files, processes: { 4242: "Xvfb :99" } });
  await nothingSent("the same, with something answering on the fleet's address", { files: RUNNING.files, processes: { 4242: "python3 -m http.server" }, respond: RUNNING.respond, listener: true });
  await nothingSent("nothing there at all", {});
  await nothingSent("a process that cannot be inspected", { ...RUNNING, processes: { [FLEET_PID]: "" } });
  await nothingSent("a fleet-like lock holder that nothing ties to this fleet", { ...RUNNING, respond: undefined });
  await nothingSent("a fleet-like lock holder while another program holds the address", { ...RUNNING, listener: false });
  await nothingSent("verified, but the pid file is not written yet", { ...RUNNING, files: { "fleet.lock": lock() } });
  await nothingSent("verified, but another generation than the one the person was shown", RUNNING, "b2".repeat(16));
  // Replaced while the launcher was being asked: the fleet restarted, so the lock carries a new generation.
  await nothingSent("replaced during launcher selection", { ...RUNNING, onSelect: world => { world.files["fleet.lock"] = lock({ nonce: "c3".repeat(16) }); } });
  await nothingSent("gone during launcher selection", { ...RUNNING, onSelect: world => { delete world.processes[FLEET_PID]; } });
  await nothingSent("its id taken by another program during launcher selection", { ...RUNNING, onSelect: world => { world.processes[FLEET_PID] = "sleep 600"; } });
  await nothingSent("its pid file gone during launcher selection", { ...RUNNING, onSelect: world => { world.files["fleet.pid"] = undefined; } });
});

test("a sign-in code is asked for with the token in a header, only from the proven fleet, and comes back wrapped", async () => {
  const h = harness({ ...RUNNING, respond: url => (url.endsWith("/health") ? json(200, { startupComplete: true }) : json(200, { code: "AB12-cd34", expiresAt: 1 })) });
  const code = await runtimeWith(h).issueSigninCode();
  assert.equal(code.reveal(), "AB12-cd34");
  assert.equal(String(code), "[secret]");
  // First a look, without any credential; then the one request that carries the token.
  assert.deepEqual(h.seen.requests.map(request => [request.method, request.url]), [["GET", "http://127.0.0.1:29411/health"], ["POST", "http://127.0.0.1:29411/auth/issue-code"]]);
  assert.deepEqual(h.seen.requests[1]!.headers, { "X-Agend-Token": TOKEN, "X-Agend-Code-Delivery": "url" });
  assert.ok(!h.seen.requests[1]!.url.includes(TOKEN));
  // Nothing was run to get it: the token is in no command line.
  assert.equal(h.seen.runs.length + h.seen.spawns.length, 0);
});

test("the token is never sent to an address that is not proven to be this fleet's own listener", async () => {
  const answering = (): LoopbackResponse => json(200, { status: "ok", startupComplete: true, code: "AB12-cd34" });
  const cases: Array<[string, Options]> = [
    // Both reviews' case: a stale pid file, its number alive as another program, and something answering on the port.
    ["stale pid file, live unrelated process, a program answering", { respond: answering, listener: true, files: { "fleet.pid": "4242" }, processes: { 4242: "python3 -m http.server 29411" } }],
    ["stale lock and pid file, live unrelated process", { respond: answering, listener: true, files: RUNNING.files, processes: { 4242: "python3 -m http.server 29411" } }],
    ["nothing of the fleet, a program answering", { respond: answering, listener: true }],
    ["the lock's process cannot be inspected", { ...RUNNING, respond: answering, processes: { [FLEET_PID]: "" } }],
    ["a fleet process holds the lock but another program holds the port", { ...RUNNING, respond: answering, listener: false }],
    ["a fleet process holds the lock but this system cannot tell who listens", { ...RUNNING, respond: answering, listener: null }],
    ["nothing answers", { ...RUNNING, respond: undefined }],
  ];
  for (const [what, options] of cases) {
    const world = harness(options);
    await assert.rejects(runtimeWith(world).issueSigninCode(), (err: unknown) => err instanceof RuntimeError && /could not be confirmed/.test(err.message) && !err.message.includes(TOKEN), what);
    assert.equal(credentialed(world.seen), 0, `${what}: a credential was sent`);
    assert.ok(world.seen.requests.every(request => request.url.endsWith("/health")), what);
  }
});

test("a failed sign-in request is reported without the token or anything the fleet sent back", async () => {
  const afterLook = (answer: () => LoopbackResponse) => (url: string): LoopbackResponse => (url.endsWith("/health") ? json(200, { startupComplete: true }) : answer());
  const cases: Array<[string, Options, RegExp]> = [
    ["refused", { ...RUNNING, respond: afterLook(() => json(401, { error: `bad token ${TOKEN}` })) }, /^The fleet refused the sign-in request \(HTTP 401\)$/],
    ["no code", { ...RUNNING, respond: afterLook(() => json(200, { note: TOKEN })) }, /HTTP 200/],
    ["odd code", { ...RUNNING, respond: afterLook(() => json(200, { code: `${TOKEN}` })) }, /HTTP 200/],
    ["not json", { ...RUNNING, respond: afterLook(() => ({ status: 500, text: TOKEN })) }, /HTTP 500/],
    ["network", { ...RUNNING, respond: afterLook(() => { throw Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:29411 with header ${TOKEN}`), { name: "ConnectionError" }); }) }, /^The fleet did not answer the sign-in request \(ConnectionError\)$/],
    ["no token file", { ...RUNNING, files: { ...RUNNING.files, "web.token": undefined } }, /web token cannot be read/],
    ["empty token file", { ...RUNNING, files: { ...RUNNING.files, "web.token": "\n" } }, /web token is empty/],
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
