import assert from "node:assert/strict";
import { test } from "node:test";
import { DaemonController, SILENT_LOCK, deriveState, type Snapshot } from "../../src/controller.js";
import { RuntimeError, type CommandOutcome, type DaemonProbe, type DaemonRuntime, type StartHandle } from "../../src/daemon-runtime.js";
import { Secret } from "../../src/secret.js";

const GEN = "a1".repeat(16);
const verified = (pidFile = true, generation = GEN): DaemonProbe["fleet"] => ({ kind: "verified", pid: 77, generation, pidFile });
const DOWN: DaemonProbe = { answering: false, startupComplete: false, fleet: { kind: "absent" }, listenerIsFleet: null };
/** The process has its lock but has not written its pid file yet. */
const LOCKED: DaemonProbe = { answering: false, startupComplete: false, fleet: verified(false), listenerIsFleet: null };
/** A fleet process holds the lock, started by someone else and not listening yet: nothing ties it to this fleet so far. */
const CANDIDATE: DaemonProbe = { answering: false, startupComplete: false, fleet: { kind: "candidate", pid: 77, generation: GEN }, listenerIsFleet: null };
/** The same, while another program answers on the fleet's address. */
const CANDIDATE_TAKEN: DaemonProbe = { answering: true, startupComplete: true, fleet: { kind: "candidate", pid: 77, generation: GEN }, listenerIsFleet: false };
/** The same, where this system cannot say who listens. */
const CANDIDATE_NO_WAY: DaemonProbe = { ...CANDIDATE_TAKEN, listenerIsFleet: null };
const SPAWNED: DaemonProbe = { answering: false, startupComplete: false, fleet: verified(), listenerIsFleet: null };
const BOOTING: DaemonProbe = { answering: true, startupComplete: false, fleet: verified(), listenerIsFleet: true };
const UP: DaemonProbe = { answering: true, startupComplete: true, fleet: verified(), listenerIsFleet: true };
/** Something answers and nothing of this fleet is there: a stale pid file's number as another program, for one. */
const FOREIGN: DaemonProbe = { answering: true, startupComplete: true, fleet: { kind: "absent" }, listenerIsFleet: null };
/** The fleet's process is proven, and another program holds its address. */
const TAKEN: DaemonProbe = { answering: true, startupComplete: true, fleet: verified(), listenerIsFleet: false };
/** The fleet's process is proven and something answers, but this system cannot say who listens. */
const NO_WAY: DaemonProbe = { answering: true, startupComplete: true, fleet: verified(), listenerIsFleet: null };
const UNKNOWN: DaemonProbe = { answering: false, startupComplete: false, fleet: { kind: "unknown", reason: "The program that holds the fleet's lock cannot be inspected" }, listenerIsFleet: null };
const UNKNOWN_ANSWERING: DaemonProbe = { ...UNKNOWN, answering: true, startupComplete: true };

class FakeRuntime implements DaemonRuntime {
  readonly kind = "local" as const;
  readonly label = "/scratch/ag";
  readonly origin = "http://127.0.0.1:29411";
  readonly startLogPath = "/shell/logs/fleet-start.log";
  /** Linux by default: a leftover lock is told by the runtime itself. */
  tellsLeftovers = true;
  now: DaemonProbe = DOWN;
  starts = 0;
  stops: string[] = [];
  probeError: Error | null = null;
  startError: Error | null = null;
  stopOutcome: CommandOutcome = { ok: true, message: "" };
  exit: (result: { code: number | null; signal: string | null }) => void = () => { /* set by start */ };

  async probe(): Promise<DaemonProbe> { if (this.probeError) throw this.probeError; return this.now; }
  async start(_stillWanted?: () => boolean): Promise<StartHandle> {
    this.starts += 1;
    if (this.startError) throw this.startError;
    return { exited: new Promise(resolve => { this.exit = resolve; }) };
  }
  async stop(generation: string, _stillWanted?: () => boolean): Promise<CommandOutcome> { this.stops.push(generation); return this.stopOutcome; }
  async issueSigninCode(): Promise<Secret> { return new Secret("AAAA-BBBB"); }
  agents(): string[] { return []; }
}

