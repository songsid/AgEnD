/**
 * M-3629 (#4408 review): the target is judged as it was BEFORE it was read. A turn written to the target while the
 * carry reads its last turn (the new profile in use at that moment) must stop the carry — not be taken as the version
 * compared, letting an older source replace a newer target. node:fs/promises.open is wrapped: the read of the target's
 * last turn (its second opening), as it closes, appends a later turn to it — after that read saw the older last turn.
 */
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const SID = "38875b68-1cbc-4cb3-942c-9fe07036a6db";
/** `at`: which opening of the target fires it (1-based): the older-copy check opens it once, then lastTurnAt. */
const hook: { target: string | null; late: string; fired: boolean; at: number; opens: number; when?: "looked"; placed?: () => boolean; write?: () => void } = { target: null, late: "", fired: false, at: 2, opens: 0 };
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return { ...real, open: vi.fn(async (path: string, flags?: string) => {
    const fh = await real.open(path, flags);
    if (hook.target && String(path) === hook.target && !hook.fired && ++hook.opens === hook.at) {
      const close = fh.close.bind(fh);
      fh.close = async () => { await close(); if (!hook.fired) { hook.fired = true; appendFileSync(hook.target!, hook.late); } };
    }
    return fh;
  }),
  // M-5980: right after the first look at the target, and right before the last one: its session folder is filled by then.
  stat: vi.fn(async (path: string, options?: object) => { const at = String(path) === hook.target; if (at && hook.placed?.()) write(); const st = await real.stat(path, options as never); if (at && hook.when === "looked") write(); return st; }) };
});
const write = () => { if (!hook.fired) { hook.fired = true; hook.write?.(); appendFileSync(hook.target!, hook.late); } };
const { carryClaudeConversation } = await import("../src/backend/claude-carry.js");
const { claudeProjectKey } = await import("../src/backend/claude-code.js");

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); hook.target = null; hook.fired = false; hook.opens = 0; hook.when = hook.placed = hook.write = undefined; hook.at = 2; });
const T0 = Date.parse("2026-11-24T08:00:00Z");
const turns = (n: number, from: number, tag: string) => Array.from({ length: n }, (_, i) =>
  JSON.stringify({ type: "user", sessionId: SID, uuid: `${tag}${from + i}`, timestamp: new Date(T0 + (from + i) * 60_000).toISOString() }) + "\n").join("");

it("a later turn written to the target while it is being read: the carry stops, and the target keeps that turn", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-3629o-")); dirs.push(root);
  const work = join(root, "work"); mkdirSync(work);
  const from = join(root, "a"), to = join(root, "b"), key = claudeProjectKey(work);
  const fromProj = join(from, "projects", key), toProj = join(to, "projects", key);
  mkdirSync(fromProj, { recursive: true }); mkdirSync(toProj, { recursive: true });
  const ours = turns(2, 0, "a") + turns(2, 10, "b");                    // the source: last turn at +11 min
  const theirs = turns(2, 0, "a") + turns(1, 4, "c");                   // the target as first read: last turn at +4 min
  const late = turns(1, 30, "c");                                       // written while it is read: +30 min, newer than the source
  writeFileSync(join(fromProj, `${SID}.jsonl`), ours);
  writeFileSync(join(toProj, `${SID}.jsonl`), theirs);
  hook.target = join(toProj, `${SID}.jsonl`); hook.late = late;
  const r = await carryClaudeConversation({ sessionId: SID, workingDirectory: work, fromConfigDir: from, toConfigDir: to, freeBytes: async () => 1e12 });
  expect(hook.fired).toBe(true);                                         // the turn was written during the read: what this is about
  expect(r).toEqual({ carried: false, reason: "the new profile's copy of this conversation changed while it was being compared" });
  expect(readFileSync(join(toProj, `${SID}.jsonl`), "utf8")).toBe(theirs + late);
  expect(readdirSync(toProj).filter((n) => n.includes("agend-backup") || n.startsWith("."))).toEqual([]);
});

it("M-5980: the same while an older copy is compared, which would be replaced without one kept beside it", async () => {
  const root = mkdtempSync(join(tmpdir(), "agend-5980o-")); dirs.push(root);
  const work = join(root, "work"); mkdirSync(work);
  const from = join(root, "a"), to = join(root, "b"), key = claudeProjectKey(work), toProj = join(to, "projects", key);
  mkdirSync(join(from, "projects", key), { recursive: true }); mkdirSync(toProj, { recursive: true });
  const theirs = turns(2, 0, "a"), late = turns(1, 30, "c");
  writeFileSync(join(from, "projects", key, `${SID}.jsonl`), theirs + turns(2, 10, "b")); writeFileSync(join(toProj, `${SID}.jsonl`), theirs);
  hook.target = join(toProj, `${SID}.jsonl`); hook.late = late; hook.at = 1;
  try {
    const r = await carryClaudeConversation({ sessionId: SID, workingDirectory: work, fromConfigDir: from, toConfigDir: to, freeBytes: async () => 1e12 });
    expect(hook.fired).toBe(true); expect(r).toEqual({ carried: false, reason: "the new profile's copy of this conversation changed while it was being compared" });
    expect(readFileSync(join(toProj, `${SID}.jsonl`), "utf8")).toBe(theirs + late);
  } finally { hook.at = 2; }
});

