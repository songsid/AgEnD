/**
 * M-5373: a Claude account deleted on 2026-12-22 still asked to be signed in again in Needs you 15 hours later. Keep-alive
 * did forget deleted accounts, but only when a pass found one due, about once a day, and nothing told it of a removal.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SETTINGS_FILE, SignInKeepAlive, readEntries, type KeepAliveDeps } from "../src/signin-keepalive.js";

const HOUR = 3_600_000, NOW = Date.UTC(2026, 11, 23, 6, 0, 0);
const dirs: string[] = [];
afterEach(() => { vi.useRealTimers(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** Three accounts whose sign-in keep-alive asked for, saved as a running AgEnD leaves them: `gone` has no folder any more. */
function world(opts: { goneFolder?: boolean } = {}) {
  const data = mkdtempSync(join(tmpdir(), "agend-m5373-")); dirs.push(data);
  const homeOf = (backend: string, profile: string | null) => profile ? join(data, "credential-profiles", backend, profile) : join(data, "default-home");
  for (const p of ["kept", ...(opts.goneFolder ? ["gone"] : [])]) mkdirSync(homeOf("claude-code", p), { recursive: true });
  mkdirSync(homeOf("codex", "gone"), { recursive: true });                       // the same name on another CLI is another account
  const record = { outcome: "needs_sign_in", lastAt: NOW - HOUR, attentionSince: NOW - 15 * HOUR };
  writeFileSync(join(data, SETTINGS_FILE), JSON.stringify({ version: 1, entries: [
    { backend: "claude-code", profile: "kept", enabled: true, record }, { backend: "claude-code", profile: "gone", enabled: true, record },
    { backend: "codex", profile: "gone", enabled: true, record }, { backend: "claude-code", profile: null, enabled: true, record } ] }));
  const changed = vi.fn(), logs: string[] = [], acquire = vi.fn(() => "busy" as const);
  const ka = new SignInKeepAlive({ dataDir: data, now: () => NOW, log: (_l: string, m: string, f: Record<string, unknown>) => { logs.push(`${m} ${JSON.stringify(f)}`); }, homeOf, acquire, changed, runners: {} } as unknown as KeepAliveDeps);
  return { ka, data, changed, logs, acquire, home: (p: string) => homeOf("claude-code", p) };
}
const names = (entries: readonly { backend: string; profile: string | null }[]) => entries.map(e => `${e.backend}:${e.profile ?? "default"}`);
const REST = ["claude-code:kept", "codex:gone", "claude-code:default"];

describe("a deleted account", () => {
  it("asks nothing any more as soon as its folder is gone, whoever deleted it", () => {
    const w = world({ goneFolder: true });
    expect(names(w.ka.attention())).toContain("claude-code:gone");
    rmSync(w.home("gone"), { recursive: true });
    expect(names(w.ka.attention()).sort()).toEqual([...REST].sort());
  });

  it("is forgotten at start, before any pass; the others stay, and the file and the pages know", () => {
    vi.useFakeTimers();
    const w = world();
    w.ka.start();
    expect(names(w.ka.list())).toEqual(REST);
    expect(names(readEntries(w.data))).toEqual(REST);
    expect(w.changed).toHaveBeenCalledTimes(1);
    expect(w.logs.filter(l => l.includes("the account was deleted"))).toHaveLength(1);
    void w.ka.stop();
  });

  it("is forgotten by the hourly pass although it was looked at within the last 23 hours", async () => {
    const w = world({ goneFolder: true });
    rmSync(w.home("gone"), { recursive: true });
    await w.ka.tick();
    expect(names(readEntries(w.data))).toEqual(REST);
    expect(w.acquire).not.toHaveBeenCalled();
  });

  it("is forgotten when a removal says so, and once only", () => {
    const w = world({ goneFolder: true });
    w.ka.forgetRemoved();
    expect(w.changed).not.toHaveBeenCalled();                                    // nothing is gone
    rmSync(w.home("gone"), { recursive: true });
    w.ka.forgetRemoved(); w.ka.forgetRemoved();
    expect(w.changed).toHaveBeenCalledTimes(1);
    expect(names(w.ka.list())).toEqual(REST);
  });

  it("the default sign-in is never one: it is not AgEnD's folder to miss", () => {
    const w = world();                                                           // its folder does not exist here either
    w.ka.forgetRemoved();
    expect(names(w.ka.list())).toContain("claude-code:default");
  });

  it("an account made again under the same name starts clean", () => {
    const w = world();
    w.ka.forgetRemoved();
    mkdirSync(w.home("gone"), { recursive: true });
    expect(w.ka.set("claude-code", "gone", true)).toEqual({ ok: true });
    expect(w.ka.list().find(e => e.backend === "claude-code" && e.profile === "gone")).toEqual({ backend: "claude-code", profile: "gone", enabled: true });
    expect(readFileSync(join(w.data, SETTINGS_FILE), "utf8")).toContain("gone");
    void w.ka.stop();
  });
});
