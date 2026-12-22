import assert from "node:assert/strict";
import { test } from "node:test";
import { DaemonController, deriveState, type Snapshot } from "../../src/controller.js";
import { RuntimeError, type CommandOutcome, type DaemonProbe, type DaemonRuntime, type StartHandle } from "../../src/daemon-runtime.js";
import { Secret } from "../../src/secret.js";

const DOWN: DaemonProbe = { answering: false, startupComplete: false, pid: null };
const SPAWNED: DaemonProbe = { answering: false, startupComplete: false, pid: 77 };
const BOOTING: DaemonProbe = { answering: true, startupComplete: false, pid: 77 };
const UP: DaemonProbe = { answering: true, startupComplete: true, pid: 77 };
const FOREIGN: DaemonProbe = { answering: true, startupComplete: true, pid: null };

class FakeRuntime implements DaemonRuntime {
  readonly kind = "local" as const;
  readonly label = "/scratch/ag";
  readonly origin = "http://127.0.0.1:29411";
  readonly startLogPath = "/shell/logs/fleet-start.log";
  now: DaemonProbe = DOWN;
  starts = 0;
  stops = 0;
  startError: Error | null = null;
  stopOutcome: CommandOutcome = { ok: true, message: "" };
  exit: (result: { code: number | null; signal: string | null }) => void = () => { /* set by start */ };

  async probe(): Promise<DaemonProbe> { return this.now; }
  async start(): Promise<StartHandle> {
    this.starts += 1;
    if (this.startError) throw this.startError;
    return { exited: new Promise(resolve => { this.exit = resolve; }) };
  }
  async stop(): Promise<CommandOutcome> { this.stops += 1; return this.stopOutcome; }
  async issueSigninCode(): Promise<Secret> { return new Secret("AAAA-BBBB"); }
}

function setup(): { runtime: FakeRuntime; controller: DaemonController; clock: { t: number }; states: string[] } {
  const runtime = new FakeRuntime();
  const clock = { t: 0 };
  // Timers are recorded and never fire: each test looks at the daemon when it says so.
  const controller = new DaemonController(runtime, { now: () => clock.t, setTimer: () => 0, clearTimer: () => { /* nothing */ }, startTimeoutMs: 1000, stopTimeoutMs: 1000 });
  const states: string[] = [];
  controller.subscribe(snapshot => states.push(snapshot.state));
  return { runtime, controller, clock, states };
}
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

test("deriveState: what one look means", () => {
  const table: Array<[DaemonProbe, "none" | "starting" | "stopping", string]> = [
    [DOWN, "none", "stopped"], [DOWN, "starting", "starting"], [DOWN, "stopping", "stopped"],
    [SPAWNED, "none", "starting"], [SPAWNED, "starting", "starting"], [SPAWNED, "stopping", "stopping"],
    [BOOTING, "none", "starting"], [BOOTING, "starting", "starting"], [BOOTING, "stopping", "stopping"],
    [UP, "none", "running"], [UP, "starting", "running"], [UP, "stopping", "stopping"],
    [FOREIGN, "none", "foreign"], [FOREIGN, "starting", "foreign"],
    // A fleet that is stopping removes its pid file a moment before it stops answering: still "stopping".
    [FOREIGN, "stopping", "stopping"],
  ];
  for (const [probe, intent, expected] of table) assert.equal(deriveState(probe, intent), expected, `${JSON.stringify(probe)} ${intent}`);
});

test("the state is read from the daemon, not remembered: a fleet started elsewhere shows as running", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  assert.equal((await controller.begin()).state, "running");
  runtime.now = DOWN;
  assert.equal((await controller.refresh()).state, "stopped");
  assert.equal(runtime.starts + runtime.stops, 0);
  controller.end();
});

