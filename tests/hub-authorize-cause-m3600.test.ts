/**
 * M-3600: a member's authorize refused "unavailable" with no cause on record (11-24, twice on one Fleet) and the question
 * waited a link round-trip. The Hub now logs which step could not answer (stage + code, no names or directory text) and
 * retries a transient step once; a real refusal is never retried. Actual Hub HTTP/SQLite with an inert member link.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubExposure, HubQuestion } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let r: Rig | undefined;
afterEach(async () => { await r?.close(); r = undefined; vi.restoreAllMocks(); });

async function world() {
  r = await s3bRig();
  const logs: Array<{ level: string; message: string; meta?: Record<string, unknown> }> = [];
  (r.httpDeps as any).log = (level: string, message: string, meta?: Record<string, unknown>) => { logs.push({ level, message, meta }); };
  await r.restartHttp();
  const owner = r.addPerson("olivia", "Olivia"), asker = r.addPerson("alex", "Alex");
  const o = await r.signIn("olivia"), a = await r.signIn("alex");
  const fleetId = randomUUID(), link = r.link(fleetId, owner, 1, []);
  const e: HubExposure = { id: randomUUID(), fleetId, owner, displayName: "Desk", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [e] }, link) as never, link);
  const g = await r.call(o, "POST", "/hub/v1/grants", { exposureId: e.id, exposureRevision: 1, login: "alex", days: 7 });
  const room = (await r.call(a, "POST", "/hub/v1/rooms", { exposureId: e.id, grantId: g.json.grant.id })).json.room.id;
  await r.http.receive(r.frame("reconcile", { afterReceiptSequence: 0, messages: [] }, link) as never, link);
  expect((await r.call(a, "POST", `/hub/v1/rooms/${room}/messages`, { idempotencyKey: randomUUID(), text: "Q?" })).status).toBe(200);
  await vi.waitFor(() => expect(r!.sent.some(s => s.frame.type === "question")).toBe(true));
  const messageId = (r.sent.find(s => s.frame.type === "question")!.frame.payload as HubQuestion).identity.messageId;
  const admit = async (operationId = randomUUID()) => ((await r!.http.receive(r!.frame("authorize.request", { messageId, operationId, exposureRevision: 1, phase: "admit" }, link) as never, link)) as any).payload;
  const original = r.directory.checkEligibility.bind(r.directory);
  /**
   * The directory read for `who` fails `times` times, then answers normally. As the real LDAP directory does, a failure is
   * its `{ eligible: false, reason: "unavailable" }` reply; `how` may instead throw (an error, or a bare null).
   */
  const failFor = (who: typeof asker, times: number, how: Array<"reply" | "throw" | "null"> = ["reply"]) => {
    let n = 0;
    // M-4143: an eligible person's answer is kept, so the Hub reads the directory only for someone it holds no answer for.
    r!.db.prepare("UPDATE hub_people SET status='unknown' WHERE person=?").run(personKeyString(who));
    vi.spyOn(r!.directory, "checkEligibility").mockImplementation(async key => {
      if (personKeyString(key) === personKeyString(who) && n < times) {
        const mode = how[Math.min(n++, how.length - 1)];
        if (mode === "throw") throw new Error("ldap timeout");
        if (mode === "null") throw null;
        return { eligible: false, reason: "unavailable" } as never;
      }
      return original(key);
    });
  };
  const leases = () => (r!.db.prepare("SELECT COUNT(*) n FROM hub_leases").get() as { n: number }).n;
  const said = (message: string) => logs.filter(l => l.message === message).map(l => l.meta);
  return { owner, asker, admit, failFor, said, logs, leases, a, room, messageId, link, e };
}

