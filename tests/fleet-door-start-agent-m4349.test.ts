/**
 * M-4349 (#5072): the Fleet door's start_agent. One operation starts at most one agent and queues at most one first
 * task, across retries and crashes (design docs/design/5072-door-start-agent.md §5 and §9).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import { FleetDoorOperationStore, FLEET_DOOR_OPERATIONS_PER_TOKEN } from "../src/fleet-door-operations.js";
import {
  FleetDoorStartAgent, HandoffError, doorCreateToolSet, HANDOFF_BUSY, HANDOFF_MISMATCH, HANDOFF_TOKEN_FULL, STARTED_TASK_NOT_SENT, startAgentFirstTask, type StartAgentDeps,
} from "../src/fleet-door-start-agent.js";
import { answerMuseDoor, checkMuseDoorBinding, museDoorAuthority, museDoorToolsList } from "../src/muse-door.js";
import { MuseDoorTokens } from "../src/muse-door-tokens.js";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OWNER_APP_TOOLS } from "../src/connect/protocol.js";

const OP = "6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b", OP2 = "7a2e3d4c-5b6f-4a71-9b8c-0d1e2f3a4b5c";
const caller = { tokenId: "tok-1", person: "Han", via: { user: "Han (via Muse)", userId: "muse-door:tok-1", source: "muse-door" } };
const args = (over: Record<string, unknown> = {}) => ({ operation_id: OP, name: "Release notes", context: "Draft the 2.4 notes.", ...over });

let db: Database.Database;
let deliveries: Array<{ id: string; sourceKey: string; target: string; content: string }>;
let admitFails = false;

function makeStore(): FleetDoorOperationStore {
  return new FleetDoorOperationStore(db, task => {
    if (admitFails) throw new Error("disk full");
    const t = task as { sourceKey: string; targetInstance: string; payload: { content: string } };
    const found = deliveries.find(d => d.sourceKey === t.sourceKey);   // the outbox's INSERT OR IGNORE on source_key
    if (found) return { deliveryId: found.id };
    db.prepare("INSERT INTO fake_deliveries VALUES (?)").run(t.sourceKey);   // inside the settle's transaction
    const id = `d${deliveries.length + 1}`;
    deliveries.push({ id, sourceKey: t.sourceKey, target: t.targetInstance, content: t.payload.content });
    return { deliveryId: id };
  });
}

interface World {
  instances: Record<string, { working_directory?: string; description?: string; door_operation?: string }>;
  created: string[];
  authority: boolean;
  audits: string[];
  /** When set, create waits for this before it finishes. */
  hold: Promise<void> | null;
  createFails: string | null;
}
let world: World;
function deps(store: FleetDoorOperationStore, over: Partial<StartAgentDeps> = {}): StartAgentDeps {
  return {
    store,
    authority: () => world.authority,
    instances: () => world.instances,
    reservedId: id => id === "general",
    slug: name => name.toLowerCase().replace(/[^\p{L}\d-]/gu, "-").replace(/-+/g, "-").replace(/^-|-$/g, ""),
    workspaceFor: id => `/home/x/.agend/workspaces/${id}`,
    defaultToolSet: () => "worker",
    create: async (agent, spec, marker, current) => {
      if (world.hold) await world.hold;
      if (world.createFails) return { ok: false, reason: world.createFails };
      if (world.instances[agent]) return { ok: false, reason: "name_taken" };
      if (!current()) return { ok: false, reason: "authority_ended" };            // as handleCreate: asked again before the config write
      world.instances[agent] = { working_directory: `/home/x/.agend/workspaces/${agent}`, description: spec.description, door_operation: marker };
      world.created.push(agent);
      return { ok: true };
    },
    taskFor: (agent, c, operationId, context) => ({ operationId: `fleet-door:${c.tokenId}:${operationId}`, sourceKey: `fleet-door:${c.tokenId}:${operationId}`,
      sourceInstance: "agend-system", targetInstance: agent, kind: "fleet_door_task", payload: { content: startAgentFirstTask(c.person, context) } }),
    taskState: id => deliveries.some(d => d.id === id) ? "queued" : undefined,
    pump: () => {},
    audit: e => { world.audits.push(`${e.state} ${e.agent} ${e.reason}`.trim()); },
    ...over,
  };
}

