/**
 * M-3629, M-5980: replacing another (older) history of the conversation, the target's own copy is moved aside first. If the source then
 * can't take its place, nothing is put back and nothing is removed: that copy stays whole beside it, the source stays as it was, and
 * the next try goes through. The one step that places the copy fails here (node:fs/promises mocked for that call only).
 */
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";

const SID = "38875b68-1cbc-4cb3-942c-9fe07036a6db";
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return { ...real, link: vi.fn(async (from: string, to: string) => {
    if (String(from).includes(".carry-") && String(to).endsWith(`${SID}.jsonl`)) throw Object.assign(new Error("EIO: placing the copy failed"), { code: "EIO" });
    return real.link(from, to);
  }) };
});
const { carryClaudeConversation } = await import("../src/backend/claude-carry.js");
const { claudeProjectKey } = await import("../src/backend/claude-code.js");

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const T0 = Date.parse("2026-11-24T08:00:00Z");
const turns = (n: number, from: number, tag: string) => Array.from({ length: n }, (_, i) =>
  JSON.stringify({ type: "user", sessionId: SID, uuid: `${tag}${from + i}`, timestamp: new Date(T0 + (from + i) * 60_000).toISOString() }) + "\n").join("");

it("the copy can't take the target's place: the target's own history and session folder stay beside it, unchanged, the switch says why, and the next one goes through", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-3629-")); dirs.push(root);
  const work = join(root, "work"); mkdirSync(work);
  const from = join(root, "a"), to = join(root, "b"), key = claudeProjectKey(work);
  const fromProj = join(from, "projects", key), toProj = join(to, "projects", key);
  mkdirSync(fromProj, { recursive: true }); mkdirSync(toProj, { recursive: true });
  const ours = turns(2, 0, "a") + turns(2, 10, "b"), theirs = turns(2, 0, "a") + turns(1, 4, "c");
  writeFileSync(join(fromProj, `${SID}.jsonl`), ours);
  writeFileSync(join(toProj, `${SID}.jsonl`), theirs);
  // Both have a session folder, with a file of the same name: the target's must come back unchanged (#4408 review).
  mkdirSync(join(fromProj, SID), { recursive: true }); writeFileSync(join(fromProj, SID, "agent-1.jsonl"), "OURS");
  mkdirSync(join(toProj, SID), { recursive: true }); writeFileSync(join(toProj, SID, "agent-1.jsonl"), "THEIRS");
  writeFileSync(join(toProj, SID, "only-theirs.jsonl"), "kept");
  const r = await carryClaudeConversation({ sessionId: SID, workingDirectory: work, fromConfigDir: from, toConfigDir: to, freeBytes: async () => 1e12 });
  expect(r).toEqual({ carried: false, reason: "copy failed: EIO: placing the copy failed" });
  const names = readdirSync(toProj).sort(), file = names.find((n) => n.startsWith(`${SID}.jsonl.agend-backup-`))!, folder = file.replace(".jsonl", "");
  expect(names).toEqual([SID, file, folder].sort()); expect(readFileSync(join(toProj, file), "utf8")).toBe(theirs);
  expect(readdirSync(join(toProj, folder)).sort()).toEqual(["agent-1.jsonl", "only-theirs.jsonl"]); expect(readFileSync(join(toProj, folder, "agent-1.jsonl"), "utf8")).toBe("THEIRS");
  expect(readFileSync(join(fromProj, `${SID}.jsonl`), "utf8")).toBe(ours); expect(readFileSync(join(fromProj, SID, "agent-1.jsonl"), "utf8")).toBe("OURS");
  const real = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises"); vi.mocked((await import("node:fs/promises")).link).mockImplementation(real.link);
  expect(await carryClaudeConversation({ sessionId: SID, workingDirectory: work, fromConfigDir: from, toConfigDir: to, freeBytes: async () => 1e12 })).toMatchObject({ carried: true });
  expect(readFileSync(join(toProj, `${SID}.jsonl`), "utf8")).toBe(ours); expect(readFileSync(join(toProj, SID, "agent-1.jsonl"), "utf8")).toBe("OURS"); expect(readFileSync(join(toProj, file), "utf8")).toBe(theirs);
});
