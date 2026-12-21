/**
 * M-4084 (the user, 12/2): a Claude profile signed in by setup-token showed no subscription meters. The usage API
 * needs a scope such a token lacks; its own agents' statuslines carry the 5-hour and weekly windows. They count only when
 * provably this token's: the reading's `_agendLaunchId` names a launch spec in the same instance folder bound to the
 * profile's current record (id, revision), and the conversation is under the profile's `projects/`. Up to 24 hours old,
 * windows that reset since dropped, always with when it was last seen. No API call, no token value read.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";

/** #4730 review: readdir order is the file system's (ext4: hash order), so a test sets it: launch specs in name order, when asked. */
const listing = vi.hoisted(() => ({ byName: false }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const readdirSync = ((path: any, options?: any) => {
    const out = fs.readdirSync(path, options) as unknown[];
    return listing.byName && options === undefined ? [...(out as string[])].sort() : out;
  }) as typeof fs.readdirSync;
  return { ...fs, default: { ...fs, readdirSync }, readdirSync };
});
import { fetchClaudeUsage, redactManagedClaudeUsage, type ProviderUsage } from "../src/usage/providers.js";

const dirs: string[] = [], vaults: ClaudeCredentialVault[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); for (const v of vaults.splice(0)) v.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const actor = { adapterId: "host", userId: "operator" }, value = "synthetic-" + "x".repeat(48);
// A whole second: a file time set from it has no fraction for utimes to round (M-4801, agy on #5513).
const NOW = Math.floor(Date.now() / 1000) * 1000, H = 3_600_000;

function rig(kind: "setup-token" | "api-key" = "setup-token", profile: string | null = "work", customDir = true) {
  const home = mkdtempSync(join(tmpdir(), "claude-token-meter-")); dirs.push(home);
  vi.stubEnv("HOME", home); vi.stubEnv("USERPROFILE", home); vi.stubEnv("AGEND_HOME", home);
  vi.stubEnv("CLAUDE_CONFIG_DIR", customDir ? join(home, "claude") : undefined);
  writeFileSync(join(home, "fleet.yaml"), "defaults: {}\ninstances: {}\n");
  const vault = new ClaudeCredentialVault(home); vaults.push(vault);
  const record = vault.write(profile, 0, { kind, value }, actor);
  const profileHome = profile === null ? join(home, customDir ? "claude" : ".claude") : join(home, "credential-profiles", "claude-code", profile);
  /** An agent's statusline and its launch spec (references only, as the real ones). */
  const agent = (name: string, o: { noWindows?: boolean; five?: number; week?: number; fiveReset?: number; weekReset?: number; ageMs?: number; launchMatches?: boolean;
    binding?: Partial<{ profile: string; id: string; revision: number; kind: string }>; transcriptHome?: string } = {}) => {
    const dir = join(home, "instances", name); mkdirSync(dir, { recursive: true });
    const launch = randomUUID();
    const binding = { home, profile, id: record.id, revision: record.revision, kind, ...o.binding };
    writeFileSync(join(dir, `claude-credential-${randomUUID()}.json`), JSON.stringify({ binding, env: { AGEND_CLAUDE_LAUNCH_ID: o.launchMatches === false ? randomUUID() : launch, ...(profile ? { CLAUDE_CONFIG_DIR: profileHome } : {}) }, ready: true }));
    const file = join(dir, "statusline.json");
    writeFileSync(file, JSON.stringify({
      transcript_path: join(o.transcriptHome ?? profileHome, "projects", "-work", "s.jsonl"), _agendLaunchId: launch,
      rate_limits: o.noWindows ? undefined : { five_hour: { used_percentage: o.five ?? 12, resets_at: Math.floor((o.fiveReset ?? NOW + 2 * H) / 1000) }, seven_day: { used_percentage: o.week ?? 44, resets_at: Math.floor((o.weekReset ?? NOW + 50 * H) / 1000) } },
    }));
    const at = (NOW - (o.ageMs ?? 5 * 60_000)) / 1000; utimesSync(file, at, at);
  };
  return { home, vault, record, agent, profileHome };
}
const row = { id: "claude:work", name: "Claude", profile: "work", status: "ok", metrics: [] } as unknown as ProviderUsage;
const meters = (p: { metrics: Array<{ label: string; used?: number }> }) => p.metrics.map((m) => `${m.label} ${m.used}`);

