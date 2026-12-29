import { afterEach, expect, it, vi } from "vitest";
import Database from "better-sqlite3";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenCode2Backend } from "../src/backend/opencode2.js";
import { discoverOpenCode2 } from "../src/backend/opencode2-probe.js";
import { queueCheckpoint, queueReader, queueRestartProof } from "../src/queue-transcript.js";
import { QueuedHandoffStore } from "../src/queued-handoffs.js";

vi.mock("../src/backend/opencode2-probe.js", async original => ({
  ...await original<typeof import("../src/backend/opencode2-probe.js")>(), discoverOpenCode2: vi.fn(),
}));

const sessionId = "ses_" + "a".repeat(26);
const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "opencode-queue-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

it.each(["2.5.1", "2.6.7", "2.7.0"])("gates the queue on the verified %s launch and binary identity", async version => {
  const dir = temp(), path = join(dir, "opencode");
  writeFileSync(path, "fixture");
  vi.mocked(discoverOpenCode2).mockResolvedValue({ path, version });
  const backend = new OpenCode2Backend(dir);
  await backend.assertLaunchSupported();
  expect(backend.busyQueueSession()).toBeNull();
  const config = { instanceDir: dir, mcpServers: {}, skipResume: true } as Parameters<typeof backend.writeConfig>[0];
  backend.writeConfig(config);
  backend.buildCommand(config);
  expect(backend.busyQueueSession()).toBe(version === "2.5.1" ? backend.workingSessionId() : null);
  renameSync(path, path + ".old");
  writeFileSync(path, "changed");
  expect(backend.busyQueueSession()).toBeNull();
});

it("requires the empty busy composer, exact draft and most recent user bubble", () => {
  const backend = new OpenCode2Backend(temp());
  const marker = "[hid:hmsg-6059-1]", wire = marker + "\nhello";
  const footer = "  ┃  Build · Rig Local\n  ╹" + "▀".repeat(115) + "\n   ■■■■■■■■ esc interrupt    shift+tab agents  ctrl+p commands";
  const empty = "\n\n  ┃\n  ┃\n  ┃\n" + footer;
  const bubble = "  ┃\n  ┃  " + marker + "\n  ┃  hello\n  ┃";
  const draft = "\n\n" + bubble + "\n" + footer;
  expect(backend.busyQueueInput(empty)?.text).toBe("");
  expect(backend.busyQueueInput(draft)).toBeNull();
  expect(backend.busyQueueInput(empty + "\n△ Permission required")).toBeNull();
  expect(backend.busyQueueDraft(draft, wire)).toBe(true);
  expect(backend.busyQueueDraft(draft, wire + "!")).toBe(false);
  expect(backend.busyQueueFits(wire + "x".repeat(120))).toBe(false);
  expect(backend.readTakenMarkers(bubble + empty)).toEqual([marker]);
  const paragraphs = bubble.replace("hello", "line two\n  ┃\n  ┃  line four");
  const multiline = marker + "\nline two\n\nline four";
  expect(backend.busyQueueFits(multiline)).toBe(false);
  expect(backend.busyQueueDraft("\n\n" + paragraphs + "\n" + footer, multiline)).toBe(false);
  expect(backend.readTakenMarkers(paragraphs + empty)).toEqual([marker]);
  expect(backend.readTakenMarkers(bubble + "\n\n  ┃\n  ┃  other\n  ┃" + empty)).toEqual([]);
  expect(backend.readTakenMarkers("  ┃\n  ┃  quote\n" + paragraphs + empty)).toEqual([]);
  expect(backend.busyQueueInput(empty.replace("▀", ""))).toBeNull();
  expect(backend.readTakenMarkers(draft)).toEqual([]);
  expect(backend.readTakenMarkers(bubble + "\n\nother reply" + empty)).toEqual([]);
});

