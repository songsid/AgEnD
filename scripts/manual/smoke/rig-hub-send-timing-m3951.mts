/**
 * M-3951: one 1:1 send on a real Hub service (SQLite, a synthetic directory, a scripted member link: no Fleet, agent or
 * live Hub), timed. The asker's event stream is open; the member link plays a Fleet's frames in a Fleet's order (admit,
 * delivered receipt, begin, working, consumed receipt, release-answer, answer, idle). Recorded: each send phase the Hub
 * times (AGEND_HUB_SEND_TIMING=1) and each event the asker's stream receives, in ms from the send.
 *   REPO=<checkout> OUT=<dir> [SENDS=3] AGEND_HUB_SEND_TIMING=1 npx tsx scripts/manual/smoke/rig-hub-send-timing-m3951.mts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
const repo = process.env.REPO!, out = process.env.OUT!, sends = Number(process.env.SENDS ?? "3");
if (!repo || !out || process.env.AGEND_HUB_SEND_TIMING !== "1") throw Error("REPO/OUT and AGEND_HUB_SEND_TIMING=1 required");
mkdirSync(out, { recursive: true });
const { s3bRig } = await import(repo + "/tests/helpers/hub-s3b-rig.ts");
const { messageContentDigest } = await import(repo + "/src/hub/identity.ts");
let t0 = performance.now();
const phases: { t: number; phase: string; ms: number; cpu?: number }[] = [];
// SEED=<n>: the real audit chain (realAudit) with n earlier records and n group-policy events, and HISTORY=<k> earlier
// questions in the room, as on a Hub that has been in use (agendhub01: 58,812 audit rows, 56,082 group events, 15/room).
const seed = Number(process.env.SEED ?? "0"), history = Number(process.env.HISTORY ?? "0");
const rig = await s3bRig({ ...(seed ? { realAudit: true } : {}), log: (_level: string, message: string, meta?: any) => {
  if (message === "Hub send phase timing") phases.push({ t: Math.round(performance.now() - t0), phase: meta.phase, ms: meta.durationMs, cpu: meta.threadCpuIntervalMs });
} });
const owner = rig.addPerson("owner", "Owner"); rig.addPerson("asker", "Asker");
const fleetId = randomUUID(), exposureId = randomUUID(), link = rig.link(fleetId, owner);
for (const feature of ["welcome-caps-v1", "room-ask-v1"]) (link.features as Set<string>).add(feature);
const frame = (type: string, payload: object) => rig.http.receive(rig.frame(type, payload, link) as never, link) as Promise<any>;
await frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] });
await frame("agent.state", { exposureId, state: "idle" });
if (seed) {
  const started = performance.now();
  rig.db.exec(`CREATE TABLE IF NOT EXISTS hub_group_events(id TEXT PRIMARY KEY REFERENCES hub_audit(id) ON DELETE CASCADE, body TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS hub_group_events_at ON hub_group_events(at);`);
  const event = rig.db.prepare("INSERT INTO hub_group_events VALUES(?,?,?)"), at = Date.now() - 86_400_000;
  rig.db.transaction(() => {
    for (let i = 0; i < seed; i++) {
      const id = randomUUID();
      rig.auditStore!.appendInTransaction({ id, sequence: 0, at: at + i, requestId: randomUUID(), actor: { kind: "member", fleetId }, action: "group-policy.ask",
        result: "allowed", policyVersion: 0, fleetId, exposureId, reasonCode: "a".repeat(64) } as never, rig.db);
      event.run(id, JSON.stringify({ kind: "asker", id: randomUUID(), revision: 1, generation: 1, policyRevision: 1, payload: { capability: "ask", outcome: "allow" } }), at + i);
    }
  })();
  console.error(`seeded ${seed} audit records + group events in ${Math.round(performance.now() - started)} ms`);
}
const o = await rig.signIn("owner"), a = await rig.signIn("asker");
const granted = await rig.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: "asker", days: 7 });
const roomId = (await rig.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: granted.json.grant.id })).json.room.id as string;
for (let i = 0; i < history; i++) await rig.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: `Earlier question ${i + 1}`, idempotencyKey: randomUUID() });
// The asker's stream: every event, timed.
const events: { t: number; type: string }[] = [];
const stop = new AbortController();
const response = await fetch(`${rig.base}/hub/v1/rooms/events`, { headers: { Cookie: a.cookie }, signal: stop.signal });
const reader = response.body!.getReader(), decoder = new TextDecoder();
void (async () => { let buf = ""; try { for (;;) { const { value, done } = await reader.read(); if (done) return; buf += decoder.decode(value, { stream: true });
  let i; while ((i = buf.indexOf("\n\n")) >= 0) { const block = buf.slice(0, i); buf = buf.slice(i + 2); const m = /^event: (.+)$/m.exec(block); if (m) events.push({ t: Math.round(performance.now() - t0), type: m[1] }); } } } catch { /* aborted */ } })();
const settle = () => new Promise((d) => setTimeout(d, 150));
await settle();
const runs: any[] = [];
for (let n = 0; n < sends; n++) {
  phases.length = 0; events.length = 0; t0 = performance.now();
  const text = `Example question ${n + 1}`, marks: Record<string, number> = {};
  const asked = await rig.call(a, "POST", `/hub/v1/rooms/${roomId}/messages`, { text, idempotencyKey: randomUUID() });
  marks.sendAnswered = Math.round(performance.now() - t0);
  const messageId = asked.json.id as string, digest = createHash("sha256").update(text).digest("hex");
  const step = async (name: string, f: () => Promise<unknown>) => { await f(); await settle(); marks[name] = Math.round(performance.now() - t0); };
  const authorize = (phase: string, extra: object = {}) => frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase, ...extra });
  await step("admit", () => authorize("admit"));
  await step("delivered", () => frame("receipt", { messageId, contentDigest: digest, stage: "delivered", sequence: n * 2 + 1, at: Date.now() }));
  await step("begin", () => authorize("begin"));
  await step("working", () => frame("agent.state", { exposureId, state: "working" }));
  await step("consumed", () => frame("receipt", { messageId, contentDigest: digest, stage: "consumed", sequence: n * 2 + 2, at: Date.now() }));
  await step("answer", async () => {
    const answerId = randomUUID(), answerText = `Example answer ${n + 1}`, contentDigest = messageContentDigest("answer", answerText, {});
    const lease = await authorize("release-answer", { answer: { answerId, contentDigest } });
    await frame("answer", { messageId, answerId, text: answerText, contentDigest, releaseLease: lease.payload.lease });
  });
  await step("idle", () => frame("agent.state", { exposureId, state: "idle" }));
  runs.push({ send: n + 1, marks, phases: [...phases], events: [...events],
    counts: { projections: phases.filter((p) => p.phase === "sse.project").length, events: events.length,
      byType: events.reduce((m: any, e) => ((m[e.type] = (m[e.type] ?? 0) + 1), m), {}) } });
}
stop.abort(); await rig.close();
const source = (await import("node:child_process")).execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
writeFileSync(join(out, "send-timing.json"), JSON.stringify({ source, runs }, null, 2));
for (const r of runs) console.log(JSON.stringify({ send: r.send, counts: r.counts, marks: r.marks,
  phaseMs: r.phases.reduce((m: any, p: any) => ((m[p.phase] = [...(m[p.phase] ?? []), p.ms]), m), {}) }));