describe("Prism on #6287: somebody writes there while the copy is made", () => {
  /** `folder`: what is in account two's session folder; `writes`: what somebody puts there, with a turn, right before the swap. */
  const late = turns(1, 30, "c");
  const run = async (o: { theirs: string | null; folder: Record<string, string> | null; writes?: Record<string, string>; when?: "looked" }) => {
    const root = mkdtempSync(join(tmpdir(), "agend-5980p-")); dirs.push(root);
    const work = join(root, "work"); mkdirSync(work);
    const from = join(root, "a"), to = join(root, "b"), key = claudeProjectKey(work), toProj = join(to, "projects", key), fromProj = join(from, "projects", key), target = join(toProj, `${SID}.jsonl`);
    const fill = (dir: string, files: Record<string, string>) => { for (const [name, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), text); } };
    fill(join(fromProj, SID), { "tool-results/same.txt": "the same", "tool-results/r1.txt": "ours", "tool-results/new.txt": "ours, new", "subagents/deep/a.jsonl": "ours" }); mkdirSync(toProj, { recursive: true }); if (o.folder) fill(join(toProj, SID), o.folder);
    writeFileSync(join(fromProj, `${SID}.jsonl`), turns(2, 0, "a") + turns(2, 10, "b")); if (o.theirs !== null) writeFileSync(target, o.theirs);
    Object.assign(hook, { target, late, fired: false, opens: 0, at: 99, when: o.when, placed: o.writes ? () => existsSync(join(toProj, SID, "tool-results", "new.txt")) : undefined, write: () => fill(join(toProj, SID), o.writes ?? {}) });
    const r = await carryClaudeConversation({ sessionId: SID, workingDirectory: work, fromConfigDir: from, toConfigDir: to, freeBytes: async () => 1e12, sourceIsOwn: true });
    const all = (dir: string, at = ""): Record<string, string> => Object.fromEntries(readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? Object.entries(all(dir, join(at, e.name))) : [[join(at, e.name), readFileSync(join(dir, at, e.name), "utf8")]]));
    return { r, all: all(toProj), names: readdirSync(toProj) };
  };
  const older = turns(2, 0, "a"), in2 = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([n, x]) => [join(SID, n), x])), stopped = { carried: false, reason: expect.stringContaining("changed") };
  it("right after the first look: nothing was touched", async () => {
    const { r, all } = await run({ theirs: older, folder: { "x.txt": "theirs" }, when: "looked" }); expect(hook.fired).toBe(true); expect(r).toMatchObject(stopped); expect(all).toEqual({ [`${SID}.jsonl`]: older + late, ...in2({ "x.txt": "theirs" }) });
  });
  it("no folder before: the turn and the new tool result stay, and only AgEnD's own files come out", async () => {
    const { r, all } = await run({ theirs: older, folder: null, writes: { "tool-results/theirs.txt": "a result of the late turn" } }); expect(hook.fired).toBe(true); expect(r).toMatchObject(stopped);
    expect(all).toEqual({ [`${SID}.jsonl`]: older + late, ...in2({ "tool-results/theirs.txt": "a result of the late turn" }) });
  });
  it("a folder before: what differed is back as it was, what was added stays, and a file changed after AgEnD placed it is not taken out", async () => {
    const before = { "tool-results/same.txt": "the same", "tool-results/r1.txt": "theirs, another", "only-theirs.txt": "theirs" };
    const { r, all } = await run({ theirs: older, folder: before, writes: { "tool-results/theirs.txt": "late", "subagents/deep/a.jsonl": "ours, and a late line" } }); expect(hook.fired).toBe(true); expect(r).toMatchObject(stopped);
    expect(all).toEqual({ [`${SID}.jsonl`]: older + late, ...in2({ ...before, "tool-results/theirs.txt": "late", "subagents/deep/a.jsonl": "ours, and a late line" }) });
  });
  it("one that AgEnD had replaced is written to meanwhile: both are there afterwards", async () => {
    const { r, all } = await run({ theirs: older, folder: { "tool-results/r1.txt": "theirs, another" }, writes: { "tool-results/r1.txt": "written just now" } }); expect(r).toMatchObject(stopped); const kept = Object.keys(all).filter((n) => n.includes("r1.txt.agend-backup-"));
    expect(kept).toHaveLength(1); expect(all[kept[0]!]).toBe("theirs, another"); expect(all[join(SID, "tool-results/r1.txt")]).toBe("written just now");
  });
  it("another version, moved aside, and a new one begun meanwhile: the new one stays with its files, and the version is kept with its folder", async () => {
    const theirs = older + turns(1, 4, "c"), { r, all } = await run({ theirs, folder: { "x.txt": "theirs" }, writes: { "tool-results/theirs.txt": "late" } }); expect(hook.fired).toBe(true); expect(r).toMatchObject(stopped);
    const file = Object.keys(all).find((n) => n.startsWith(`${SID}.jsonl.agend-backup-`))!, folder = file.replace(".jsonl", ""); expect(all).toEqual({ [`${SID}.jsonl`]: late, ...in2({ "tool-results/theirs.txt": "late" }), [file]: theirs, [join(folder, "x.txt")]: "theirs" });
  });
  it("nobody writes: the copy's files are there, its own extra ones stay, and nothing else is left", async () => {
    const ours = { "tool-results/same.txt": "the same", "tool-results/r1.txt": "ours", "tool-results/new.txt": "ours, new", "subagents/deep/a.jsonl": "ours" }, whole = turns(2, 0, "a") + turns(2, 10, "b");
    for (const theirs of [older, null]) { const { r, all, names } = await run({ theirs, folder: { "tool-results/r1.txt": "theirs, another", "only-theirs.txt": "theirs" } }); expect(r).toMatchObject({ carried: true }); expect(all).toEqual({ [`${SID}.jsonl`]: whole, ...in2({ ...ours, "only-theirs.txt": "theirs" }) }); expect(names.sort()).toEqual([SID, `${SID}.jsonl`]); }
  });
});
