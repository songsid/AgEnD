import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";
import { afterEach, expect, it, vi } from "vitest";
import { createHubAudit, HUB_AUDIT_MIGRATION } from "../src/hub/audit/index.js";
import { applyHubMigrations, createHubUnitOfWork } from "../src/hub/db.js";
import type { HubAuditRecord } from "../src/hub/types.js";

vi.mock("node:crypto", async original => {
  const crypto = await original<typeof import("node:crypto")>();
  return { ...crypto, createCipheriv: vi.fn(crypto.createCipheriv), createDecipheriv: vi.fn(crypto.createDecipheriv) };
});

let db: Database.Database;
afterEach(() => { if (db?.open) db.close(); vi.clearAllMocks(); });

function fixture() {
  const sql: string[] = [];
  db = new Database(":memory:", { verbose: s => sql.push(String(s)) });
  applyHubMigrations(db, [HUB_AUDIT_MIGRATION]);
  const key = randomBytes(32);
  const audit = createHubAudit({ db, contentKey: key });
  sql.length = 0;
  return { audit, key, sql, uow: createHubUnitOfWork(db) };
}

function event(contentRef: string, id = randomUUID()): HubAuditRecord {
  return { id, sequence: 0, at: Date.now(), requestId: randomUUID(), actor: { kind: "local-host" },
    action: "room.message", result: "completed", policyVersion: 0, contentRef };
}

it.each(["audit", "bridge", "message"])("writes %s content with one GCM seal and a single content INSERT", kind => {
  const { audit, key, sql, uow } = fixture();
  const id = randomUUID(), owner = kind === "message" ? `message:${id}` : id;
  const text = "你好 👋\n\u0000";
  const ref = uow.atomic(tx => {
    const payload = { question: text };
    const r = audit.content.put(tx, payload);
    payload.question = "changed";
    if (kind === "audit") audit.append(tx, event(r, id));
    else if (kind === "bridge") audit.appendInTransaction(event(r, id), db);
    else audit.content.bindMessage(tx, r, id);
    return r;
  });
  expect(createCipheriv).toHaveBeenCalledTimes(1);
  expect(createDecipheriv).not.toHaveBeenCalled();
  expect(sql.filter(s => s.includes("hub_audit_content"))).toEqual([expect.stringMatching(/^INSERT INTO hub_audit_content/)]);
  const row = db.prepare("SELECT * FROM hub_audit_content WHERE ref=?").get(ref) as { record_id: string; ciphertext: Buffer; nonce: Buffer };
  expect(row.record_id).toBe(owner);
  const open = createDecipheriv("aes-256-gcm", key, row.nonce);
  open.setAAD(Buffer.from(`${ref}\n${owner}`));
  open.setAuthTag(row.ciphertext.subarray(-16));
  expect(Buffer.concat([open.update(row.ciphertext.subarray(0, -16)), open.final()])).toEqual(Buffer.from(JSON.stringify({ question: text })));
  db.prepare("UPDATE hub_audit_content SET record_id=? WHERE ref=?").run(randomUUID(), ref);
  expect(() => audit.content.get(ref)).toThrow();
});

it("isolates pending refs across savepoints, discards rollback and rejects double binding", () => {
  const { audit, uow } = fixture();
  const ref = uow.atomic(tx => {
    const r = audit.content.put(tx, { question: "outer" });
    expect(audit.content.get(r)).toBeUndefined();
    expect(() => uow.atomic(inner => audit.append(inner, event(r)))).toThrow();
    expect(() => uow.atomic(() => audit.appendInTransaction(event(r), db))).toThrow(/contentRef/);
    expect(() => uow.atomic(() => audit.append(tx, event(r)))).toThrow(/current savepoint/);
    expect(() => uow.atomic(inner => {
      audit.content.put(inner, { question: "discard" });
      throw new Error("abort");
    })).toThrow("abort");
    audit.appendInTransaction(event(r), db);
    expect(() => audit.content.bindMessage(tx, r, randomUUID())).toThrow(/another record/);
    return r;
  });
  expect(audit.content.get(ref)).toEqual({ question: "outer" });
  expect(db.prepare("SELECT count(*) n FROM hub_audit_content").get()).toEqual({ n: 1 });
  expect(audit.verifyChain()).toEqual({ ok: true, checked: 1 });
});

it("keeps loose content unreadable, forgets removed refs and rolls back if the final insert fails", () => {
  const { audit, uow } = fixture();
  const loose = uow.atomic(tx => {
    const discard = audit.content.put(tx, { question: "discard" });
    audit.content.removeContent(tx, [discard]);
    return audit.content.put(tx, { question: "loose" });
  });
  expect(db.prepare("SELECT ref, record_id FROM hub_audit_content").all()).toEqual([{ ref: loose, record_id: null }]);
  expect(audit.content.get(loose)).toBeUndefined();
  expect(() => uow.atomic(tx => audit.append(tx, event(loose)))).toThrow();
  db.exec("CREATE TRIGGER abort_loose BEFORE INSERT ON hub_audit_content WHEN NEW.record_id IS NULL BEGIN SELECT RAISE(ABORT, 'no loose'); END");
  expect(() => uow.atomic(tx => {
    audit.append(tx, event(audit.content.put(tx, { answer: "rollback" })));
    audit.content.put(tx, { question: "fails on flush" });
  })).toThrow("no loose");
  expect(db.prepare("SELECT count(*) n FROM hub_audit").get()).toEqual({ n: 0 });
  expect(db.prepare("SELECT count(*) n FROM hub_audit_content").get()).toEqual({ n: 1 });
});

it("leaves no plaintext or orphan on disk after a throw between snapshot and seal", () => {
  const dir = mkdtempSync(join(tmpdir(), "hub-snapshot-"));
  const file = join(dir, "hub.sqlite");
  try {
    db = new Database(file);
    db.pragma("journal_mode = WAL");
    applyHubMigrations(db, [HUB_AUDIT_MIGRATION]);
    const audit = createHubAudit({ db, contentKey: randomBytes(32) });
    const marker = randomUUID();
    expect(() => createHubUnitOfWork(db).atomic(tx => {
      audit.content.put(tx, { question: marker });
      throw new Error("interrupted before append");
    })).toThrow("interrupted before append");
    expect(createCipheriv).not.toHaveBeenCalled();
    for (const name of readdirSync(dir)) expect(readFileSync(join(dir, name)).includes(Buffer.from(marker))).toBe(false);
    db.close();
    db = new Database(file, { readonly: true });
    expect(db.prepare("SELECT count(*) n FROM hub_audit_content").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT count(*) n FROM hub_audit").get()).toEqual({ n: 0 });
  } finally {
    if (db?.open) db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("does not let a second audit store consume the same transaction's pending data", () => {
  const { audit, uow } = fixture();
  const other = createHubAudit({ db, contentKey: randomBytes(32) });
  uow.atomic(tx => {
    const r = audit.content.put(tx, { answer: "mine" });
    expect(() => other.append(tx, event(r))).toThrow(/contentRef/);
    audit.append(tx, event(r));
    expect(audit.content.get(r)).toEqual({ answer: "mine" });
  });
});