describe("M-3600 authorize refusals", () => {
  it("one directory read that cannot answer (its unavailable reply) is retried once and the admit goes through, with the cause logged", async () => {
    const w = await world(); w.failFor(w.asker, 1);
    const out = await w.admit();
    expect(out.ok).toBe(true);
    expect(w.said("Hub authorize retrying after a transient refusal")).toEqual([expect.objectContaining({ phase: "admit", stage: "asker-directory", code: "unavailable", attempt: 1 })]);
    expect(w.said("Hub authorize refused")).toEqual([]);
  });
  it("a directory that throws is treated the same way", async () => {
    const w = await world(); w.failFor(w.asker, 1, ["throw"]);
    expect((await w.admit()).ok).toBe(true);
    expect(w.said("Hub authorize retrying after a transient refusal")).toEqual([expect.objectContaining({ stage: "asker-directory", code: "Error" })]);
  });
  it("a retry that rejects with a bare null is still a refusal, and no lease is written", async () => {
    const w = await world(); w.failFor(w.asker, 2, ["reply", "null"]);
    expect(await w.admit()).toEqual({ ok: false, reasonCode: "unavailable" });
    expect(w.leases()).toBe(0);
    expect(w.said("Hub authorize refused")).toEqual([expect.objectContaining({ stage: "asker-directory", code: "object", attempt: 2 })]);
  });
  it("still failing after the one retry: refused unavailable, and the log names the step that failed", async () => {
    const w = await world(); w.failFor(w.owner, 2);
    expect(await w.admit()).toEqual({ ok: false, reasonCode: "unavailable" });
    expect(w.said("Hub authorize refused")).toEqual([expect.objectContaining({ phase: "admit", stage: "owner-directory", code: "unavailable", attempt: 2 })]);
    expect(w.leases()).toBe(0);
    expect(r!.audits.filter(x => x.action === "authorize.admit" && x.result === "denied").map(x => x.reasonCode)).toEqual(["unavailable"]);
  });
  it("a real refusal (the asker no longer eligible) is not retried and not logged as a failure", async () => {
    const w = await world();
    r!.setEligible("alex", false); await r!.refreshPerson("alex");
    const before = r!.directoryCalls;
    expect(await w.admit()).toEqual({ ok: false, reasonCode: "revoked" });
    expect(r!.directoryCalls - before).toBe(0);              // M-4143: the Hub's kept answer, no directory read
    expect(w.said("Hub authorize retrying after a transient refusal")).toEqual([]);
    expect(w.said("Hub authorize refused")).toEqual([]);
  });
  it("the log carries no names, logins or directory text", async () => {
    const w = await world(); w.failFor(w.asker, 2, ["throw"]);
    await w.admit();
    const text = JSON.stringify(w.logs);
    for (const s of ["alex", "Alex", "olivia", "ldap timeout", personKeyString(w.asker)]) expect(text).not.toContain(s);
  });
});


it("M3935 accepts a repeated admit for the same operation on the unchanged Hub binding", async () => {
  const w=await world(),operationId=randomUUID();
  const first=await w.admit(operationId),second=await w.admit(operationId);
  expect(first.ok).toBe(true);expect(second.ok).toBe(true);
  expect(first.lease.operationId).toBe(operationId);expect(second.lease.operationId).toBe(operationId);
  expect(second.lease.operationDigest).toBe(first.lease.operationDigest);
  expect(w.leases()).toBe(2); // independently checked decisions; neither admission performed local input
});


it.each(["failed","rejected"] as const)("M3935 question-local %s is visible to its asker while the agent stays online",async stage=>{
  const w=await world();
  const row=r!.db.prepare("SELECT content_digest FROM hub_messages WHERE id=?").get(w.messageId) as {content_digest:string};
  await r!.http.receive(r!.frame("receipt",{messageId:w.messageId,contentDigest:row.content_digest,stage,sequence:1,at:Date.now()},w.link) as never,w.link);
  const page=await r!.call(w.a,"GET",`/hub/v1/rooms/${w.room}/messages`);
  expect(page.json.entries.find((x:any)=>x.receipt.messageId===w.messageId).receipt.stage).toBe(stage);
  const list=await r!.call(w.a,"GET","/hub/v1/rooms?v=2");
  expect(list.json.rooms.find((x:any)=>x.id===w.room).agent.presence).toBe("idle");
  expect((await r!.call(w.a,"GET",`/hub/v1/rooms/${w.room}`)).json.room.agent.presence).toBe("idle");
});
