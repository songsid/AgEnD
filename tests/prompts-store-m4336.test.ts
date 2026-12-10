import Database from "better-sqlite3";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { durablePromptSchema, type DurablePromptKind } from "../src/prompts/durable-spec.js";
import { recoverPromptRows } from "../src/prompts/recovery.js";
import { PromptStore } from "../src/prompts/store.js";

const id = "a".repeat(32);
const actor = { platform: "telegram", userId: "42" } as const;
type OutcomeDeclaration = NonNullable<ReturnType<DurablePromptKind["outcomes"]["get"]>>;
const definition: DurablePromptKind = {
  ownerService: "test-owner",
  press: "requester",
  view: "same-as-press",
  restart: "resume",
  actions: new Set(["submit"]),
  displayFields: z.strictObject({ name: z.literal("Sample") }),
  title: ({ name }) => `Confirm ${name}`,
  outcomes: new Map<string, OutcomeDeclaration>([
    ["try-again", { state: "open", fields: z.object({}), line: () => "Try again." }],
    ["applied", { state: "done", fields: z.object({ count: z.number().int() }), line: ({ count }) => `Applied ${count}.` }],
  ]),
};
const create = {
  id,
  kind: "example",
  deadline: 1_000,
  place: { platform: "telegram", adapterId: "main", chatId: "-100", messageId: "5" },
  owner: { service: "test-owner", ref: "request-1" },
  display: { name: "Sample" },
} as const;
const kinds = new Map([["example", definition]]);

it("persists only the projected prompt fields and a declared outcome's safe fields", () => {
  const dir = mkdtempSync(join(tmpdir(), "agend-prompt-store-"));
  const path = join(dir, "prompts.db");
  const store = new PromptStore(path, kinds);
  const inspection = new Database(path, { readonly: true });
  try {
    expect(() => store.create({ ...create, display: { ...create.display, body: "private contents" } })).toThrow();
    const row = store.create(create);
    expect(durablePromptSchema.safeParse({ ...row, body: "private contents" }).success).toBe(false);
    const claim = store.claim(id, "submit", actor, 100);
    expect(claim.ok).toBe(true);
    if (!claim.ok) throw new Error("claim missing");
    expect(store.record(id, claim.claim.executionKey, {
      state: "done", code: "applied", fields: { count: 1, typed: "private contents" }, time: 101,
    })).toBe(true);
    const stored = inspection.prepare("SELECT row FROM prompts").pluck().get();
    expect(stored).toBe(JSON.stringify({ ...row, state: "done" }));
    const storedOutcome = inspection.prepare("SELECT outcome FROM prompt_attempts").pluck().get();
    expect(JSON.parse(storedOutcome as string)).toEqual({ state: "done", code: "applied", fields: { count: 1 }, time: 101 });
  } finally {
    inspection.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("persists a claim before returning, refuses a duplicate, and assigns a new key after an open outcome", () => {
  const store = new PromptStore(":memory:", kinds);
  try {
    store.create(create);
    const first = store.claim(id, "submit", actor, 100);
    expect(first).toEqual({
      ok: true, claim: { actor, action: "submit", attempt: 1, executionKey: `${id}:1`, time: 100 },
    });
    expect(store.latestClaim(id)).toMatchObject({ unsettled: true, claim: { executionKey: `${id}:1` } });
    expect(store.claim(id, "submit", actor, 101)).toEqual({ ok: false, reason: "busy" });
    expect(store.record(id, `${id}:1`, { state: "open", code: "try-again", fields: {}, time: 102 })).toBe(true);
    expect(store.claim(id, "submit", actor, 103)).toMatchObject({ ok: true, claim: { executionKey: `${id}:2` } });
    expect(store.record(id, `${id}:1`, { state: "open", code: "try-again", fields: {}, time: 104 })).toBe(false);
  } finally {
    store.close();
  }
});

it("reconciles a crash before expiry, expires an old open attempt, and re-arms only a verified live request", async () => {
  const dir = mkdtempSync(join(tmpdir(), "agend-prompt-restart-"));
  const path = join(dir, "prompts.db");
  const wasClaimed = "b".repeat(32);
  const triedWrong = "c".repeat(32);
  const stillLive = "d".repeat(32);
  const noProof = "e".repeat(32);
  const first = new PromptStore(path, kinds);
  first.create({ ...create, id: wasClaimed, deadline: 900, owner: { ...create.owner, ref: "applied" } });
  first.create({ ...create, id: triedWrong, deadline: 900 });
  first.create({ ...create, id: stillLive, deadline: 1100, owner: { ...create.owner, ref: "live" } });
  first.create({ ...create, id: noProof, deadline: 1100, owner: { ...create.owner, ref: "lost" } });
  first.claim(wasClaimed, "submit", actor, 100);
  first.claim(noProof, "submit", actor, 100);
  first.claim(triedWrong, "submit", actor, 100);
  first.record(triedWrong, `${triedWrong}:1`, { state: "open", code: "try-again", fields: {}, time: 200 });
  first.close();

  const store = new PromptStore(path, kinds);
  try {
    const rearm = vi.fn();
    const stillOpen = vi.fn(async () => true);
    const reconcile = vi.fn(async (ref: string) => ref === "applied"
      ? { state: "done" as const, code: "applied", fields: { count: 1 } }
      : null);
    await recoverPromptRows(store, { ownerFor: () => ({ reconcile, stillOpen }), mayResume: () => true, now: () => 1000, rearm });
    expect(reconcile.mock.calls).toEqual([["applied", `${wasClaimed}:1`], ["lost", `${noProof}:1`]]);
    expect(stillOpen).toHaveBeenCalledExactlyOnceWith("live", expect.objectContaining({ id: stillLive }));
    expect(rearm).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: stillLive }), 100);
    expect(store.pendingSettlements()).toEqual([
      expect.objectContaining({ row: expect.objectContaining({ id: wasClaimed, state: "done" }), claim: expect.objectContaining({ actor }) }),
      expect.objectContaining({ row: expect.objectContaining({ id: triedWrong, state: "expired" }), claim: expect.objectContaining({ actor }), outcome: expect.objectContaining({ state: "open" }) }),
      expect.objectContaining({ row: expect.objectContaining({ id: noProof, state: "uncertain" }), claim: expect.objectContaining({ actor }) }),
    ]);
    store.markSettled(wasClaimed, 1001);
    expect(store.pendingSettlements().map(({ row }) => row.id)).toEqual([triedWrong, noProof]);
    store.pruneEnded(1001);
    expect(store.pendingSettlements()).toEqual([]);
    expect(store.openRows().map(row => row.id)).toEqual([stillLive]);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