it("counts the marker and newline in the OpenCode 2.5.1 paste limit", () => {
  const backend = new OpenCode2Backend(temp());
  const prefix = "[hid:hmsg-0f0f0f0f-1111-2222-3333-444444444441]\n";
  expect(prefix).toHaveLength(48);
  expect(backend.busyQueueFits(prefix + "x".repeat(102))).toBe(true);
  expect(backend.busyQueueFits(prefix + "x".repeat(103))).toBe(false);
  expect(backend.busyQueueFits(prefix + "字".repeat(54))).toBe(true);
});

it("defers lossy or wrapping rows before a busy paste", () => {
  const backend = new OpenCode2Backend(temp());
  const wire = "[hid:hmsg-6059-1]\n";
  expect(backend.busyQueueFits(wire + "first\nsecond")).toBe(false);
  expect(backend.busyQueueFits(wire + "first\n")).toBe(false);
  expect(backend.busyQueueFits(wire)).toBe(false);
  for (const char of ["\t", "\r", "\x1b", "\0", "\x7f", "\u0085", "\u200b", "\u2028", "\u0301", "👩‍💻"]) {
    expect(backend.busyQueueFits(wire + "left" + char + "right")).toBe(false);
  }
  for (const [char, limit] of [["a", 108], ["字", 54]] as const) {
    expect(backend.busyQueueFits(wire + char.repeat(limit))).toBe(true);
    expect(backend.busyQueueFits(wire + char.repeat(limit + 1))).toBe(false);
  }
});

it("settles two distinct messages independently, ignoring the inbox, old rows, other sessions and quotes", async () => {
  const dir = temp();
  vi.stubEnv("XDG_DATA_HOME", dir);
  mkdirSync(join(dir, "opencode"));
  const file = join(dir, "opencode", "opencode.db");
  const db = new Database(file);
  try {
    db.exec("CREATE TABLE session_message(session_id TEXT, seq INTEGER, type TEXT, data TEXT); CREATE TABLE session_inbox(payload TEXT)");
    const add = (seq: number, text: string, kind = "user", sid = sessionId) =>
      db.prepare("INSERT INTO session_message VALUES(?,?,?,?)").run(sid, seq, kind, JSON.stringify({ text }));
    const marker = (i: number) => "[hid:hmsg-6059-" + i + "]";
    const wire = (i: number) => marker(i) + "\nfollow up";
    const args = { backend: "opencode2", sessionId, instanceDir: dir, cwd: dir, current: () => true };
    expect(await queueCheckpoint(args)).toBeNull();
    add(4, wire(1));
    const cp = await queueCheckpoint(args);
    expect(cp?.offset).toBe(4);
    const store = new QueuedHandoffStore(dir);
    const entry = (i: number) => ({ ...cp!, id: String(i), marker: marker(i), wire: wire(i), backend: args.backend,
      content: "follow up", meta: {}, holder: "old", createdAt: 1, redeliveries: 0 });
    for (const i of [1, 2]) {
      store.put(entry(i));
      db.prepare("INSERT INTO session_inbox VALUES(?)").run(wire(i));
    }
    expect(store.list()).toEqual([entry(1), entry(2)]);
    add(5, wire(1), "assistant");
    add(6, wire(2), "user", "ses_" + "b".repeat(26));
    add(7, wire(1) + " more");
    const first = queueReader(entry(1)), second = queueReader(entry(2));
    expect(await first.look()).toBe("no-match");
    expect(await queueRestartProof(entry(2))).toBe("unavailable");
    add(15, wire(1));
    expect(await first.look()).toBe("user");
    expect(await second.look()).toBe("no-match");
    add(16, wire(2));
    expect(await second.look()).toBe("user");
    expect(await queueRestartProof(entry(2))).toBe("user");
  } finally { db.close(); }
  renameSync(file, file + ".old");
  writeFileSync(file, "");
  expect(await queueRestartProof(new QueuedHandoffStore(dir).list()[0] as Parameters<typeof queueRestartProof>[0])).toBe("unavailable");
});