function setup(): { runtime: FakeRuntime; controller: DaemonController; clock: { t: number }; states: string[] } {
  const runtime = new FakeRuntime();
  const clock = { t: 0 };
  // Timers are recorded and never fire: each test looks at the daemon when it says so.
  const controller = new DaemonController(runtime, { now: () => clock.t, setTimer: () => 0, clearTimer: () => { /* nothing */ }, startTimeoutMs: 1000, stopTimeoutMs: 1000 });
  const states: string[] = [];
  let last: string = controller.snapshot.state;
  controller.subscribe(snapshot => { if (snapshot.state !== last) states.push(snapshot.state); last = snapshot.state; });
  return { runtime, controller, clock, states };
}
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));
const brief = (snapshot: Snapshot): [string, string] => [snapshot.state, snapshot.detail];
const buttons = (snapshot: Snapshot): [boolean, boolean] => [snapshot.canStart, snapshot.canStop];

test("deriveState: what one look means", () => {
  const table: Array<[DaemonProbe, "none" | "starting" | "stopping", string]> = [
    [DOWN, "none", "stopped"], [DOWN, "starting", "starting"], [DOWN, "stopping", "stopped"],
    [LOCKED, "none", "starting"], [SPAWNED, "none", "starting"], [SPAWNED, "starting", "starting"], [SPAWNED, "stopping", "stopping"],
    [BOOTING, "none", "starting"], [BOOTING, "starting", "starting"], [BOOTING, "stopping", "stopping"],
    [UP, "none", "running"], [UP, "starting", "running"], [UP, "stopping", "stopping"],
    [FOREIGN, "none", "foreign"], [FOREIGN, "starting", "foreign"],
    // A fleet that is stopping removes its files a moment before it stops answering: still "stopping".
    [FOREIGN, "stopping", "stopping"],
    // Running is only ever said when the fleet's own process is proven to be the listener.
    [TAKEN, "none", "foreign"], [TAKEN, "starting", "foreign"],
    [NO_WAY, "none", "unclear"], [NO_WAY, "starting", "unclear"],
    // A fleet process that merely holds the lock is "starting" while nothing answers, and never "running".
    [CANDIDATE, "none", "starting"], [CANDIDATE, "starting", "starting"], [CANDIDATE, "stopping", "stopping"],
    [CANDIDATE_TAKEN, "none", "foreign"], [CANDIDATE_NO_WAY, "none", "unclear"],
    [UNKNOWN, "none", "unclear"], [UNKNOWN, "starting", "unclear"], [UNKNOWN_ANSWERING, "none", "unclear"],
    [UNKNOWN, "stopping", "stopping"],
  ];
  for (const [probe, intent, expected] of table) assert.equal(deriveState(probe, intent), expected, `${JSON.stringify(probe)} ${intent}`);
});

test("the state is read from the daemon, not remembered: a fleet started elsewhere shows as running", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  const up = await controller.begin();
  assert.deepEqual([up.state, ...buttons(up)], ["running", false, true]);
  runtime.now = DOWN;
  const down = await controller.refresh();
  assert.deepEqual([down.state, ...buttons(down)], ["stopped", true, false]);
  assert.equal(runtime.starts + runtime.stops.length, 0);
  controller.end();
});

test("Start starts once, shows starting until the fleet says it is ready, then running", async () => {
  const { runtime, controller, states } = setup();
  await controller.begin();
  const pressed = await controller.start();
  // Right after the press nothing of the fleet exists yet: Stop is not offered, and pressing it does nothing.
  assert.deepEqual([pressed.state, ...buttons(pressed)], ["starting", false, false]);
  await controller.stop();
  assert.deepEqual(runtime.stops, []);
  assert.equal(runtime.starts, 1);
  runtime.now = LOCKED;             // the process is there, its pid file is not: still nothing `fleet stop` could act on
  assert.deepEqual(buttons(await controller.refresh()), [false, false]);
  runtime.now = SPAWNED;
  assert.deepEqual(await controller.refresh().then(s => [s.state, ...buttons(s)]), ["starting", false, true]);
  runtime.now = BOOTING;
  assert.equal((await controller.refresh()).state, "starting");
  // A second press while it starts does nothing.
  await controller.start();
  assert.equal(runtime.starts, 1);
  runtime.now = UP;
  assert.deepEqual(brief(await controller.refresh()), ["running", ""]);
  assert.deepEqual(states, ["starting", "running"]);
  await controller.start();
  assert.equal(runtime.starts, 1);
});

