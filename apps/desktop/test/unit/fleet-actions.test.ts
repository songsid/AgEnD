import assert from "node:assert/strict";
import { test } from "node:test";
import { DaemonController } from "../../src/controller.js";
import type { CommandOutcome, DaemonProbe, DaemonRuntime, StartHandle } from "../../src/daemon-runtime.js";
import { fleetActions } from "../../src/fleet-actions.js";
import { Secret } from "../../src/secret.js";

const GEN = "a1".repeat(16);
const DOWN: DaemonProbe = { answering: false, startupComplete: false, fleet: { kind: "absent" }, listenerIsFleet: null };
const UP: DaemonProbe = { answering: true, startupComplete: true, fleet: { kind: "verified", pid: 77, generation: GEN, pidFile: true }, listenerIsFleet: true };
/** Another fleet on the same address and folder: another process, another lock record. Verified like the first. */
const OTHER_UP: DaemonProbe = { answering: true, startupComplete: true, fleet: { kind: "verified", pid: 88, generation: "b2".repeat(16), pidFile: true }, listenerIsFleet: true };
const settle = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/**
 * A runtime that behaves as the real one where it matters here: before a command goes out it waits (the launcher is
 * asked, the fleet is looked at once more), and it asks "still wanted?" immediately before the command. Each wait is
 * a gate the test opens when it says so.
 */
class SlowRuntime implements DaemonRuntime {
  readonly kind = "local" as const;
  readonly label = "/scratch/ag";
  readonly origin = "http://127.0.0.1:29411";
  readonly startLogPath = "/shell/logs/fleet-start.log";
  readonly tellsLeftovers = true;
  now: DaemonProbe = DOWN;
  /** The commands that really went out. */
  sent: string[] = [];
  gates: Array<() => void> = [];
  open(): void { this.gates.shift()?.(); }
  #wait(): Promise<void> { return new Promise(resolve => { this.gates.push(resolve); }); }
  /** While set, a look hangs until its gate is opened, and then says what was true when it was TAKEN, as a slow look does. */
  slowLooks = false;
  lookGates: Array<() => void> = [];
  async probe(): Promise<DaemonProbe> {
    const seen = this.now;
    if (this.slowLooks) await new Promise<void>(resolve => { this.lookGates.push(resolve); });
    return seen;
  }
  async start(stillWanted: () => boolean = () => true): Promise<StartHandle> {
    await this.#wait();
    if (!stillWanted()) throw new Error("no longer wanted");
    this.sent.push("fleet start");
    return { exited: new Promise(() => { /* it keeps running */ }) };
  }
  async stop(generation: string, stillWanted: () => boolean = () => true): Promise<CommandOutcome> {
    await this.#wait();
    if (!stillWanted()) return { ok: false, message: "no longer wanted" };
    this.sent.push(`fleet stop ${generation.slice(0, 2)}`);
    return { ok: true, message: "" };
  }
  async issueSigninCode(): Promise<Secret> { return new Secret("AAAA-BBBB"); }
  agents(): string[] { return ["scout"]; }
}

function shell(): { runtime: SlowRuntime; controller: DaemonController; actions: ReturnType<typeof fleetActions>; choice: { where: "windows" | "wsl" }; turnedOff: string[]; turnedOn: string[]; asked: { count: number; answer: (yes: boolean) => void }; askedOn: { count: number; answer: (yes: boolean) => void }; choose: (where: "windows" | "wsl") => Promise<void> } {
  const runtime = new SlowRuntime();
  const controller = new DaemonController(runtime, { now: () => 0, setTimer: () => 0, clearTimer: () => { /* nothing */ } });
  const choice = { where: "windows" as "windows" | "wsl" };
  const turnedOff: string[] = [], turnedOn: string[] = [];
  const asked = { count: 0, answer: (_yes: boolean): void => { /* set when the question is open */ } };
  const askedOn = { count: 0, answer: (_yes: boolean): void => { /* set when the question is open */ } };
  const actions = fleetActions({
    controller, chosen: () => choice.where === "windows",
    confirmStop: () => { asked.count += 1; return new Promise<boolean>(resolve => { asked.answer = resolve; }); },
    browsers: { known: () => [{ agent: "scout" }, { agent: "mapper" }], turnOff: agent => { turnedOff.push(agent); }, turnOn: agent => { turnedOn.push(agent); } },
    mayTurnOn: () => choice.where === "windows" && controller.snapshot.state === "running" && controller.snapshot.proven, agents: () => runtime.agents(),
    confirmBrowserOn: () => { askedOn.count += 1; return new Promise<boolean>(resolve => { askedOn.answer = resolve; }); },
  });
  /** What the app does when the first page's choice changes. */
  const choose = async (where: "windows" | "wsl"): Promise<void> => { choice.where = where; if (where === "windows") await controller.begin(); else actions.leave(); };
  return { runtime, controller, actions, choice, turnedOff, turnedOn, asked, askedOn, choose };
}