beforeEach(() => {
  db = new Database(":memory:");
  db.exec("CREATE TABLE fake_deliveries (source_key TEXT PRIMARY KEY)");
  deliveries = []; admitFails = false;
  world = { instances: { general: { working_directory: "/g" } }, created: [], authority: true, audits: [], hold: null, createFails: null };
});
afterEach(() => db.close());

describe("start_agent: one operation, one agent, one first task", () => {
  it("starts the agent with the derived id and queues the first task with the handover header", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    const r = await s.start(caller, args(), () => true);
    expect(r).toMatchObject({ operation_id: OP, state: "started", agent: "release-notes", task: "queued" });
    expect(world.created).toEqual(["release-notes"]);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.target).toBe("release-notes");
    expect(deliveries[0]!.content).toBe("[Handed over from an AI App by Han. You are a new agent: this is not a continuation of that App's session.]\n\nDraft the 2.4 notes.");
    expect(world.instances["release-notes"]!.description).toBe("Started from an AI App by Han.");
    expect(world.audits).toEqual(["created release-notes"]);
  });
  it("a retry returns the same result and creates nothing", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    const first = await s.start(caller, args(), () => true);
    const again = await s.start(caller, args(), () => true);
    expect(again).toEqual(first);
    expect(world.created).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
  });
  it("the same operation_id with other arguments is refused", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    await s.start(caller, args(), () => true);
    await expect(s.start(caller, args({ context: "Something else." }), () => true)).rejects.toThrow(HANDOFF_MISMATCH);
    expect(world.created).toHaveLength(1);
  });
  it("another token's operation with the same id is its own handoff", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    await s.start(caller, args(), () => true);
    const other = await s.start({ ...caller, tokenId: "tok-2" }, args(), () => true);
    expect(other).toMatchObject({ state: "started", agent: "release-notes-2" });
  });
  it("reserves the id before the create: a second handoff with the same name gets the next id", async () => {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    let release!: () => void; world.hold = new Promise(r => { release = r; });
    const first = s.start(caller, args(), () => true);
    await Promise.resolve();
    expect(store.get("tok-1", OP)).toMatchObject({ state: "reserved", agent: "release-notes" });
    expect(deliveries).toHaveLength(0);                                       // no deliveries row before the settle
    const second = s.start({ ...caller, tokenId: "tok-2" }, args({ operation_id: OP2 }), () => true);
    release();
    expect((await first).agent).toBe("release-notes");
    expect((await second).agent).toBe("release-notes-2");
  });
  it("one handoff at a time per token: the same operation answers in_progress, another is refused", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    let release!: () => void; world.hold = new Promise(r => { release = r; });
    const first = s.start(caller, args(), () => true);
    await Promise.resolve();
    expect(await s.start(caller, args(), () => true)).toMatchObject({ state: "in_progress" });
    await expect(s.start(caller, args({ operation_id: OP2, name: "Other" }), () => true)).rejects.toThrow(HANDOFF_BUSY);
    release();
    expect((await first).state).toBe("started");
    expect((await s.start(caller, args({ operation_id: OP2, name: "Other" }), () => true)).state).toBe("started");
  });
  it("a mismatched retry is refused even while the operation is starting; an exact one is in_progress (#5089 review)", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    let release!: () => void; world.hold = new Promise(r => { release = r; });
    const first = s.start(caller, args(), () => true);
    await Promise.resolve();
    await expect(s.start(caller, args({ context: "changed" }), () => true)).rejects.toThrow(HANDOFF_MISMATCH);
    expect(await s.start(caller, args(), () => true)).toMatchObject({ state: "in_progress" });
    release();
    expect((await first).state).toBe("started");
  });
  it("authority ended while the create waits (before its config write): refused, no agent, nothing queued (#5089 review)", async () => {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    let allowed = true, release!: () => void; world.hold = new Promise(r => { release = r; });
    const pending = s.start(caller, args(), () => allowed);
    await Promise.resolve();
    allowed = false; release();
    expect(await pending).toMatchObject({ state: "refused" });
    expect(store.get("tok-1", OP)).toMatchObject({ state: "refused", reason: "authority_ended" });
    expect([world.created, deliveries.length]).toEqual([[], 0]);
  });
  it("authority lost after the create: the agent stays, its task is not queued", async () => {
    let allowed = true;
    const base = deps(makeStore());
    const s = new FleetDoorStartAgent({ ...base, create: async (a, spec, marker, current) => {
      const made = await base.create(a, spec, marker, current); allowed = false; return made; } });   // revoked right after the config write
    const r = await s.start(caller, args(), () => allowed);
    expect(r).toMatchObject({ state: "started", agent: "release-notes", task: "failed", message: STARTED_TASK_NOT_SENT });
    expect(world.created).toEqual(["release-notes"]);
    expect(deliveries).toHaveLength(0);
  });
  it("a failed create is a final refusal with nothing queued", async () => {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    world.createFails = "one_general: this fleet already has its General";
    const r = await s.start(caller, args(), () => true);
    expect(r.state).toBe("refused");
    expect(r.message).toMatch(/one_general/);
    expect(store.get("tok-1", OP)).toMatchObject({ state: "refused", task: null });
    world.createFails = null;
    expect((await s.start(caller, args(), () => true)).state).toBe("refused");   // final: a retry does not create
    expect(world.created).toHaveLength(0);
    expect(deliveries).toHaveLength(0);
  });
  it("the settle's state change and the admission commit together, or neither does", async () => {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    admitFails = true;
    expect((await s.start(caller, args(), () => true)).state).toBe("uncertain");
    expect(store.get("tok-1", OP)).toMatchObject({ state: "reserved" });
    expect(store.get("tok-1", OP)!.task).not.toBeNull();
    expect(db.prepare("SELECT COUNT(*) AS n FROM fake_deliveries").get()).toEqual({ n: 0 });
    admitFails = false;
    const r = await s.start(caller, args(), () => true);                       // the retry settles it; the agent exists
    expect(r).toMatchObject({ state: "started", task: "queued" });
    expect(world.created).toHaveLength(1);
    expect(deliveries).toHaveLength(1);
  });
  it("a settle run twice admits once, and the payload is cleared", () => {
    const store = makeStore();
    store.reserve({ tokenId: "t", operationId: OP, image: "i", create: { name: "A", description: "d", tool_set: "worker" }, person: "Han",
      pickAgent: () => ({ agent: "a", workspace: "/w/a", task: { sourceKey: "fleet-door:t:x", targetInstance: "a", payload: { content: "x" } } }) });
    const once = store.settleCreated("t", OP, true);
    const twice = store.settleCreated("t", OP, true);
    expect(twice).toEqual(once);
    expect(once.task).toBeNull();
    expect(deliveries).toHaveLength(1);
  });
  it("validates the arguments: a mention or a line break in the name, an oversize context", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    for (const name of ["@everyone", "a\nb", "<@123>", "!!!", "x".repeat(41)]) await expect(s.start(caller, args({ name }), () => true)).rejects.toThrow();
    await expect(s.start(caller, args({ context: "é".repeat(32_769) }), () => true)).rejects.toThrow(/65,536/);
    expect((await s.start(caller, args({ context: "é".repeat(32_768) }), () => true)).state).toBe("started");
    await expect(s.start(caller, args({ tool_set: "full" }), () => true)).rejects.toThrow();   // no tool_set argument (leader, M-4349)
  });
  it("never hands out General's name or an existing agent's id", async () => {
    const s = new FleetDoorStartAgent(deps(makeStore()));
    world.instances["notes"] = { working_directory: "/elsewhere" };
    expect((await s.start(caller, args({ name: "General" }), () => true)).agent).toBe("general-2");
    expect((await s.start(caller, args({ operation_id: OP2, name: "Notes" }), () => true)).agent).toBe("notes-2");
  });
  it("refuses before reserving when the call's authority has already ended", async () => {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    expect((await s.start(caller, args(), () => false)).state).toBe("refused");
    expect(store.get("tok-1", OP)).toBeUndefined();
  });
});

