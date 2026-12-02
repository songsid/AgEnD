/**
 * M-4084 (the user, 12/2): a Claude profile signed in by setup-token showed no subscription meters (Han2). The usage API
 * needs a scope such a token lacks; its own agents' statuslines carry the 5-hour and weekly windows. They count only when
 * provably this token's: the reading's `_agendLaunchId` names a launch spec in the same instance folder bound to the
 * profile's current record (id, revision), and the conversation is under the profile's `projects/`. Up to 24 hours old,
 * windows that reset since dropped, always with when it was last seen. No API call, no token value read.
 */
import { afterEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ClaudeCredentialVault } from "../src/claude-credential-vault.js";
import { fetchClaudeUsage, redactManagedClaudeUsage, type ProviderUsage } from "../src/usage/providers.js";

const dirs: string[] = [], vaults: ClaudeCredentialVault[] = [];
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); for (const v of vaults.splice(0)) v.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const actor = { adapterId: "host", userId: "operator" }, value = "synthetic-" + "x".repeat(48);
const NOW = Date.now(), H = 3_600_000;

function rig(kind: "setup-token" | "api-key" = "setup-token") {
  const home = mkdtempSync(join(tmpdir(), "claude-token-meter-")); dirs.push(home);
  vi.stubEnv("HOME", home); vi.stubEnv("AGEND_HOME", home); vi.stubEnv("CLAUDE_CONFIG_DIR", join(home, "claude"));
  writeFileSync(join(home, "fleet.yaml"), "defaults: {}\ninstances: {}\n");
  const vault = new ClaudeCredentialVault(home); vaults.push(vault);
  const record = vault.write("Han2", 0, { kind, value }, actor);
  const profileHome = join(home, "credential-profiles", "claude-code", "Han2");
  /** An agent's statusline and its launch spec (references only, as the real ones). */
  const agent = (name: string, o: { five?: number; week?: number; fiveReset?: number; weekReset?: number; ageMs?: number; launchMatches?: boolean;
    binding?: Partial<{ profile: string; id: string; revision: number; kind: string }>; transcriptHome?: string } = {}) => {
    const dir = join(home, "instances", name); mkdirSync(dir, { recursive: true });
    const launch = randomUUID();
    const binding = { home, profile: "Han2", id: record.id, revision: record.revision, kind: "setup-token", ...o.binding };
    writeFileSync(join(dir, `claude-credential-${randomUUID()}.json`), JSON.stringify({ binding, env: { AGEND_CLAUDE_LAUNCH_ID: o.launchMatches === false ? randomUUID() : launch, CLAUDE_CONFIG_DIR: profileHome }, ready: true }));
    const file = join(dir, "statusline.json");
    writeFileSync(file, JSON.stringify({
      transcript_path: join(o.transcriptHome ?? profileHome, "projects", "-work", "s.jsonl"), _agendLaunchId: launch,
      rate_limits: { five_hour: { used_percentage: o.five ?? 12, resets_at: Math.floor((o.fiveReset ?? NOW + 2 * H) / 1000) }, seven_day: { used_percentage: o.week ?? 44, resets_at: Math.floor((o.weekReset ?? NOW + 50 * H) / 1000) } },
    }));
    const at = (NOW - (o.ageMs ?? 5 * 60_000)) / 1000; utimesSync(file, at, at);
  };
  return { home, vault, record, agent, profileHome };
}
const row = { id: "claude:Han2", name: "Claude", profile: "Han2", status: "ok", metrics: [] } as unknown as ProviderUsage;
const meters = (p: { metrics: Array<{ label: string; used?: number }> }) => p.metrics.map((m) => `${m.label} ${m.used}`);

it("a setup-token profile shows its agent's 5h and weekly meters, with reset times and when they were last seen; no API call", async () => {
  const r = rig(); r.agent("dev1", { five: 12, week: 44 });
  const fetch = vi.fn(() => { throw Error("no provider calls allowed"); }); vi.stubGlobal("fetch", fetch);
  const out = redactManagedClaudeUsage(row, NOW);
  expect(meters(out)).toEqual(["Session 12", "Weekly 44"]);
  expect(out.metrics.every((m) => typeof m.resetsAt === "string")).toBe(true);
  expect(Math.abs(Date.parse(out.observedAt!) - (NOW - 300_000))).toBeLessThan(2000);
  expect(out.hintI18n).toEqual({ key: "usage.hint.statusline_token_minutes", args: ["dev1", 5] });
  expect(out.hint).toContain("Last seen 5m ago on dev1's statusline");
  expect(JSON.stringify(out)).not.toContain(value);
  // The fetch path (get_usage and Settings) lands on the same row.
  const fetched = await fetchClaudeUsage(join(r.profileHome), { profile: "Han2" });
  expect(meters(fetched)).toEqual(["Session 12", "Weekly 44"]);
  expect(fetch).not.toHaveBeenCalled();
});

it("hours old: still shown up to 24 h with the age in hours; a window that reset since is dropped; older than 24 h: none", () => {
  const r = rig(); r.agent("dev1", { ageMs: 5 * H, fiveReset: NOW - H });
  const out = redactManagedClaudeUsage(row, NOW);
  expect(meters(out)).toEqual(["Weekly 44"]);
  expect(out.hintI18n).toEqual({ key: "usage.hint.statusline_token_hours", args: ["dev1", 5] });
  const old = rig(); old.agent("dev1", { ageMs: 25 * H });
  expect(redactManagedClaudeUsage(row, NOW).hintI18n?.key).toBe("usage.hint.claude_managed_source");
});

it("the freshest bound reading wins across the profile's agents", () => {
  const r = rig(); r.agent("a", { week: 40, ageMs: 2 * H }); r.agent("b", { week: 47, ageMs: 10 * 60_000 });
  expect(meters(redactManagedClaudeUsage(row, NOW))).toEqual(["Session 12", "Weekly 47"]);
});

it("never another token's numbers: another launch, an old revision, another profile's record, a conversation elsewhere, an API key", () => {
  const cases: Array<(r: ReturnType<typeof rig>) => void> = [
    (r) => r.agent("dev1", { launchMatches: false }),
    (r) => r.agent("dev1", { binding: { revision: r.record.revision - 1 } }),
    (r) => r.agent("dev1", { binding: { id: randomUUID() } }),
    (r) => r.agent("dev1", { binding: { profile: "Other" } }),
    (r) => r.agent("dev1", { transcriptHome: join(r.home, "credential-profiles", "claude-code", "Other") }),
  ];
  for (const [i, setup] of cases.entries()) {
    const r = rig(); setup(r);
    expect(redactManagedClaudeUsage(row, NOW).metrics, `case ${i}`).toEqual([]);
  }
  const key = rig("api-key"); key.agent("dev1", { binding: { kind: "api-key" } });
  expect(redactManagedClaudeUsage(row, NOW).metrics).toEqual([]);
  // A replaced token: the record's revision moves on, the running agent's launch is still bound to the old one.
  const swapped = rig(); swapped.agent("dev1");
  swapped.vault.write("Han2", swapped.record.revision, { kind: "setup-token", value: value + "2" }, actor);
  expect(redactManagedClaudeUsage(row, NOW).metrics).toEqual([]);
});
