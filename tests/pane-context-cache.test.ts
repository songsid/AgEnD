import { beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// M-4776: "never blocks on tmux" is asserted by behaviour, not wall time (a 50 ms bound failed at 61 ms on a busy CI
// runner). Every child-process call is counted; each still runs for real, so /ctx's synchronous read below is unchanged.
const proc = vi.hoisted(() => ({ calls: [] as string[] }));
vi.mock("node:child_process", async original => {
  const real = await original<typeof import("node:child_process")>();
  const counted = <F extends (...a: any[]) => any>(name: string, fn: F) => ((...a: any[]) => { proc.calls.push(name); return fn(...a); }) as F;
  return { ...real, execFileSync: counted("execFileSync", real.execFileSync), execFile: counted("execFile", real.execFile),
    spawnSync: counted("spawnSync", real.spawnSync), spawn: counted("spawn", real.spawn), execSync: counted("execSync", real.execSync) };
});
import { PaneContextCache, type PaneContextSource } from "../src/pane-context-cache.js";
import { resolveInstanceContext, forgetInstanceContext } from "../src/topic-commands.js";

// resolveInstanceContext used to scrape the pane synchronously (execFileSync, 2s
// timeout) on every cache miss — and the 12s TTL was LONGER than the dashboard's 10s
// SSE tick, so roughly every other tick did N blocking captures. With ten
// non-claude-code instances and a slow tmux, that froze the whole fleet event loop
// for up to 20s per tick: no IPC, no message delivery, no watchdog ping. It is now
// stale-while-revalidate, so the polled paths never block.

const dataDir = () => mkdtempSync(join(tmpdir(), "agend-ctx-"));
beforeEach(() => { proc.calls.length = 0; });
/** A known instance's pane owner whose capture never answers (a slow tmux): the polled path must not wait for it. */
function pendingSource(generation = "g1"): PaneContextSource & { captures: number } {
  const source = { owner: {}, generation, isCurrent: () => true, captures: 0,
    capture: () => { source.captures++; return new Promise<string>(() => {}); } };
  return source;
}

describe("resolveInstanceContext (polled path)", () => {
  it("returns immediately for an unknown instance instead of blocking on tmux", () => {
    // No such tmux window exists, so the old code paid the full execFileSync round
    // trip (and up to its 2s timeout) before answering null. Now: no child process at all.
    const result = resolveInstanceContext(dataDir(), "no-such-instance-xyz", "grok");
    expect(result).toEqual({ context: null, tokenRatio: null });
    expect(proc.calls).toEqual([]);
  });

  it("a known instance answers from the cache at once and refreshes in the background, never through a sync tmux read", () => {
    // The pane owner's capture never answers: a blocking path could not return at all. The answer is the cached
    // (unknown) value, one capture is started, and no child process runs on this thread.
    const dir = dataDir(), source = pendingSource();
    expect(resolveInstanceContext(dir, "known", "grok", { source })).toEqual({ context: null, tokenRatio: null });
    expect(source.captures).toBe(1);
    expect(proc.calls).toEqual([]);
  });

  it("does not spawn a capture per call while a refresh is in flight", () => {
    // Deduped by instance: N dashboard tabs polling must not queue N captures.
    const dir = dataDir(), source = pendingSource();
    for (let i = 0; i < 25; i++) expect(resolveInstanceContext(dir, "dedupe-target", "grok", { source })).toEqual({ context: null, tokenRatio: null });
    expect(source.captures).toBe(1);
    expect(proc.calls).toEqual([]);
  });

  it("prefers statusline.json for claude-code without touching tmux", () => {
    const dir = dataDir();
    const instanceDir = join(dir, "instances", "alpha");
    mkdirSync(instanceDir, { recursive: true });
    writeFileSync(join(instanceDir, "statusline.json"), JSON.stringify({
      context_window: { used_percentage: 42 },
    }));

    const result = resolveInstanceContext(dir, "alpha", "claude-code");
    expect(result.context).toBe(42);
  });

  it("stays non-blocking across many different instances", () => {
    // The 20s-freeze scenario: a full roster tick over ten non-claude-code
    // instances — none with a live pane, and ten more whose captures never answer.
    const dir = dataDir(), sources = Array.from({ length: 10 }, (_, i) => pendingSource(`g${i}`));
    for (let i = 0; i < 10; i++) expect(resolveInstanceContext(dir, `roster-${i}`, "grok")).toEqual({ context: null, tokenRatio: null });
    for (let i = 0; i < 10; i++) expect(resolveInstanceContext(dir, `live-${i}`, "grok", { source: sources[i] })).toEqual({ context: null, tokenRatio: null });
    expect(sources.map(s => s.captures)).toEqual(Array(10).fill(1));
    expect(proc.calls).toEqual([]);
  });
});

describe("forgetInstanceContext", () => {
  it("is callable for an instance that was never cached", () => {
    // Called from removeInstance; nothing else evicted deleted entries before, so
    // the map grew for the life of the process.
    expect(() => forgetInstanceContext("never-seen")).not.toThrow();
  });

  it("clears a cached entry", () => {
    const dir = dataDir();
    resolveInstanceContext(dir, "to-forget", "grok");
    expect(() => forgetInstanceContext("to-forget")).not.toThrow();
    // Still answers (with a fresh background refresh) rather than throwing.
    expect(resolveInstanceContext(dir, "to-forget", "grok")).toEqual({ context: null, tokenRatio: null });
  });
});

// M-4489: the dashboard's stuck 100% for Muse came through this cache —
// swapping the Muse branch for the generic parser must turn these red.
describe("PaneContextCache with a Muse pane", () => {
  const MUSE_STRAY = [
    "coverage (100%) done",
    "",
    "  Muse Code 1.4.28",
    "",
    "────────────────────────────────────────",
    "❯",
    "────────────────────────────────────────",
    "  muse-spark-1.3-contributor · high · ~/cwd · Launch overrides",
  ].join("\n");
  const MUSE_STATUS = "│  CONTEXT        98% left · 23.2K used / 1008K · normal";
  const source = (pane: string) => ({
    owner: {}, generation: "muse-test", isCurrent: () => true, capture: async () => pane,
  });
  const settle = () => new Promise<void>(r => setTimeout(r, 50));

  it("stray Muse text resolves unknown, not the generic 100", async () => {
    const cache = new PaneContextCache(() => 0);
    const src = source(MUSE_STRAY);
    expect(cache.resolve("dir", "muse-bot", "muse", src)).toEqual({ context: null, tokenRatio: null });
    await settle();
    expect(cache.resolve("dir", "muse-bot", "muse", src)).toEqual({ context: null, tokenRatio: null });
  });

  it("a real Muse status row still reads through the cache", async () => {
    const cache = new PaneContextCache(() => 0);
    const src = source(MUSE_STATUS);
    cache.resolve("dir", "muse-status", "muse", src);
    await settle();
    expect(cache.resolve("dir", "muse-status", "muse", src)).toEqual({ context: 2, tokenRatio: null });
  });
});

describe("bypassCache (the /ctx path)", () => {
  it("still reads synchronously when a user is asking right now", () => {
    // Correctness over latency here: /ctx must not answer from a stale cache.
    const result = resolveInstanceContext(dataDir(), "no-such-instance-xyz", "grok", { bypassCache: true });
    expect(result).toEqual({ context: null, tokenRatio: null });
    // The control for the counting above: this path does read tmux synchronously.
    expect(proc.calls).toContain("execFileSync");
  });
});