describe("start_agent: the startup reconcile (crash recovery)", () => {
  // A crash after the reserve: a new process over the same database.
  async function crashAfterReserve(): Promise<FleetDoorOperationStore> {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    world.hold = new Promise(() => {});                                       // the create never finishes: the process dies
    void s.start(caller, args(), () => true);
    await Promise.resolve();
    world.hold = null;
    return store;
  }
  it("the id doesn't exist: the create runs again, then one agent and one task", async () => {
    const store = await crashAfterReserve();
    await new FleetDoorStartAgent(deps(store)).reconcile();
    expect(world.created).toEqual(["release-notes"]);
    expect(deliveries).toHaveLength(1);
    expect(store.get("tok-1", OP)!.state).toBe("created");
    expect(world.audits).toEqual(["created (reconcile) release-notes"]);
  });
  it("the create had finished: settled as a success without a second create", async () => {
    const store = await crashAfterReserve();
    world.instances["release-notes"] = { working_directory: "/home/x/.agend/workspaces/release-notes", description: "Started from an AI App by Han.", door_operation: `tok-1:${OP}` };
    await new FleetDoorStartAgent(deps(store)).reconcile();
    expect(world.created).toEqual([]);
    expect(deliveries).toHaveLength(1);
    const again = await new FleetDoorStartAgent(deps(store)).start(caller, args(), () => true);
    expect(again).toMatchObject({ state: "started", task: "queued" });
    expect(deliveries).toHaveLength(1);
  });
  it("someone else took the id: refused name_taken, nothing queued", async () => {
    const store = await crashAfterReserve();
    world.instances["release-notes"] = { working_directory: "/somewhere/else" };
    await new FleetDoorStartAgent(deps(store)).reconcile();
    expect(store.get("tok-1", OP)).toMatchObject({ state: "refused", reason: "name_taken", task: null });
    expect(deliveries).toHaveLength(0);
  });
  it("a same-name replacement in the same folder with the same description is not ours: no task (#5089 review)", async () => {
    const store = await crashAfterReserve();
    world.instances["release-notes"] = { working_directory: "/home/x/.agend/workspaces/release-notes", description: "Started from an AI App by Han." };
    await new FleetDoorStartAgent(deps(store)).reconcile();
    expect(store.get("tok-1", OP)).toMatchObject({ state: "refused", reason: "name_taken" });
    expect(deliveries).toHaveLength(0);
  });
  it("another operation's agent under the id is not ours either", async () => {
    const store = await crashAfterReserve();
    world.instances["release-notes"] = { door_operation: `tok-2:${OP}` };
    await new FleetDoorStartAgent(deps(store)).reconcile();
    expect(store.get("tok-1", OP)!.reason).toBe("name_taken");
    expect(deliveries).toHaveLength(0);
  });
  it("authority gone before the restart, not yet created: refused, never created or queued", async () => {
    const store = await crashAfterReserve();
    world.authority = false;                                                  // token revoked, session ended, or owner no longer admin
    await new FleetDoorStartAgent(deps(store)).reconcile();
    expect(store.get("tok-1", OP)).toMatchObject({ state: "refused", reason: "authority_ended" });
    expect(world.created).toEqual([]);
    expect(deliveries).toHaveLength(0);
    expect(world.audits).toEqual(["refused (reconcile) release-notes authority_ended"]);
  });
  it("authority gone before the restart, already created: the agent stays, its task is not queued", async () => {
    const store = await crashAfterReserve();
    world.instances["release-notes"] = { working_directory: "/home/x/.agend/workspaces/release-notes", description: "Started from an AI App by Han.", door_operation: `tok-1:${OP}` };
    world.authority = false;
    await new FleetDoorStartAgent(deps(store)).reconcile();
    expect(store.get("tok-1", OP)).toMatchObject({ state: "created", deliveryId: null, reason: "authority_ended" });
    expect(deliveries).toHaveLength(0);
  });
  it("the reconcile rebuilds authority from each row's own token id", async () => {
    const store = await crashAfterReserve();
    const asked: string[] = [];
    await new FleetDoorStartAgent(deps(store, { authority: id => { asked.push(id); return true; } })).reconcile();
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked)).toEqual(new Set(["tok-1"]));
  });
});

