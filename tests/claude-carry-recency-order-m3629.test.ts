/**
 * M-3629 (#4408 review): the target is judged as it was BEFORE it was read. A turn written to the target while the
 * carry reads its last turn (the new profile in use at that moment) must stop the carry — not be taken as the version
 * compared, letting an older source replace a newer target. node:fs/promises.open is wrapped: the read of the target's
 * last turn (its second opening), as it closes, appends a later turn to it — after that read saw the older last turn.
 */
import { appendFileSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

const SID = "38875b68-1cbc-4cb3-942c-9fe07036a6db";
/** `at`: which opening of the target fires it (1-based): the older-copy check opens it once, then lastTurnAt. */
const hook: { target: string | null; late: string; fired: boolean; at: number; opens: number; when?: "looked"; on?: (op: string, from: string, to: string) => void; noLinks?: boolean } = { target: null, late: "", fired: false, at: 2, opens: 0 };
vi.mock("node:fs/promises", async (importOriginal) => {
  const real = await importOriginal<typeof import("node:fs/promises")>();
  return { ...real, open: vi.fn(async (path: string, flags?: string) => {
    const fh = await real.open(path, flags); hook.on?.("after open", String(path), "");
    if (hook.target && String(path) === hook.target && !hook.fired && ++hook.opens === hook.at) {
      const close = fh.close.bind(fh);
      fh.close = async () => { await close(); if (!hook.fired) { hook.fired = true; appendFileSync(hook.target!, hook.late); } };
    }
    return fh;
  }),
  // M-5980: right after the first look at the target, and before and after every step that changes something.
  stat: vi.fn(async (path: string, options?: object) => { const st = await real.stat(path, options as never); if (hook.when === "looked" && String(path) === hook.target) write(); return st; }),
  ...Object.fromEntries((["rename", "link", "copyFile", "cp"] as const).map((op) => [op, vi.fn(async (from: string, to: string, o?: never) => {
    if (op === "link" && hook.noLinks) throw Object.assign(new Error("no links here"), { code: "EPERM" });
    hook.on?.(`before ${op}`, from, to); await (real[op] as (...a: unknown[]) => Promise<void>)(from, to, ...(o === undefined ? [] : [o])); hook.on?.(`after ${op}`, from, to);
  })])) };
});
const write = () => { if (!hook.fired) { hook.fired = true; appendFileSync(hook.target!, hook.late); } };
const { carryClaudeConversation, dropOlderCopies } = await import("../src/backend/claude-carry.js");
const { claudeProjectKey } = await import("../src/backend/claude-code.js");

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); hook.target = null; hook.fired = false; hook.opens = 0; hook.when = hook.on = hook.noLinks = undefined; hook.at = 2; });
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