test("leaving the Windows choice lets go of its fleet: every browser off, and Start and Stop do nothing while another choice is active", async () => {
  const { runtime, controller, actions, turnedOff, asked, choose } = shell();
  runtime.now = UP;
  await choose("windows");
  assert.deepEqual([controller.snapshot.state, controller.snapshot.canStop], ["running", true]);
  await choose("wsl");
  assert.deepEqual(turnedOff, ["scout", "mapper"]);
  assert.deepEqual([controller.snapshot.state, controller.snapshot.canStart, controller.snapshot.canStop], ["stopped", false, false]);
  await actions.stop();
  await actions.start();
  assert.deepEqual([asked.count, runtime.sent, runtime.gates.length], [0, [], 0], "nobody was asked, nothing was sent, and the runtime was not even reached");

  // The actions ask the choice themselves, and do not rely on the controller having been let go of already: in the
  // instant in which the choice has changed and nothing else has happened yet, Stop asks nobody and Start starts nothing.
  const instant = shell();
  instant.runtime.now = UP;
  await instant.choose("windows");
  instant.choice.where = "wsl";
  await instant.actions.stop();
  assert.deepEqual([instant.asked.count, instant.runtime.sent, instant.runtime.gates.length], [0, [], 0]);
  instant.runtime.now = DOWN;
  await instant.controller.refresh();
  assert.equal(instant.controller.snapshot.canStart, true);
  await instant.actions.start();
  assert.deepEqual([instant.runtime.sent, instant.runtime.gates.length], [[], 0]);
});

test("the question before a Stop is still open when the choice changes: a yes afterwards stops nothing", async () => {
  const { runtime, actions, asked, choose } = shell();
  runtime.now = UP;
  await choose("windows");
  const stopping = actions.stop();
  await settle();
  assert.equal(asked.count, 1);
  await choose("wsl");
  asked.answer(true);
  await stopping;
  assert.deepEqual([runtime.sent, runtime.gates.length], [[], 0]);

  // The same in the instant in which only the choice has changed: the yes is not acted on.
  const instant = shell();
  instant.runtime.now = UP;
  await instant.choose("windows");
  const second = instant.actions.stop();
  await settle();
  instant.choice.where = "wsl";
  instant.asked.answer(true);
  await second;
  await settle();
  assert.deepEqual([instant.runtime.sent, instant.runtime.gates.length, instant.controller.snapshot.state], [[], 0, "running"], "the controller was not even asked to stop");
});

test("a confirmed Stop is paused in its last look when the choice changes: the stop command does not go out afterwards", async () => {
  const { runtime, controller, actions, asked, choose } = shell();
  runtime.now = UP;
  await choose("windows");
  const stopping = actions.stop();
  await settle();
  asked.answer(true);
  await settle();
  assert.deepEqual([controller.snapshot.state, runtime.gates.length], ["stopping", 1], "the stop is under way, and waits");
  await choose("wsl");
  runtime.open();                            // its last look is over: now it would send the command
  await stopping;
  assert.deepEqual(runtime.sent, []);
  // Windows again: the fleet is as it was, running, with no failure shown from the stop that was dropped.
  await choose("windows");
  assert.deepEqual([controller.snapshot.state, controller.snapshot.detail, controller.snapshot.canStop], ["running", "", true]);
});

test("a Start is under way when the choice changes and changes back: the old one starts nothing, and its end does not touch the new one", async () => {
  const { runtime, controller, actions, choose } = shell();
  await choose("windows");
  const first = actions.start();
  await settle();
  assert.deepEqual([controller.snapshot.state, runtime.gates.length], ["starting", 1]);
  await choose("wsl");
  await choose("windows");
  const second = actions.start();
  await settle();
  assert.equal(runtime.gates.length, 2, "both wait in the runtime");
  runtime.open();                            // the old one's wait ends first: it is no longer wanted
  await first;
  await settle();
  assert.deepEqual([runtime.sent, controller.snapshot.state, controller.snapshot.canStart], [[], "starting", false], "nothing was started by it, and the new start is not marked failed");
  runtime.open();                            // the new one goes through
  await second;
  assert.deepEqual(runtime.sent, ["fleet start"]);
  assert.equal(controller.snapshot.state, "starting");
});

// ── The waits BEFORE an action knows what it acts on. In each: the fleet is left, chosen again, and by then it is
// another fleet (or the same one in another state); then the old wait ends. Nothing may be sent, and nobody was asked
// about the fleet that is there now. ──