test("Stop stops once, for the generation that was looked at, and shows stopping until nothing of the fleet is left", async () => {
  const { runtime, controller, states } = setup();
  runtime.now = UP;
  await controller.begin();
  const pressed = await controller.stop();
  assert.deepEqual([pressed.state, ...buttons(pressed)], ["stopping", false, false]);
  assert.deepEqual(runtime.stops, [GEN]);
  await controller.stop();
  assert.deepEqual(runtime.stops, [GEN]);
  runtime.now = FOREIGN;            // its files are gone, it still answers
  assert.equal((await controller.refresh()).state, "stopping");
  runtime.now = DOWN;
  assert.equal((await controller.refresh()).state, "stopped");
  assert.deepEqual(states, ["running", "stopping", "stopped"]);
});

test("Stop is never sent unless this fleet's own process is proven and its pid file is there", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  // A stale pid file whose number is another living program shows up here as FOREIGN (something answers) or DOWN.
  for (const probe of [DOWN, FOREIGN, FOREIGN, UNKNOWN, UNKNOWN, UNKNOWN_ANSWERING, UNKNOWN_ANSWERING, LOCKED, CANDIDATE, CANDIDATE_TAKEN, CANDIDATE_TAKEN, CANDIDATE_NO_WAY, CANDIDATE_NO_WAY]) {
    runtime.now = probe;
    const snapshot = await controller.stop();
    assert.equal(snapshot.canStop, false, JSON.stringify(probe));
  }
  assert.deepEqual(runtime.stops, []);
});

test("Start is never sent unless a look proves that nothing is there", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  for (const probe of [FOREIGN, FOREIGN, LOCKED, SPAWNED, BOOTING, UP, TAKEN, NO_WAY, UNKNOWN, UNKNOWN, UNKNOWN_ANSWERING, CANDIDATE, CANDIDATE_TAKEN, CANDIDATE_NO_WAY]) {
    runtime.now = probe;
    const snapshot = await controller.start();
    assert.equal(snapshot.canStart, false, JSON.stringify(probe));
  }
  assert.equal(runtime.starts, 0);
});

test("a look that cannot be taken proves nothing: neither Start nor Stop", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  await controller.begin();
  runtime.probeError = new Error("EIO");
  await controller.refresh();
  const snapshot = await controller.refresh();
  assert.deepEqual([snapshot.state, ...buttons(snapshot)], ["unclear", false, false]);
  await controller.start();
  await controller.stop();
  assert.equal(runtime.starts + runtime.stops.length, 0);
});

test("doubt is shown only when two looks agree, with the reason, and never as running", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  await controller.begin();
  runtime.now = FOREIGN;
  assert.equal((await controller.refresh()).state, "running");
  assert.deepEqual(brief(await controller.refresh()), ["foreign", ""]);
  runtime.now = UP;
  assert.equal((await controller.refresh()).state, "running");
  runtime.now = FOREIGN;
  assert.equal((await controller.refresh()).state, "running");      // the count starts again
  runtime.now = UNKNOWN;                                             // another kind of doubt: its own count
  assert.equal((await controller.refresh()).state, "running");
  assert.deepEqual(brief(await controller.refresh()), ["unclear", "The program that holds the fleet's lock cannot be inspected"]);
  runtime.now = NO_WAY;
  assert.deepEqual(brief(await controller.refresh()), ["unclear", "This system gives no way to confirm which program answers on the fleet's address"]);
  runtime.now = TAKEN;
  await controller.refresh();
  const taken = await controller.refresh();
  // The fleet's process is proven, so it can still be stopped; it is just not what answers on its address.
  assert.deepEqual([taken.state, ...buttons(taken)], ["foreign", false, true]);
});