describe("#6287: whatever was there, and whatever somebody writes while a copy is made, is in some file afterwards", () => {
  const late = turns(1, 30, "LATE"), older = turns(2, 0, "a"), another = older + turns(1, 4, "c"), whole = older + turns(2, 10, "b"), LONG_AGO = new Date("2026-12-01T00:00:00Z");
  const ours = { "tool-results/r1.txt": "ours, grown", "tool-results/new.txt": "ours, new", "subagents/deep/a.jsonl": "ours" };
  const setup = (theirs: string | null, folder: Record<string, string> | null) => {
    const root = mkdtempSync(join(tmpdir(), "agend-5980p-")); dirs.push(root);
    const work = join(root, "work"); mkdirSync(work);
    const from = join(root, "a"), to = join(root, "b"), key = claudeProjectKey(work), toProj = join(to, "projects", key), fromProj = join(from, "projects", key), target = join(toProj, `${SID}.jsonl`);
    const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); utimesSync(path, LONG_AGO, LONG_AGO); };
    for (const [n, x] of Object.entries(ours)) put(join(fromProj, SID, n), x); put(join(fromProj, `${SID}.jsonl`), whole); mkdirSync(toProj, { recursive: true }); if (theirs !== null) put(target, theirs); for (const [n, x] of Object.entries(folder ?? {})) put(join(toProj, SID, n), x);
    const all = (dir = toProj, at = ""): Record<string, string> => Object.fromEntries(readdirSync(join(dir, at), { withFileTypes: true }).flatMap((e) => e.isDirectory() ? Object.entries(all(dir, join(at, e.name))) : [[join(at, e.name), readFileSync(join(dir, at, e.name), "utf8")]]));
    return { toProj, target, folder: join(toProj, SID), all, source: () => JSON.stringify(all(fromProj)), copy: () => carryClaudeConversation({ sessionId: SID, workingDirectory: work, fromConfigDir: from, toConfigDir: to, freeBytes: async () => 1e12, sourceIsOwn: true }), nextStart: () => dropOlderCopies(to, work, SID) };
  };
  const KINDS = { "an older copy": older, "the same": whole, "another version": another, "none": null } as const;
  const FOLDERS = { "no folder": null, "an earlier state of it": { "tool-results/r1.txt": "ours", "only-theirs.txt": "ONLY THEIRS" }, "one that differs": { "tool-results/a.txt": "ONLY THEIRS, before it", "tool-results/r1.txt": "ANOTHER RESULT", "tool-results/z/z.txt": "ONLY THEIRS, after it" }, "a folder where a file comes, and the other way round": { "tool-results/r1.txt/extra.txt": "ONLY HERE", "subagents": "A FILE, ONLY HERE" } } as const;
  /** By name, as a program does that opens, writes and closes; or into a file it has had open all along. */
  const WRITES = ["a turn", "a new result", "more of a result", "a turn, opened before", "more of a result, opened before"] as const;

  it.each(Object.keys(KINDS) as Array<keyof typeof KINDS>)("over %s: at every step, in every way, with links and without", async (kind) => {
    let stopped = 0, through = 0, moments = 0;
    for (const [folderKind, folder] of Object.entries(FOLDERS)) for (const noLinks of [false, true]) for (const how of WRITES) for (let moment = 0; ; moment++) {
      const w = setup(KINDS[kind], folder), r1 = join(w.folder, "tool-results", "r1.txt"), what = `${folderKind}, ${how}, moment ${moment}${noLinks ? ", no links" : ""}`, source = w.source(), was = w.all(); let n = 0, wrote = "", step = "";
      const open = how === "a turn, opened before" ? w.target : how === "more of a result, opened before" ? r1 : null, fd = open && existsSync(open) && statSync(open).isFile() ? openSync(open, "a") : null; if (open && fd === null) break;
      hook.noLinks = noLinks; hook.on = (op) => {
        if (n++ !== moment) return; step = op; const text = how.startsWith("a turn") ? late : "LATE RESULT";
        if (fd !== null) { writeSync(fd, text); wrote = text; return; }
        const path = how === "a turn" ? w.target : how === "a new result" ? join(w.folder, "tool-results", "late.txt") : r1;
        try { mkdirSync(dirname(path), { recursive: true }); appendFileSync(path, text); wrote = text; } catch { /* a folder stands there: nobody can write so */ }
      };
      const r = await w.copy(); hook.on = undefined; if (fd !== null) closeSync(fd); if (n <= moment) break; moments++;
      const kept = (when: string) => { const now = Object.values(w.all()).join("\0"); for (const text of [...Object.values(was), ...(wrote ? [wrote] : [])]) expect(now.includes(text), `${what} (${step}), ${when}: ${JSON.stringify(text.slice(0, 60))}`).toBe(true); };
      kept("after the copy"); expect(w.source(), `${what}: the source`).toBe(source); expect(readdirSync(w.toProj).filter((x) => x.startsWith(".")), `${what}: nothing staged is left`).toEqual([]);
      if (r.carried) { through++; expect(readFileSync(w.target, "utf8").startsWith(whole), `${what}: the conversation is there`).toBe(true); } else stopped++;
      // The next start: it cleans up, and tries again where it was stopped.
      await w.nextStart(); kept("after the next start's clean-up");
      if (!r.carried) { const again = await w.copy(); expect(again, `${what} (${step}): the next start`).toMatchObject({ carried: true }); kept("after the next copy"); expect(readFileSync(w.target, "utf8")).toBe(whole); await w.nextStart(); kept("after the start after that"); }
    }
    expect(moments).toBeGreaterThan(100); expect(stopped).toBeGreaterThan(20); expect(through).toBeGreaterThan(20);
  }, 240_000);
  it("nobody writes: what was replaced stays until the next start and is gone then; its own files came along; another version stays", async () => {
    for (const [kind, theirs] of Object.entries(KINDS)) {
      const w = setup(theirs, FOLDERS["an earlier state of it"]); expect(await w.copy(), kind).toMatchObject({ carried: true }); const names = () => readdirSync(w.toProj).map((n) => n.replace(SID, "ID").replace(/\d{4}-.*/, "")).sort();
      const older = kind === "another version" ? [] : ["ID.agend-older-", ...(theirs === null ? [] : ["ID.jsonl.agend-older-"])], version = kind === "another version" ? ["ID.agend-backup-", "ID.jsonl.agend-backup-"] : [];
      expect(names(), kind).toEqual(["ID", "ID.jsonl", ...older, ...version].sort()); await w.nextStart(); expect(names(), kind).toEqual(["ID", "ID.jsonl", ...version].sort());
      const now = w.all(); expect(now[`${SID}.jsonl`]).toBe(whole); expect(now[join(SID, "tool-results/r1.txt")]).toBe("ours, grown"); expect(now[join(SID, "only-theirs.txt")], kind).toBe(kind === "another version" ? undefined : "ONLY THEIRS");
    }
  });
  it("Prism on #6287: somebody who has had a file open all along writes to it while the next start compares: it stays, and is gone once the conversation has it", async () => {
    let written = 0;
    for (const name of ["transcript", "result"] as const) for (let moment = 0; ; moment++) {
      const w = setup(older, FOLDERS["an earlier state of it"]), open = name === "transcript" ? w.target : join(w.folder, "tool-results", "r1.txt"), fd = openSync(open, "a"); expect(await w.copy()).toMatchObject({ carried: true }); let n = 0;
      hook.on = (op, path) => { if (op === "after open" && path.includes(".agend-older-") && n++ === moment) writeSync(fd, "LATE"); }; await w.nextStart(); hook.on = undefined; closeSync(fd); if (n <= moment) break; written++;
      expect(Object.values(w.all()).join("\0"), `${name}, moment ${moment}`).toContain("LATE"); await w.nextStart(); expect(Object.values(w.all()).join("\0")).toContain("LATE");
    }
    expect(written).toBeGreaterThanOrEqual(4);
  });
  it("one small file that differs keeps the folder as a version, not the whole transcript with it", async () => {
    const w = setup(older, FOLDERS["one that differs"]), r = await w.copy(); expect(r).toMatchObject({ carried: true, backedUpFolder: expect.stringContaining(`${SID}.agend-backup-`) }); expect(r).not.toHaveProperty("backedUp"); await w.nextStart();
    const names = readdirSync(w.toProj).sort(); expect(names).toEqual([SID, `${SID}.jsonl`, (r as { backedUpFolder: string }).backedUpFolder].sort()); expect(w.all()[join((r as { backedUpFolder: string }).backedUpFolder, "tool-results/r1.txt")]).toBe("ANOTHER RESULT");
    // What only it had is in the conversation that goes on, whatever comes before or after the file that differs.
    const live = w.all(); expect(live[join(SID, "tool-results/a.txt")]).toBe("ONLY THEIRS, before it"); expect(live[join(SID, "tool-results/z/z.txt")]).toBe("ONLY THEIRS, after it"); expect(live[join(SID, "tool-results/r1.txt")]).toBe("ours, grown");
  });
  it("the clean-up leaves alone what isn't a name AgEnD gives", async () => {
    const w = setup(whole, null), mine = [`${SID}.jsonl.agend-older-mine`, `${SID}.jsonl.agend-older-2026-13-45T00-00-00-000Z`, `${SID}.jsonl.agend-older-2026-12-01T00-00-00-000Z.txt`, `x${SID}.jsonl.agend-older-2026-12-01T00-00-00-000Z`]; for (const n of mine) writeFileSync(join(w.toProj, n), "mine");
    await w.nextStart(); expect(readdirSync(w.toProj).sort()).toEqual([`${SID}.jsonl`, ...mine].sort());
  });
});