test("Start starts once, shows starting until the fleet says it is ready, then running", async () => {
  const { runtime, controller, states } = setup();
  await controller.begin();
  assert.equal((await controller.start()).state, "starting");
  assert.equal(runtime.starts, 1);
  runtime.now = SPAWNED;
  assert.equal((await controller.refresh()).state, "starting");
  runtime.now = BOOTING;
  assert.equal((await controller.refresh()).state, "starting");
  // A second press while it starts does nothing.
  await controller.start();
  assert.equal(runtime.starts, 1);
  runtime.now = UP;
  const snapshot = await controller.refresh();
  assert.deepEqual([snapshot.state, snapshot.detail], ["running", ""]);
  assert.deepEqual(states, ["starting", "running"]);
  await controller.start();
  assert.equal(runtime.starts, 1);
});

test("Stop stops once, shows stopping until nothing of the fleet is left, then stopped", async () => {
  const { runtime, controller, states } = setup();
  runtime.now = UP;
  await controller.begin();
  assert.equal((await controller.stop()).state, "stopping");
  assert.equal(runtime.stops, 1);
  await controller.stop();
  assert.equal(runtime.stops, 1);
  runtime.now = FOREIGN;            // pid file gone, still answering
  assert.equal((await controller.refresh()).state, "stopping");
  runtime.now = DOWN;
  assert.equal((await controller.refresh()).state, "stopped");
  assert.deepEqual(states, ["running", "stopping", "stopped"]);
});

test("Stop is never sent unless this fleet's own process is seen alive", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  for (const probe of [DOWN, FOREIGN, FOREIGN, FOREIGN]) {
    runtime.now = probe;
    await controller.stop();
  }
  assert.equal(runtime.stops, 0);
  assert.equal(controller.snapshot.state, "foreign");
});

test("Start is never sent while anything answers on the fleet's address or its process lives", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  for (const probe of [FOREIGN, FOREIGN, SPAWNED, BOOTING, UP]) {
    runtime.now = probe;
    await controller.start();
  }
  assert.equal(runtime.starts, 0);
});

test("another program on the fleet's address shows as 'not this fleet' only when two looks agree", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  await controller.begin();
  runtime.now = FOREIGN;
  assert.equal((await controller.refresh()).state, "running");
  assert.equal((await controller.refresh()).state, "foreign");
  runtime.now = UP;
  assert.equal((await controller.refresh()).state, "running");
  runtime.now = FOREIGN;
  assert.equal((await controller.refresh()).state, "running");      // the count starts again
});

test("a running fleet that misses one or two looks is still running; three in a row, or a process that is gone, is believed", async () => {
  const { runtime, controller, states } = setup();
  runtime.now = UP;
  await controller.begin();
  runtime.now = SPAWNED;            // process alive, no answer in time
  assert.equal((await controller.refresh()).state, "running");
  assert.equal((await controller.refresh()).state, "running");
  runtime.now = UP;
  assert.equal((await controller.refresh()).state, "running");
  runtime.now = SPAWNED;            // the count starts again
  assert.equal((await controller.refresh()).state, "running");
  assert.equal((await controller.refresh()).state, "running");
  assert.equal((await controller.refresh()).state, "starting");
  assert.equal((await controller.refresh()).state, "starting");
  runtime.now = UP;
  await controller.refresh();
  runtime.now = DOWN;               // the process is gone: no waiting
  assert.equal((await controller.refresh()).state, "stopped");
  assert.deepEqual(states, ["running", "starting", "running", "stopped"]);
  // A fleet that answers and says it is not ready has been restarted: that is believed at once too.
  runtime.now = UP;
  await controller.refresh();
  runtime.now = BOOTING;
  assert.equal((await controller.refresh()).state, "starting");
});

test("a start command that ends with an error before the fleet answers is a failed start, with the log named", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  await controller.start();
  runtime.exit({ code: 1, signal: null });
  await settle();
  const snapshot = await controller.refresh();
  assert.equal(snapshot.state, "failed");
  assert.match(snapshot.detail, /did not start/);
  assert.match(snapshot.detail, /\/shell\/logs\/fleet-start\.log/);
  // It can be tried again, and the old reason goes away.
  const again = await controller.start();
  assert.deepEqual([again.state, again.detail, runtime.starts], ["starting", "", 2]);
});