test("a fleet seen for the first time in doubt is not called stopped for long, and Start stays off meanwhile", async () => {
  const { runtime, controller } = setup();
  runtime.now = UNKNOWN;
  const first = await controller.begin();
  assert.deepEqual([first.state, ...buttons(first)], ["stopped", false, false]);
  const second = await controller.refresh();
  assert.deepEqual([second.state, second.detail !== "", ...buttons(second)], ["unclear", true, false, false]);
});

test("a running fleet that misses one or two looks is still running; three in a row, or a process that is gone, is believed", async () => {
  const { runtime, controller, states } = setup();
  runtime.now = UP;
  await controller.begin();
  runtime.now = SPAWNED;            // process there, no answer in time
  assert.equal((await controller.refresh()).state, "running");
  runtime.now = CANDIDATE;          // the same seen by a shell that cannot tie it without an answer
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

test("a start command that ends with an error before the fleet is there is a failed start, with the log named", async () => {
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
  assert.deepEqual(buttons(snapshot), [true, false]);
  const again = await controller.start();
  assert.deepEqual([...brief(again), runtime.starts], ["starting", "", 2]);
});

test("a start that fails because something else is there says so, instead of staying at starting", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  await controller.start();
  runtime.exit({ code: 1, signal: null });
  await settle();
  runtime.now = UNKNOWN;
  await controller.refresh();
  const snapshot = await controller.refresh();
  assert.deepEqual(brief(snapshot), ["unclear", "The program that holds the fleet's lock cannot be inspected"]);
  assert.deepEqual(buttons(snapshot), [false, false]);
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
  assert.deepEqual(brief(await controller.refresh()), ["running", ""]);
});

test("a fleet that is slow to finish starting is never timed out; one that went silent again is, counted from its last sign of life", async () => {
  const { runtime, controller, clock } = setup();
  await controller.begin();
  await controller.start();
  runtime.now = BOOTING;
  clock.t = 500;
  await controller.refresh();
  clock.t = 60_000;
  assert.deepEqual(brief(await controller.refresh()), ["starting", ""]);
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
  assert.deepEqual(brief(await controller.start()), ["failed", "AgEnD was not found"]);
  runtime.startError = new Error("spawn EACCES /secret/path");
  assert.deepEqual(brief(await controller.start()), ["failed", "The fleet could not be started"]);
});

test("a refused stop leaves the fleet running and says why, until it is down after all", async () => {
  const { runtime, controller, clock } = setup();
  runtime.now = UP;
  await controller.begin();
  runtime.stopOutcome = { ok: false, message: "Refusing to stop the fleet from an agent session" };
  const refused = await controller.stop();
  assert.deepEqual(brief(refused), ["running", "Refusing to stop the fleet from an agent session"]);
  assert.deepEqual(buttons(refused), [false, true]);
  runtime.stopOutcome = { ok: true, message: "" };
  await controller.stop();
  clock.t = 2000;
  assert.deepEqual(brief(await controller.refresh()), ["running", "The fleet is still running after it was asked to stop"]);
  runtime.now = DOWN;
  assert.deepEqual(brief(await controller.refresh()), ["stopped", ""]);
});

test("listeners hear each change once, and one that throws does not silence the rest", async () => {
  const { runtime, controller } = setup();
  const heard: Snapshot[] = [];
  controller.subscribe(() => { throw new Error("broken listener"); });
  const unsubscribe = controller.subscribe(snapshot => heard.push(snapshot));
  await controller.begin();
  assert.deepEqual(heard.map(s => [s.state, s.canStart]), [["stopped", true]]);   // the first look turns Start on
  await controller.refresh();
  assert.equal(heard.length, 1);            // the same again is no news
  runtime.now = UP;
  await controller.refresh();
  await controller.refresh();
  assert.deepEqual(heard.map(s => s.state), ["stopped", "running"]);
  unsubscribe();
  runtime.now = DOWN;
  await controller.refresh();
  assert.equal(heard.length, 2);
});

test("a fleet that someone else is starting shows as starting, without Start or Stop, until it is proven", async () => {
  const { runtime, controller, clock } = setup();
  runtime.now = CANDIDATE;
  const first = await controller.begin();
  assert.deepEqual([first.state, first.detail, ...buttons(first)], ["starting", "", false, false]);
  await controller.start();
  await controller.stop();
  assert.equal(runtime.starts + runtime.stops.length, 0);
  // It is a sign of life for a start of this shell's own too (a service that took the start over).
  runtime.now = DOWN;
  await controller.refresh();
  await controller.start();
  runtime.exit({ code: 0, signal: null });
  await settle();
  runtime.now = CANDIDATE;
  clock.t = 5000;
  assert.deepEqual(brief(await controller.refresh()), ["starting", ""]);
  runtime.now = UP;
  const up = await controller.refresh();
  assert.deepEqual([up.state, ...buttons(up)], ["running", false, true]);
});

test("looks are counted, one per look that was started, so that how long a state has lasted can be told in looks", async () => {
  const { controller } = setup();
  assert.equal(controller.looks, 0);
  await controller.refresh();
  assert.equal(controller.looks, 1);
  // Two requests while one look is under way are one look.
  const both = [controller.refresh(), controller.refresh()];
  await Promise.all(both);
  assert.equal(controller.looks, 2);
  await controller.refresh();
  assert.equal(controller.looks, 3);
});

test("a lock holder that stays silent: starting for the start's allowance; then, where a leftover cannot be told, Start is offered", async () => {
  const silentHolder: DaemonProbe = { answering: false, startupComplete: false, fleet: { kind: "candidate", pid: 4242, generation: "a1" }, listenerIsFleet: null };
  // Windows: command lines are not read, so the lock's process may be anything.
  const { runtime, controller, clock } = setup();
  runtime.tellsLeftovers = false;
  runtime.now = silentHolder;
  assert.deepEqual([brief(await controller.refresh()), buttons(controller.snapshot)], [["starting", ""], [false, false]]);
  clock.t = 999;
  assert.deepEqual([brief(await controller.refresh()), buttons(controller.snapshot)], [["starting", ""], [false, false]]);
  clock.t = 1000;                      // the start's allowance in this setup
  const offered = await controller.refresh();
  assert.deepEqual([offered.state, offered.detail, buttons(offered)], ["stopped", SILENT_LOCK, [true, false]]);
  // Start runs AgEnD's own start, which is what decides whether a fleet holds that lock.
  await controller.start();
  assert.equal(runtime.starts, 1);

  // It answers after all, proven: running, and the allowance starts anew the next time.
  const again = setup();
  again.runtime.tellsLeftovers = false;
  again.runtime.now = silentHolder;
  await again.controller.refresh();
  again.clock.t = 600;
  again.runtime.now = { answering: true, startupComplete: true, fleet: { kind: "verified", pid: 4242, generation: "a1", pidFile: true }, listenerIsFleet: true };
  assert.equal((await again.controller.refresh()).state, "running");
  again.runtime.now = silentHolder;
  for (let i = 0; i < 3; i += 1) await again.controller.refresh();     // three silent looks are believed
  again.clock.t = 1500;
  assert.deepEqual([again.controller.snapshot.state, again.controller.snapshot.canStart], ["starting", false], "900 ms silent is not yet the allowance");

  // Linux: the runtime tells a leftover itself, so a silent holder is a fleet process, however long it takes.
  const linux = setup();
  linux.runtime.now = silentHolder;
  await linux.controller.refresh();
  linux.clock.t = 60_000;
  assert.deepEqual([brief(await linux.controller.refresh()), buttons(linux.controller.snapshot)], [["starting", ""], [false, false]]);
});

test("after end() nothing of the fleet is offered or done: a look under way is dropped, and Start and Stop do nothing until begin()", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  await controller.begin();
  assert.deepEqual([controller.snapshot.state, buttons(controller.snapshot), controller.snapshot.proven], ["running", [false, true], true]);
  // A look is under way when the person leaves this fleet; what it brings back must not be believed.
  let answer: (probe: DaemonProbe) => void = () => { /* set below */ };
  runtime.probe = () => new Promise(resolve => { answer = resolve; });
  const underWay = controller.refresh();
  controller.end();
  assert.deepEqual([controller.snapshot.state, buttons(controller.snapshot), controller.snapshot.proven, controller.snapshot.lostProofs], ["stopped", [false, false], false, 0]);
  answer(UP);
  await underWay;
  assert.deepEqual([controller.snapshot.state, buttons(controller.snapshot)], ["stopped", [false, false]], "the dropped look changed nothing");
  // Neither action reaches the fleet, and nothing is looked at: the fleet is up and proven, so a look would allow Stop.
  let lookedAt = 0;
  runtime.probe = async () => { lookedAt += 1; return UP; };
  await controller.stop();
  await controller.start();
  await controller.refresh();
  assert.deepEqual([runtime.stops, runtime.starts, lookedAt], [[], 0, 0]);
  assert.deepEqual([controller.snapshot.state, buttons(controller.snapshot)], ["stopped", [false, false]]);
  // Chosen again: it looks anew, and the buttons follow that look.
  runtime.probe = async () => UP;
  await controller.begin();
  assert.deepEqual([controller.snapshot.state, buttons(controller.snapshot)], ["running", [false, true]]);
});