// M-4371 (Fable, #5089 APPROVE): the reconcile through the real evaluator, as fleet-manager wires it
// (museDoorAuthority over MuseDoorTokens with checkMuseDoorBinding). The fake-authority tests above cannot see a revoked
// token that museDoorAuthority still lets through.
describe("start_agent: the reconcile with a real token and the real evaluator (M-4371)", () => {
  let dataDir: string;
  beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), "agend-4371-")); });
  afterEach(() => { rmSync(dataDir, { recursive: true, force: true }); });
  const realAuthority = (tokenId: string) => museDoorAuthority(new MuseDoorTokens(dataDir), tokenId,
    record => checkMuseDoorBinding(record, { isOwnerAdmin: () => true, isSessionLive: () => true })) !== null;
  async function reservedFor(tokenId: string): Promise<FleetDoorOperationStore> {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store, { authority: realAuthority }));
    world.hold = new Promise(() => {});                                       // the create never finishes: the process dies
    void s.start({ ...caller, tokenId }, args(), () => true);
    await Promise.resolve();
    world.hold = null;
    expect(store.get(tokenId, OP)!.state).toBe("reserved");
    return store;
  }
  it("a token revoked while its operation was reserved: refused authority_ended, no agent, no task admitted", async () => {
    const tokens = new MuseDoorTokens(dataDir);
    const { record } = tokens.create("Muse", "person:discord:42", "Han");
    const store = await reservedFor(record.id);
    expect(tokens.revoke(record.id)).toBe(true);
    await new FleetDoorStartAgent(deps(store, { authority: realAuthority })).reconcile();
    expect(store.get(record.id, OP)).toMatchObject({ state: "refused", reason: "authority_ended" });
    expect(world.created).toEqual([]);
    expect(deliveries).toHaveLength(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM fake_deliveries").get()).toEqual({ n: 0 });
  });
  it("the same token unrevoked: the reconcile creates the agent and admits its one task (the control)", async () => {
    const { record } = new MuseDoorTokens(dataDir).create("Muse", "person:discord:42", "Han");
    const store = await reservedFor(record.id);
    await new FleetDoorStartAgent(deps(store, { authority: realAuthority })).reconcile();
    expect(store.get(record.id, OP)!.state).toBe("created");
    expect(world.created).toEqual(["release-notes"]);
    expect(deliveries).toHaveLength(1);
  });
});