it("a setup-token profile shows its agent's 5h and weekly meters, with reset times and when they were last seen; no API call", async () => {
  const r = rig(); r.agent("agent1", { five: 12, week: 44 });
  const fetch = vi.fn(() => { throw Error("no provider calls allowed"); }); vi.stubGlobal("fetch", fetch);
  const out = redactManagedClaudeUsage(row, NOW);
  expect(meters(out)).toEqual(["Session 12", "Weekly 44"]);
  expect(out.metrics.every((m) => typeof m.resetsAt === "string")).toBe(true);
  expect(Math.abs(Date.parse(out.observedAt!) - (NOW - 300_000))).toBeLessThan(2000);
  expect(out.hintI18n).toEqual({ key: "usage.hint.statusline_token_minutes", args: ["agent1", 5] });
  expect(out.hint).toContain("Last seen 5m ago on agent1's statusline");
  expect(JSON.stringify(out)).not.toContain(value);
  // The fetch path (get_usage and Settings) lands on the same row.
  const fetched = await fetchClaudeUsage(join(r.profileHome), { profile: "work" });
  expect(meters(fetched)).toEqual(["Session 12", "Weekly 44"]);
  expect(fetch).not.toHaveBeenCalled();
});

it.each([false, true])("M-4602: a saved default setup-token uses its own statusline (custom config dir: %s)", async customDir => {
  const r = rig("setup-token", null, customDir);
  const fetch = vi.fn(() => { throw Error("no provider calls allowed"); }); vi.stubGlobal("fetch", fetch);
  r.agent("default-agent", { five: 21, week: 57 });
  r.agent("named", { ageMs: 1000, binding: { profile: "work" } });
  r.agent("elsewhere", { ageMs: 1000, transcriptHome: join(r.home, customDir ? ".claude" : "claude") });
  const cached: ProviderUsage = { ...row, id: "claude", profile: undefined, defaultLogin: true, plan: "old plan" };
  for (const out of [await fetchClaudeUsage(), await fetchClaudeUsage(undefined, { besideProfiles: true }), redactManagedClaudeUsage(cached, NOW)]) {
    expect(meters(out)).toEqual(["Session 21", "Weekly 57"]);
    expect(out.metrics.map(m => m.windowMs)).toEqual([5 * H, 7 * 24 * H]);
    expect(out.plan).toBeNull();
    expect(out.hintI18n).toEqual({ key: "usage.hint.statusline_token_minutes", args: ["default-agent", 5] });
    expect(out.hint).toContain("no API call");
  }
  expect(fetch).not.toHaveBeenCalled();
  r.vault.write(null, r.record.revision, { kind: "setup-token", value: value + "2" }, actor);
  expect(redactManagedClaudeUsage(cached, NOW).metrics).toEqual([]);
});

it("M-4602: a default API key cannot use statusline meters", async () => {
  const r = rig("api-key", null);
  r.agent("default-agent", { binding: { kind: "setup-token" } });
  expect((await fetchClaudeUsage()).metrics).toEqual([]);
});

it.each([null, "work"])("waits for the first usable reading on %s", profile => {
  const r = rig("setup-token", profile);
  const account = profile ? row : { ...row, id: "claude", profile: undefined };
  for (const rendered of [false, true]) {
    if (rendered) r.agent("starting", { noWindows: true });
    const out = redactManagedClaudeUsage(account, NOW);
    expect(out.metrics).toEqual([]);
    expect(out.hintI18n?.key).toBe("usage.hint.claude_token_waiting");
    expect(out.hint).toBe("Usage will appear here when an agent on this account replies and reports usage.");
  }
  r.agent("active");
  expect(meters(redactManagedClaudeUsage(account, NOW))).toEqual(["Session 12", "Weekly 44"]);
});

it("hours old: still shown up to 24 h with the age in hours; a window that reset since is dropped; older than 24 h: none", () => {
  const r = rig(); r.agent("agent1", { ageMs: 5 * H, fiveReset: NOW - H });
  const out = redactManagedClaudeUsage(row, NOW);
  expect(meters(out)).toEqual(["Weekly 44"]);
  expect(out.hintI18n).toEqual({ key: "usage.hint.statusline_token_hours", args: ["agent1", 5] });
  const old = rig(); old.agent("agent1", { ageMs: 25 * H });
  expect(redactManagedClaudeUsage(row, NOW).hintI18n?.key).toBe("usage.hint.claude_token_waiting");
});

it("M-4801 (usage spec §8): a bound reading exactly 24 h old is still shown; 1 ms older is not", () => {
  rig().agent("agent1", { ageMs: 24 * H });   // the file's time is exactly NOW - 24 h, on a whole second
  expect(redactManagedClaudeUsage(row, NOW).hintI18n).toEqual({ key: "usage.hint.statusline_token_hours", args: ["agent1", 24] });
  expect(redactManagedClaudeUsage(row, NOW + 1).hintI18n?.key).toBe("usage.hint.claude_token_waiting");   // the same file, 1 ms later
});