test("a start that was under way when the fleet was left is not heard afterwards", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  await controller.start();
  assert.equal(controller.snapshot.state, "starting");
  controller.end();
  runtime.exit({ code: 1, signal: null });
  await settle();
  assert.deepEqual(brief(controller.snapshot), ["stopped", ""]);
  // Chosen again later: that old start is neither still waited for nor shown as a failure.
  const again = await controller.begin();
  assert.deepEqual([brief(again), buttons(again)], [["stopped", ""], [true, false]]);
});

test("what a look proved is told apart from what is shown: looks that keep changing their reason still count as lost proofs", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  const first = await controller.refresh();
  assert.deepEqual([first.state, first.proven, first.lostProofs], ["running", true, 0]);
  // "Cannot confirm", then "another program", and so on: no two in a row agree, so the window keeps saying running.
  const seen: Array<[string, boolean, number]> = [];
  for (let i = 0; i < 6; i += 1) {
    runtime.now = i % 2 === 0 ? UNKNOWN_ANSWERING : FOREIGN;
    const now = await controller.refresh();
    seen.push([now.state, now.proven, now.lostProofs]);
  }
  assert.deepEqual(seen, [["running", false, 1], ["running", false, 2], ["running", false, 3], ["running", false, 4], ["running", false, 5], ["running", false, 6]]);
  // One good look and it is proven again, counted from nothing.
  runtime.now = UP;
  const again = await controller.refresh();
  assert.deepEqual([again.state, again.proven, again.lostProofs], ["running", true, 0]);
  // A fleet that is being stopped is not proven, even while it still answers.
  await controller.stop();
  assert.deepEqual([controller.snapshot.state, controller.snapshot.proven], ["stopping", false]);
});