describe("a door-started agent's tool_set", () => {
  it("is the ordinary default, with a broad one capped to worker", () => {
    expect(doorCreateToolSet(undefined)).toBe("worker");
    expect(doorCreateToolSet("standard")).toBe("standard");
    expect(doorCreateToolSet("minimal")).toBe("minimal");
    for (const broad of ["full", "coordinator", "general", "bogus"]) expect(doorCreateToolSet(broad)).toBe("worker");
  });
  it("is what the create receives", async () => {
    const specs: string[] = [];
    const store = makeStore(), base = deps(store);
    const s = new FleetDoorStartAgent({ ...base, defaultToolSet: () => doorCreateToolSet("full"), create: async (a, spec, marker, current) => { specs.push(spec.tool_set); return base.create(a, spec, marker, current); } });
    await s.start(caller, args(), () => true);
    expect(specs).toEqual(["worker"]);
  });
});

describe("the operation record is the replay fence (#5089 review)", () => {
  it("a final row stays while its token can call: a late retry never starts a second agent, with its task present or gone", async () => {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    const first = await s.start(caller, args(), () => true);
    expect(store.prune(new Set(["tok-1"]))).toBe(0);
    expect(await s.start(caller, args(), () => true)).toEqual(first);                          // the delivery is still there
    deliveries.length = 0;                                                                    // the delivery row was pruned
    expect(await s.start(caller, args(), () => true)).toMatchObject({ state: "started", agent: "release-notes", task: "uncertain" });
    expect(world.created).toEqual(["release-notes"]);
  });
  it("the cap counts handoff requests, refused ones too: one start and the rest refused reach it (#5089 review)", async () => {
    const store = makeStore(), s = new FleetDoorStartAgent(deps(store));
    const first = await s.start(caller, args(), () => true);
    for (let i = 1; i < FLEET_DOOR_OPERATIONS_PER_TOKEN; i++) {
      store.reserve({ tokenId: "tok-1", operationId: `filler-${i}`, image: "i", create: { name: "A", description: "d", tool_set: "worker" }, person: "Han",
        pickAgent: () => ({ agent: `f-${i}`, workspace: "/w", task: {} }) });
      store.settleRefused("tok-1", `filler-${i}`, "x");
    }
    await expect(s.start(caller, args({ operation_id: OP2, name: "Another" }), () => true)).rejects.toThrow(HANDOFF_TOKEN_FULL);
    expect(HANDOFF_TOKEN_FULL).toContain(`limit of ${FLEET_DOOR_OPERATIONS_PER_TOKEN.toLocaleString("en-US")} handoff requests`);   // the copy states the real cap
    expect([world.created.length, store.reserved().length]).toEqual([1, 0]);                  // one start; the other 999 are refusals
    expect(await s.start(caller, args(), () => true)).toEqual(first);                       // the fence still answers
    expect(world.created).toEqual(["release-notes"]);
    expect((await s.start({ ...caller, tokenId: "tok-2" }, args({ operation_id: OP2, name: "Another" }), () => true)).state).toBe("started");
  });
  it("only a token that can no longer call loses its rows; reserved rows always stay", () => {
    const store = makeStore();
    const reserve = (token: string, op: string) => store.reserve({ tokenId: token, operationId: op, image: "i", create: { name: "A", description: "d", tool_set: "worker" }, person: "Han",
      pickAgent: () => ({ agent: `a-${token}-${op}`, workspace: "/w", task: {} }) });
    reserve("live", "1"); store.settleRefused("live", "1", "x");
    reserve("gone", "1"); store.settleRefused("gone", "1", "x");
    reserve("gone", "2");
    expect(store.prune(new Set(["live"]))).toBe(1);
    expect(store.get("live", "1")).toBeDefined();
    expect(store.get("gone", "1")).toBeUndefined();
    expect(store.get("gone", "2")!.state).toBe("reserved");
  });
});

