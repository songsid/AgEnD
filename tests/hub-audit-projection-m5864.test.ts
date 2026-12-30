/** M-5864: what may leave the Hub for the audit record: listed actions and words, the Hub's own ids, codes. Never text. */
import Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { HUB_PENDING_EVENTS } from "../src/hub/audit/pending.js";
import { HUB_REMOVAL_ACTIONS } from "../src/hub/audit/removals.js";
import { HubAuditPeople } from "../src/hub/audit/recorder/people.js";
import { auditClassOf, auditCodeOf, projectChainRow, projectPendingRow, REASON_WORDS, type ChainRow, type DroppedField, type PendingRow } from "../src/hub/audit/recorder/projection.js";
import { isAuditEvent } from "../src/hub/audit/recorder/protocol.js";

const KEY = Buffer.alloc(32, 7), SECRET = "SECRET typed by somebody", ID = "0000000a-0000-4000-8000-00000000000a", ANNA = "corp/00000001-0000-4000-8000-000000000001";
const people = new HubAuditPeople(new Database(":memory:")), codes = { person: (id: string) => people.code(id), of: auditCodeOf(KEY) };
const chain = (over: Partial<ChainRow> = {}): ChainRow => ({ sequence: 1, id: randomUUID(), at: 5, request_id: "request-1", actor: JSON.stringify({ kind: "local-host" }), action: "grant.created", result: "completed",
  message_id: null, room_id: null, fleet_id: null, exposure_id: null, owner_at_event: null, grant_id: null, reason_code: null, ...over });
const waiting = (over: Partial<PendingRow> = {}): PendingRow => ({ sequence: 1, id: randomUUID(), at: 5, action: "session.expired", reason: "idle-limit", channel: "schedule", actor_kind: "system", actor_id: null,
  target_kind: "session", target_id: null, target_person: ANNA, affected: 1, ...over });
function look(row: ChainRow | PendingRow) {
  const dropped: DroppedField[] = [], drop = (f: DroppedField) => { dropped.push(f); };
  const event = "request_id" in row ? projectChainRow(row, codes, drop) : projectPendingRow(row, codes, drop);
  expect(isAuditEvent(event)).toBe(true);
  return { event, dropped };
}