test("a Start that a silent lock holder outlives unchanged: the failed start is said, and Start is offered again", async () => {
  const silentHolder: DaemonProbe = { answering: false, startupComplete: false, fleet: { kind: "candidate", pid: 4242, generation: "a1" }, listenerIsFleet: null };
  const offeredStart = async (): Promise<ReturnType<typeof setup>> => {
    const made = setup();
    made.runtime.tellsLeftovers = false;
    made.runtime.now = silentHolder;
    await made.controller.refresh();
    made.clock.t = 1000;
    assert.equal((await made.controller.refresh()).canStart, true);
    await made.controller.start();
    assert.deepEqual([made.runtime.starts, made.controller.snapshot.state], [1, "starting"]);
    return made;
  };
  // The start command ends with an error and the same holder is still there, silent: that holder is no sign of the
  // fleet that was asked for, so the failure is not hidden behind it.
  const failed = await offeredStart();
  failed.runtime.exit({ code: 1, signal: null });
  await settle();
  const after = await failed.controller.refresh();
  assert.deepEqual([after.state, buttons(after)], ["failed", [true, false]]);
  assert.match(after.detail, /did not start/);
  failed.clock.t = 100_000;            // and it stays so, however long
  assert.deepEqual([(await failed.controller.refresh()).state, buttons(failed.controller.snapshot)], ["failed", [true, false]]);

  // The start command ends cleanly and nothing changes: the allowance runs out, counted from the press.
  const silent = await offeredStart();
  silent.runtime.exit({ code: 0, signal: null });
  await settle();
  silent.clock.t = 1900;
  assert.equal((await silent.controller.refresh()).state, "starting");
  silent.clock.t = 2001;
  const timedOut = await silent.controller.refresh();
  assert.deepEqual([timedOut.state, buttons(timedOut)], ["failed", [true, false]]);
  assert.match(timedOut.detail, /did not answer/);

  // A holder that changed, or one that answers, is news: it is a fleet starting, as before.
  const changed = await offeredStart();
  changed.runtime.now = { ...silentHolder, fleet: { kind: "candidate", pid: 5151, generation: "b2" } };
  changed.runtime.exit({ code: 1, signal: null });
  await settle();
  assert.deepEqual([(await changed.controller.refresh()).state, buttons(changed.controller.snapshot)], ["starting", [false, false]]);
});