test("a start command that ends cleanly is a hand-over, not a failure; silence after that is a failure only at the timeout", async () => {
  const { runtime, controller, clock } = setup();
  await controller.begin();
  await controller.start();
  runtime.exit({ code: 0, signal: null });
  await settle();
  assert.equal((await controller.refresh()).state, "starting");
  clock.t = 999;
  assert.equal((await controller.refresh()).state, "starting");
  clock.t = 1001;
  const late = await controller.refresh();
  assert.equal(late.state, "failed");
  assert.match(late.detail, /did not answer/);
  // The fleet came up after all: the reason no longer explains anything.
  runtime.now = UP;
  assert.deepEqual(await controller.refresh().then(s => [s.state, s.detail]), ["running", ""]);
});

test("a fleet that is slow to finish starting is never timed out; one that went silent again is, counted from its last sign of life", async () => {
  const { runtime, controller, clock } = setup();
  await controller.begin();
  await controller.start();
  runtime.now = BOOTING;
  clock.t = 500;
  await controller.refresh();
  clock.t = 60_000;
  assert.deepEqual(await controller.refresh().then(s => [s.state, s.detail]), ["starting", ""]);
  // It stops answering without ever finishing (a service that gave up, say).
  runtime.now = DOWN;
  clock.t = 60_900;
  assert.equal((await controller.refresh()).state, "starting");
  clock.t = 61_100;
  const gone = await controller.refresh();
  assert.equal(gone.state, "failed");
  assert.match(gone.detail, /did not answer/);
});

test("the allowance for a start is counted from the last sign of life, not from the press", async () => {
  const { runtime, controller, clock } = setup();
  await controller.begin();
  await controller.start();
  runtime.now = SPAWNED;            // the process is there, not listening yet
  clock.t = 900;
  await controller.refresh();
  runtime.now = DOWN;
  clock.t = 1400;                   // 1400 ms after the press, 500 ms after the process was last seen
  assert.equal((await controller.refresh()).state, "starting");
  clock.t = 1950;
  assert.equal((await controller.refresh()).state, "failed");
});

test("a start that cannot be run at all is reported with the runtime's own words", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  runtime.startError = new RuntimeError("AgEnD was not found");
  assert.deepEqual(await controller.start().then(s => [s.state, s.detail]), ["failed", "AgEnD was not found"]);
  runtime.startError = new Error("spawn EACCES /secret/path");
  assert.deepEqual(await controller.start().then(s => [s.state, s.detail]), ["failed", "The fleet could not be started"]);
});

test("a refused stop leaves the fleet running and says why, until it is down after all", async () => {
  const { runtime, controller, clock } = setup();
  runtime.now = UP;
  await controller.begin();
  runtime.stopOutcome = { ok: false, message: "Refusing to stop the fleet from an agent session" };
  assert.deepEqual(await controller.stop().then(s => [s.state, s.detail]), ["running", "Refusing to stop the fleet from an agent session"]);
  runtime.stopOutcome = { ok: true, message: "" };
  await controller.stop();
  clock.t = 2000;
  const stuck = await controller.refresh();
  assert.deepEqual([stuck.state, stuck.detail], ["running", "The fleet is still running after it was asked to stop"]);
  runtime.now = DOWN;
  assert.deepEqual(await controller.refresh().then(s => [s.state, s.detail]), ["stopped", ""]);
});

test("listeners hear each change once, and one that throws does not silence the rest", async () => {
  const { runtime, controller } = setup();
  const heard: Snapshot[] = [];
  controller.subscribe(() => { throw new Error("broken listener"); });
  const unsubscribe = controller.subscribe(snapshot => heard.push(snapshot));
  await controller.begin();
  await controller.refresh();
  assert.equal(heard.length, 0);            // stopped → stopped is no news
  runtime.now = UP;
  await controller.refresh();
  await controller.refresh();
  assert.deepEqual(heard.map(s => s.state), ["running"]);
  unsubscribe();
  runtime.now = DOWN;
  await controller.refresh();
  assert.equal(heard.length, 1);
});
