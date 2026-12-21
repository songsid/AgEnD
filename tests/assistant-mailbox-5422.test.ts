import { randomUUID } from "node:crypto";
import { chmodSync, linkSync, readdirSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { attachments, FleetMailbox, Occupied } from "../src/connect/assistant-mailbox.js";
import { AssistantQueue, listen } from "../src/connect/assistant-daemon.js";
import { encodeMessage, MESSAGE_BYTES } from "../src/connect/assistant-messages.js";
import { INBOX_TTL } from "../src/muse-door-inbox.js";
import { uploadLimits } from "../src/web-upload.js";

const scratch = () => mkdtempSync(join(tmpdir(), "assistant-mail-"));
let home: string;
beforeEach(() => { home = scratch(); });
afterEach(() => { rmSync(home, { recursive: true, force: true }); });
const send = () => ({ id: randomUUID(), text: "test", source: "agent" as const, sender: "A", files: [] });

it.each([
  { machine_id: "remote" },
  { runtime: "windows" },
])("refuses attachments for %o before resolving local paths or queuing", async config => {
  const { FleetManager } = await import("../src/fleet-manager.js");
  const enqueue = vi.fn(() => ({ status: "queued" }));
  const manager = {
    fleetConfig: { instances: { agent: config } },
    classicRoomFor: () => null,
    decisionProjectRootFor: vi.fn(() => home),
    classicContactRestricted: () => false,
    getAssistantStream: () => ({ enqueue }),
    sendToAssistant: FleetManager.prototype.sendToAssistant,
  };
  writeFileSync(join(home, "note.txt"), "local file");
  expect(manager.sendToAssistant("agent", randomUUID(), "test", ["note.txt"])).toEqual({ status: "refused" });
  expect(manager.decisionProjectRootFor).not.toHaveBeenCalled();
  expect(enqueue).not.toHaveBeenCalled();
}, 30000);

it("refuses an existing 0755 assistant inbox before creating the database", () => {
  const dir = join(home, "assistant-inbox");
  mkdirSync(dir);
  chmodSync(dir, 0o755);
  const mailbox = new FleetMailbox(home, () => true);
  try {
    expect(() => mailbox.position("a")).toThrow("unsafe-directory");
    expect(readdirSync(dir)).toEqual([]);
  } finally { mailbox.close(); }
});

it("refuses a private assistant inbox owned by another uid", () => {
  const dir = join(home, "assistant-inbox");
  mkdirSync(dir, { mode: 0o700 });
  const mailbox = new FleetMailbox(home, () => true);
  const uid = process.getuid!();
  const spy = vi.spyOn(process, "getuid").mockReturnValue(uid + 1);
  try {
    expect(() => mailbox.position("a")).toThrow("unsafe-directory");
    expect(readdirSync(dir)).toEqual([]);
  } finally { spy.mockRestore(); mailbox.close(); }
});

it("enrolls at resume, keeps the recipient until revoke, and reports retention gaps across restart", () => {
  let now = 0, valid = true;
  const open = () => new FleetMailbox(home, () => valid, () => now);
  let m = open();
  try {
    const a = m.position("a"), b = m.position("b");
    expect(m.next("a", b, a.epoch).type).toBe("gap");
    expect(() => m.enqueue(send())).toThrow();
    m.next("a", a, a.epoch);
    expect(() => m.next("b", b, b.epoch)).toThrow();
    expect(() => m.position("b")).toThrow(Occupied);
    const item = send();
    m.enqueue(item);
    m.close();
    m = open();
    expect(m.enqueue(item)).toEqual({ duplicate: true, seq: 1 });
    expect(m.next("a", a, a.epoch).delivery?.id).toBe(item.id);
    valid = false;
    expect(() => m.enqueue(send())).toThrow();
    expect(() => m.next("a", a, a.epoch)).toThrow();
    valid = true;
    now += INBOX_TTL;
    expect(m.next("a", a, a.epoch)).toMatchObject({ type: "gap", high: 1, oldest: 2 });
    m.forget("a");
    expect(m.position("b").epoch).not.toEqual(a.epoch);
  } finally { m.close(); }
});

it("keeps a persisted cursor and a single pending message across a crash before ACK", async () => {
  const origin = "https://example.org", epoch = randomUUID(), message = send();
  const frame = encodeMessage({ ...message, type: "delivery", epoch, seq: 1 });
  const first = new AssistantQueue(home, origin);
  first.commit(frame, epoch, 0);
  first.close();
  const again = new AssistantQueue(home, origin);
  expect(again.position()).toEqual({ epoch, after: 1 });
  expect(() => again.commit(frame, epoch, 0)).toThrow();
  expect(again.pending()).toEqual([message.id]);
  again.close();
  expect(() => new AssistantQueue(home, "https://other.example.org")).toThrow();
  const wake: unknown[] = [];
  await expect(listen(origin, home, "a".repeat(64), { notify: event => wake.push(event),
    request: async () => new Response(null, { status: 409 }) })).rejects.toThrow("occupied");
  expect(wake).toEqual([{ type: "pending", id: message.id }]);
});

it("rejects traversal, links, hidden paths, non-files, restricted paths and lower configured caps", () => {
  mkdirSync(join(home, "inbox"));
  writeFileSync(join(home, "inbox", "a"), "x");
  writeFileSync(join(home, "other"), "x");
  writeFileSync(join(home, ".env"), "x");
  symlinkSync("inbox", join(home, "alias"));
  symlinkSync("other", join(home, "link"));
  expect(attachments(home, ["inbox/a"], true)[0].data.toString()).toBe("x");
  expect(() => attachments(home, ["other"], true)).toThrow();
  for (const name of ["../other", "/other", "alias/a", "link", "inbox", ".env", "inbox/../other"])
    expect(() => attachments(home, [name], false)).toThrow();
  linkSync(join(home, "other"), join(home, "hard"));
  expect(() => attachments(home, ["hard"], false)).toThrow();
  truncateSync(join(home, "inbox/a"), 1024 * 1024 + 1);
  expect(() => attachments(home, ["inbox/a"], false, uploadLimits({ upload_max_file_mb: 1 }))).toThrow();
  truncateSync(join(home, "inbox/a"), MESSAGE_BYTES + 1);
  expect(() => attachments(home, ["inbox/a"], false)).toThrow();
});

it("requires exact receiver modes and never recommends chmod through a link", () => {
  const dir = join(home, "queue"), db = join(dir, "received.sqlite");
  const open = () => new AssistantQueue(dir, "https://example.org");
  mkdirSync(dir, { mode: 0o700 });
  chmodSync(dir, 0o500);
  try { expect(open).toThrow("chmod 700"); } finally { chmodSync(dir, 0o700); }
  writeFileSync(db, "");
  chmodSync(db, 0o400);
  expect(open).toThrow("chmod 700");
  chmodSync(db, 0o600);
  linkSync(db, join(home, "alias"));
  expect(open).toThrow("unsafe-store");
  const link = join(home, "queue-link");
  symlinkSync(dir, link);
  expect(() => new AssistantQueue(link, "https://example.org")).toThrow("unsafe-directory");
});