test("a Start that is still under way when the fleet is left and chosen again does not reach the new one", async () => {
  const { runtime, controller } = setup();
  await controller.begin();
  // Start A hangs in the runtime (the launcher is slow to answer).
  let failA: (err: Error) => void = () => { /* set below */ };
  let wantedA: (() => boolean) | undefined;
  runtime.start = stillWanted => { runtime.starts += 1; wantedA = stillWanted; return new Promise((_resolve, reject) => { failA = reject; }); };
  const a = controller.start();
  await settle();
  assert.deepEqual([controller.snapshot.state, wantedA?.()], ["starting", true]);
  // The person chooses another fleet and comes back: from here on A is not wanted, and the runtime is told so.
  controller.end();
  assert.equal(wantedA?.(), false, "asked right before the process would be started, the runtime hears no");
  await controller.begin();
  runtime.start = async () => { runtime.starts += 1; return { exited: new Promise(() => { /* B keeps running */ }) }; };
  await controller.start();
  assert.deepEqual([runtime.starts, controller.snapshot.state, buttons(controller.snapshot)], [2, "starting", [false, false]]);
  // Now A fails, late. B is still starting: not failed, and Start is not offered again.
  failA(new RuntimeError("The start command could not be run"));
  await a;
  await settle();
  assert.deepEqual([brief(controller.snapshot), buttons(controller.snapshot)], [["starting", ""], [false, false]]);

  // The same when A comes back with a process after all, and that process then ends badly.
  const second = setup();
  await second.controller.begin();
  let giveA: (handle: StartHandle) => void = () => { /* set below */ };
  second.runtime.start = () => new Promise(resolve => { giveA = resolve; });
  const late = second.controller.start();
  await settle();
  second.controller.end();
  await second.controller.begin();
  let endA: (result: { code: number | null; signal: string | null }) => void = () => { /* set below */ };
  giveA({ exited: new Promise(resolve => { endA = resolve; }) });
  await late;
  endA({ code: 1, signal: null });
  await settle();
  assert.deepEqual([brief(await second.controller.refresh()), buttons(second.controller.snapshot)], [["stopped", ""], [true, false]]);
});

test("a Stop that is still under way when the fleet is left sends nothing afterwards, and its late result is not shown", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  await controller.begin();
  let finish: (outcome: CommandOutcome) => void = () => { /* set below */ };
  let wanted: (() => boolean) | undefined;
  // As the real runtime does: it takes its last look, and asks "still wanted?" right before it sends the command.
  runtime.stop = (generation, stillWanted) => { wanted = stillWanted; return new Promise(resolve => { finish = outcome => { if (stillWanted?.() !== false) runtime.stops.push(generation); resolve(outcome); }; }); };
  const stopping = controller.stop();
  await settle();
  assert.deepEqual([controller.snapshot.state, wanted?.()], ["stopping", true]);
  controller.end();                          // WSL is chosen while the stop is paused in its last look
  assert.equal(wanted?.(), false);
  await controller.begin();                  // and Windows again: the fleet is still up
  assert.equal(controller.snapshot.state, "running");
  finish({ ok: false, message: "The stop command failed" });
  await stopping;
  await settle();
  assert.deepEqual(runtime.stops, [], "no stop command went out after the choice changed");
  assert.deepEqual([brief(controller.snapshot), buttons(controller.snapshot)], [["running", ""], [false, true]], "and its late failure is not shown for the fleet as it is now");
});