describe("every action the Hub records", () => {
  const files = readdirSync(join(import.meta.dirname, "..", "src", "hub"), { recursive: true, encoding: "utf8" }).filter(name => name.endsWith(".ts") && !name.includes("recorder"));
  const named = new Set<string>();
  const NAME = /["`]([a-z][a-z-]*\.(?:[a-z][a-z.-]*|\$\{))/g;
  /** The helpers that take an action's name as an argument. */
  const HELPER = /\b(?:audit|audited|auditRequired|auditHubRemoval|change|endOwned|note|noteHubAuditGap|record|recordHubEnding|recordRead|refusedPress)\(/g;
  const helped = new Set<string>();
  for (const name of files) {
    const text = readFileSync(join(import.meta.dirname, "..", "src", "hub", name), "utf8");
    for (const line of text.split("\n")) if (/\baction:/.test(line)) for (const m of line.slice(line.indexOf("action:")).matchAll(NAME)) named.add(m[1]!);
    if (name.startsWith("execution")) continue;   // its events have a `kind` and a table of their own
    for (const call of text.matchAll(HELPER)) {
      let depth = 0, end = call.index + call[0].length - 1;
      do { if (text[end] === "(") depth++; else if (text[end] === ")") depth--; end++; } while (depth && end < text.length);
      for (const m of text.slice(call.index, end).matchAll(NAME)) { named.add(m[1]!); helped.add(m[1]!); }
    }
  }
  it("is also read where a helper gets its name", () => {
    for (const action of ["people-index.enabled", "people-index.disabled", "people-index.refresh-requested", "role.changed", "exposure.published", "audit.read", "pairing.owner-cancelled"]) expect(helped).toContain(action);
  });
  it("has a class, so a new one can't slip in unnoticed", () => {
    expect(named.size).toBeGreaterThan(200);
    expect([...named, ...HUB_REMOVAL_ACTIONS, ...Object.keys(HUB_PENDING_EVENTS)].filter(action => auditClassOf(action) === null)).toEqual([]);
  });
  it("has every reason of the waiting events in the list", () => {
    expect(Object.values(HUB_PENDING_EVENTS).flatMap(spec => [...spec.reasons]).filter(reason => !REASON_WORDS.has(reason))).toEqual([]);
  });
  it("is kept as an administrator's when nobody has listed it, without its text, and counted", () => {
    expect(look(chain({ action: "brand-new.thing" }))).toMatchObject({ event: { action: "brand-new.thing", class: "admin" }, dropped: ["action"] });
    expect(look(chain({ action: SECRET }))).toMatchObject({ event: { action: "unlisted", class: "admin" }, dropped: ["action"] });
  });
});

describe("what never leaves", () => {
  it("text in any column", () => {
    for (const column of ["request_id", "actor", "action", "result", "message_id", "room_id", "fleet_id", "exposure_id", "owner_at_event", "grant_id", "reason_code"] as const)
      expect(JSON.stringify(look(chain({ [column]: SECRET })).event)).not.toMatch(/SECRET|typed|somebody/);
    for (const column of ["action", "reason", "channel", "actor_kind", "actor_id", "target_kind", "target_id", "target_person"] as const)
      expect(JSON.stringify(look(waiting({ [column]: SECRET, ...(column === "actor_id" ? { actor_kind: "person" } : {}) })).event)).not.toMatch(/SECRET|typed|somebody/);
  });
  it("a person: the same one always has the same code, and only this Hub's list knows whose it is", () => {
    const one = look(chain({ actor: JSON.stringify({ kind: "person", person: { realm: "corp", objectId: ANNA.slice(5) } }), owner_at_event: ANNA })).event, two = look(waiting()).event;
    expect(one).toMatchObject({ actorKind: "person", targetKind: "person", target: one.actor }); expect(two.target).toBe(one.actor);
    expect(JSON.stringify([one, two])).not.toContain(ANNA.slice(5));
  });
  it("the label a host's link was given", () => {
    const { event, dropped } = look(chain({ actor: JSON.stringify({ kind: "local-host", who: "Anna's laptop", linkId: ID }) }));
    expect(event).toMatchObject({ actorKind: "local-host", actor: null }); expect(dropped).toEqual([]); expect(JSON.stringify(event)).not.toMatch(/Anna|laptop/);
  });
  it("a request's or message's own id: only a code of it, the same for the same id", () => {
    const [a, b, c] = [look(chain({ message_id: ID })), look(chain({ message_id: ID })), look(chain({ message_id: randomUUID(), request_id: "-" }))].map(x => x!.event);
    expect(a!.flow).toBe(b!.flow); expect(a!.operation).toBe(b!.operation); expect(c!.flow).not.toBe(a!.flow); expect(c!.operation).toBeNull();
    expect(JSON.stringify(a)).not.toContain(ID); expect(auditCodeOf(Buffer.alloc(32, 8))("flow", ID)).not.toBe(a!.flow);
  });
  it.each([
    ["file.read", "question:120:text/plain:abc", { reason: "question", target: null }, []], ["file.read", "secret name:1:x:y", { reason: "other" }, ["reason"]],
    ["hub.update.start", "2.5.0->2.5.1", { reason: null }, []], ["role.changed", "ab".repeat(32), { reason: null }, []], ["session.limits-updated", "absolute:60,idle:5", { reason: null }, []],
    ["device.removed", ID, { reason: null, targetKind: "device", target: ID }, []], ["device.removed", SECRET, { target: null }, ["id"]], ["people-index.refresh-requested", "manual", { reason: "manual", class: "admin" }, []], ["people-index.disabled", "off", { reason: "off" }, []],
    ["person.eligibility-changed", `active-to-disabled:${ANNA}`, { reason: "active-to-disabled", targetKind: "person" }, []], ["audit.gap", "session.expired:3:1:2", { reason: null }, []],
  ] as const)("%s keeps only the listed part of its reason (%s)", (action, reason_code, expected, lost) => {
    const { event, dropped } = look(chain({ action, reason_code }));
    expect(event).toMatchObject(expected); expect(dropped).toEqual(lost);
  });
});