test("a Stop waits in its first look; the fleet is left and chosen again, and another fleet is verified: the old Stop stops nothing", async () => {
  const { runtime, controller, actions, asked, choose } = shell();
  runtime.now = UP;
  await choose("windows");
  runtime.slowLooks = true;                  // the look that the confirmed Stop takes first hangs
  const stopping = actions.stop();
  await settle();
  asked.answer(true);
  await settle();
  assert.deepEqual([asked.count, runtime.lookGates.length, runtime.gates.length], [1, 1, 0], "confirmed, and waiting in its first look");
  await choose("wsl");
  runtime.slowLooks = false;
  runtime.now = OTHER_UP;                    // another fleet is there when Windows is chosen again
  await choose("windows");
  assert.deepEqual([controller.snapshot.state, controller.snapshot.canStop], ["running", true], "the new fleet is verified, and Stop would be possible");
  runtime.lookGates.shift()?.();             // now the old look comes back
  await stopping;
  await settle();
  assert.deepEqual([runtime.sent, runtime.gates.length, asked.count], [[], 0, 1], "no stop command, the runtime was not even reached, and nobody was asked about the new fleet");
  assert.deepEqual([controller.snapshot.state, controller.snapshot.canStop], ["running", true]);
});

test("the yes to a Stop comes late; the fleet was left and chosen again meanwhile, and another fleet is verified: that yes stops nothing", async () => {
  const { runtime, controller, actions, asked, choose } = shell();
  runtime.now = UP;
  await choose("windows");
  const stopping = actions.stop();
  await settle();
  assert.equal(asked.count, 1);              // the question is open, about the first fleet
  await choose("wsl");
  runtime.now = OTHER_UP;
  await choose("windows");                   // the choice is "Windows" again: asking the choice alone would say yes
  asked.answer(true);
  await stopping;
  await settle();
  assert.deepEqual([runtime.sent, runtime.gates.length, controller.snapshot.state], [[], 0, "running"]);
});

test("a Start waits in its first look; the fleet is left and chosen again: the old Start starts nothing", async () => {
  const { runtime, controller, actions, choose } = shell();
  await choose("windows");                   // nothing is there: Start is offered
  assert.equal(controller.snapshot.canStart, true);
  runtime.slowLooks = true;
  const starting = actions.start();
  await settle();
  assert.deepEqual([runtime.lookGates.length, runtime.gates.length], [1, 0], "waiting in its first look");
  await choose("wsl");
  runtime.slowLooks = false;
  await choose("windows");                   // again nothing there, so a Start would be allowed: but nobody pressed it
  assert.equal(controller.snapshot.canStart, true);
  runtime.lookGates.shift()?.();
  await starting;
  await settle();
  assert.deepEqual([runtime.sent, runtime.gates.length, controller.snapshot.state], [[], 0, "stopped"]);
});

test("a confirmed Stop waits in the runtime's last look; the fleet is left, and another one is verified when it is chosen again: nothing is sent to either", async () => {
  const { runtime, controller, actions, asked, choose } = shell();
  runtime.now = UP;
  await choose("windows");
  const stopping = actions.stop();
  await settle();
  asked.answer(true);
  await settle();
  assert.equal(runtime.gates.length, 1);
  await choose("wsl");
  runtime.now = OTHER_UP;
  await choose("windows");
  runtime.open();
  await stopping;
  await settle();
  assert.deepEqual([runtime.sent, controller.snapshot.state, controller.snapshot.detail], [[], "running", ""]);
  // A Stop that is asked for the fleet that is there now is asked about anew, and goes to that fleet.
  const again = actions.stop();
  await settle();
  assert.equal(asked.count, 2);
  asked.answer(true);
  await settle();
  runtime.open();
  await again;
  assert.deepEqual(runtime.sent, ["fleet stop b2"]);
});

test("a browser's On: a yes that comes after the fleet was left turns nothing on, and a yes from before does not count for the next stay", async () => {
  const { runtime, actions, askedOn, turnedOn, choose } = shell();
  runtime.now = UP;
  await choose("windows");
  const first = actions.turnOn("scout");
  await settle();
  assert.equal(askedOn.count, 1);
  await choose("wsl");
  runtime.now = OTHER_UP;
  await choose("windows");
  askedOn.answer(true);                      // the late yes was about the fleet that was left
  await first;
  assert.deepEqual(turnedOn, []);
  // Asked anew, a yes turns it on; and it is not asked a second time in the same stay.
  const second = actions.turnOn("scout");
  await settle();
  assert.equal(askedOn.count, 2);
  askedOn.answer(true);
  await second;
  await actions.turnOn("scout");
  assert.deepEqual([turnedOn, askedOn.count], [["scout", "scout"], 2]);
  // Left and chosen again: the yes from the stay before is forgotten.
  await choose("wsl");
  await choose("windows");
  const third = actions.turnOn("scout");
  await settle();
  assert.equal(askedOn.count, 3);
  askedOn.answer(false);
  await third;
  assert.deepEqual(turnedOn, ["scout", "scout"]);
  // An agent that is not in the fleet, or a fleet that the latest look did not prove: nobody is even asked.
  await actions.turnOn("stranger");
  assert.equal(askedOn.count, 3);
});