test("a change in what was proven is news, also while the shown state stays the same", async () => {
  const { runtime, controller } = setup();
  const heard: Array<[string, boolean]> = [];
  controller.subscribe(snapshot => heard.push([snapshot.state, snapshot.proven]));
  runtime.now = UP;
  await controller.refresh();
  // One look in which the fleet's process is there and something answers, but who listens cannot be told: still
  // shown as running, Stop still offered, nothing else changes. Only the proof is gone, and that alone must be heard.
  runtime.now = NO_WAY;
  const unproven = await controller.refresh();
  assert.deepEqual([unproven.state, unproven.detail, buttons(unproven), unproven.proven], ["running", "", [false, true], false]);
  runtime.now = UP;
  await controller.refresh();
  assert.deepEqual(heard, [["running", true], ["running", false], ["running", true]]);
});

test("chosen again right after it was left, with a look from before still under way: begin() takes a look of its own", async () => {
  const { runtime, controller } = setup();
  runtime.now = UP;
  await controller.begin();
  let answerOld: (probe: DaemonProbe) => void = () => { /* set below */ };
  runtime.probe = () => new Promise(resolve => { answerOld = resolve; });
  const old = controller.refresh();          // this look hangs
  controller.end();
  // The fleet was stopped meanwhile. A new look answers at once; the old one is still hanging.
  runtime.probe = async () => DOWN;
  const again = await Promise.race([controller.begin(), settle().then(() => null)]);
  assert.ok(again !== null, "begin() did not wait for the look that was dropped");
  assert.deepEqual([again.state, buttons(again)], ["stopped", [true, false]], "Start is offered from this look, not withheld until the next timed one");
  // The old look comes back at last and changes nothing, and the next look is a new one again.
  answerOld(UP);
  await old;
  assert.deepEqual([controller.snapshot.state, buttons(controller.snapshot)], ["stopped", [true, false]]);
  runtime.probe = async () => UP;
  assert.equal((await controller.refresh()).state, "running");
});

test("a Start or a Stop that waits in its own first look when the fleet is left does nothing afterwards, whatever is there by then", async () => {
  const OTHER: DaemonProbe = { answering: true, startupComplete: true, fleet: verified(true, "b2".repeat(16)), listenerIsFleet: true };
  // Stop: the fleet is up; the look Stop takes first hangs.
  const stopped = setup();
  stopped.runtime.now = UP;
  await stopped.controller.begin();
  let answer: (probe: DaemonProbe) => void = () => { /* set below */ };
  stopped.runtime.probe = () => new Promise(resolve => { answer = resolve; });
  const stopping = stopped.controller.stop();
  await settle();
  stopped.controller.end();
  stopped.runtime.probe = async () => OTHER;         // chosen again: another fleet, verified
  await stopped.controller.begin();
  assert.deepEqual([stopped.controller.snapshot.state, buttons(stopped.controller.snapshot)], ["running", [false, true]]);
  answer(UP);                                        // the old look comes back
  await stopping;
  await settle();
  assert.deepEqual(stopped.runtime.stops, [], "the other fleet was not stopped");
  assert.equal(stopped.controller.snapshot.state, "running");

  // Start: nothing is there; the look Start takes first hangs.
  const started = setup();
  await started.controller.begin();
  started.runtime.probe = () => new Promise(resolve => { answer = resolve; });
  const starting = started.controller.start();
  await settle();
  started.controller.end();
  started.runtime.probe = async () => DOWN;
  await started.controller.begin();
  assert.equal(started.controller.snapshot.canStart, true, "a Start would be allowed again: but nobody pressed it");
  answer(DOWN);
  await starting;
  await settle();
  assert.deepEqual([started.runtime.starts, started.controller.snapshot.state], [0, "stopped"]);
});