it("the freshest bound reading wins across the profile's agents", () => {
  const r = rig(); r.agent("a", { week: 40, ageMs: 2 * H }); r.agent("b", { week: 47, ageMs: 10 * 60_000 });
  expect(meters(redactManagedClaudeUsage(row, NOW))).toEqual(["Session 12", "Weekly 47"]);
});

it("never another token's numbers: another launch, an old revision, another profile's record, a conversation elsewhere, an API key", () => {
  const cases: Array<(r: ReturnType<typeof rig>) => void> = [
    (r) => r.agent("agent1", { launchMatches: false }),
    (r) => r.agent("agent1", { binding: { revision: r.record.revision - 1 } }),
    (r) => r.agent("agent1", { binding: { id: randomUUID() } }),
    (r) => r.agent("agent1", { binding: { profile: "Other" } }),
    (r) => r.agent("agent1", { transcriptHome: join(r.home, "credential-profiles", "claude-code", "Other") }),
  ];
  for (const [i, setup] of cases.entries()) {
    const r = rig(); setup(r);
    expect(redactManagedClaudeUsage(row, NOW).metrics, `case ${i}`).toEqual([]);
  }
  const key = rig("api-key"); key.agent("agent1", { binding: { kind: "api-key" } });
  expect(redactManagedClaudeUsage(row, NOW).metrics).toEqual([]);
  // A replaced token: the record's revision moves on, the running agent's launch is still bound to the old one.
  const swapped = rig(); swapped.agent("agent1");
  swapped.vault.write("work", swapped.record.revision, { kind: "setup-token", value: value + "2" }, actor);
  expect(redactManagedClaudeUsage(row, NOW).metrics).toEqual([]);
});

it("a known-bad token (needs replacement) shows no meters", () => {
  const r = rig(); r.agent("agent1");
  expect(redactManagedClaudeUsage(row, NOW).metrics).toHaveLength(2);
  r.vault.observeRequest("work", r.record.id, r.record.revision, "setup-token", { at: NOW, outcome: "auth-error" });
  expect(r.vault.metadata("work")?.state).toBe("needs-replacement");
  expect(redactManagedClaudeUsage(row, NOW).hintI18n?.key).toBe("usage.hint.claude_managed_source");
  expect(redactManagedClaudeUsage(row, NOW).metrics).toEqual([]);
});

it("#4730 review: with 70 old launch specs piled up, the running launch's (newest, last in readdir order) still counts", () => {
  const r = rig(); r.agent("agent1");
  const dir = join(r.home, "instances", "agent1");
  const [current] = readdirSync(dir).filter((f) => f.startsWith("claude-credential-"));
  // The current spec takes a name that sorts after every old one, so a readdir-order cap would never reach it.
  renameSync(join(dir, current!), join(dir, "claude-credential-ffffffff-ffff-4fff-bfff-ffffffffffff.json"));
  for (let i = 0; i < 70; i++) {
    const f = join(dir, `claude-credential-00000000-0000-4000-8000-${String(i).padStart(12, "0")}.json`);
    writeFileSync(f, JSON.stringify({ binding: { profile: "work", id: r.record.id, revision: r.record.revision, kind: "setup-token" }, env: { AGEND_CLAUDE_LAUNCH_ID: randomUUID() }, ready: true }));
    const at = (NOW - (i + 2) * H) / 1000; utimesSync(f, at, at);
  }
  const names = readdirSync(dir).filter((f) => f.startsWith("claude-credential-"));
  expect(names.length).toBe(71);
  expect(names.sort().at(-1)).toBe("claude-credential-ffffffff-ffff-4fff-bfff-ffffffffffff.json");
  listing.byName = true;                                                       // the current spec is listed last of 71
  try { expect(meters(redactManagedClaudeUsage(row, NOW))).toEqual(["Session 12", "Weekly 44"]); } finally { listing.byName = false; }
});

it("checks only the current token's local record even immediately after a forced batch", async () => {
  const r = rig("setup-token", null);
  const { getUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests } = await import("../src/usage/usage-api.js");
  const { setUsageProvidersForTests } = await import("../src/usage/providers.js");
  const fetch = vi.fn(async () => ({ status: "ok" as const, metrics: [] }));
  const action = vi.fn(async () => false);
  setUsageProvidersForTests([{ id: "claude", name: "Claude", fetch }]);
  try {
    expect((await getUsageSnapshot(true)).providers[0]).toMatchObject({ recordOnly: true, metrics: [] });
    r.agent("worker", { week: 62 });
    const result = await refreshUsageAccount("claude", () => [], () => true, action);
    expect(result?.row.read).toMatchObject({ source: "statusline", result: "unchanged" });
    expect(meters(result!.row)).toEqual(["Session 12", "Weekly 62"]);
    expect(action).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    setUsageProvidersForTests(null);
    setUsageFetcherForTests(null);
  }
});