describe("the door lists start_agent; the local owner-app control does not", () => {
  it("is listed only when the Fleet offers it, and never in the local control's tools", () => {
    expect(museDoorToolsList().map(t => t.name)).not.toContain("start_agent");
    const listed = museDoorToolsList({ startAgent: true }).find(t => t.name === "start_agent")!;
    expect(listed.description).toMatch(/default tools \(never more than worker\): tell the person/);
    expect(Object.keys((listed.inputSchema as { properties: object }).properties).sort()).toEqual(["backend", "context", "description", "name", "operation_id"]);
    expect(OWNER_APP_TOOLS.map(t => t.name)).not.toContain("start_agent");
  });
  it("a call goes to the Fleet's starter with the call's authority; a call without authority never reaches it", async () => {
    const record = { id: "tok-1" } as never, service = { current: () => true } as never;
    const seen: unknown[] = [];
    const startAgent = async (a: unknown, current: () => boolean) => { seen.push([a, current()]); return { state: "started" }; };
    const ok = await answerMuseDoor(service, { record, current: () => true, startAgent },
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_agent", arguments: { name: "x" } } }) as any;
    expect(JSON.parse(ok.result.content[0].text)).toEqual({ state: "started" });
    expect(seen).toEqual([[{ name: "x" }, true]]);
    const denied = await answerMuseDoor(service, { record, current: () => false, startAgent },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "start_agent", arguments: {} } }) as any;
    expect(denied.error.message).toMatch(/no longer allowed/);
    expect(seen).toHaveLength(1);
    const unoffered = await answerMuseDoor(service, { record, current: () => true },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "start_agent", arguments: {} } }) as any;
    expect(unoffered.error).toBeDefined();
    const noCheck = await answerMuseDoor(service, { record, startAgent } as never,     // a caller that forgets current fails closed
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "start_agent", arguments: {} } }) as any;
    expect(noCheck.error.message).toMatch(/no longer allowed/);
    expect(seen).toHaveLength(1);
  });
  it("a refused handoff's reason reaches the App; other failures stay generic", async () => {
    const record = { id: "tok-1" } as never, service = { current: () => true } as never;
    const call = async (err: Error) => (await answerMuseDoor(service, { record, current: () => true, startAgent: async () => { throw err; } },
      { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "start_agent", arguments: {} } }) as any).error.message;
    expect(await call(new HandoffError(HANDOFF_BUSY))).toBe(HANDOFF_BUSY);
    expect(await call(new Error("SQLITE_BUSY at /home/x/.agend/delivery-outbox.db"))).toBe("the call failed");
  });
});
