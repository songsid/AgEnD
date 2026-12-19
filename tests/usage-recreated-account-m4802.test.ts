/**
 * M-4802 (usage spec §8 races): a named account deleted and recreated under the same name while its usage read is in
 * flight. The read began with the old login's token; the answer must never be shown as the new account's. fleet.yaml is
 * untouched (an account is its own folder), so the snapshot's config key does not change: only a login binding can tell.
 * The usage API is a stub that answers each token with its own numbers; every token is a dummy.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getUsageSnapshot, refreshUsageAccount, setUsageFetcherForTests } from "../src/usage/usage-api.js";
import { setUsageProvidersForTests } from "../src/usage/providers.js";
import { credentialProfileHome } from "../src/backend/credential-profile.js";

const ENV_KEYS = ["HOME", "AGEND_HOME", "CLAUDE_CONFIG_DIR", "CLAUDE_HOME", "CLAUDE_CODE_OAUTH_TOKEN", "USER"] as const;
const saved: Record<string, string | undefined> = {};
let root = "", agend = "", held: (() => void) | null = null, holdToken = "";
const USED: Record<string, number> = { "dummy-old": 81, "dummy-new": 7, "dummy-shared": 11 };

beforeEach(() => {
  for (const k of ENV_KEYS) saved[k] = process.env[k];
  root = mkdtempSync(join(tmpdir(), "agend-usage-m4802-")); agend = join(root, "agend"); mkdirSync(agend, { recursive: true });
  process.env.HOME = root; process.env.AGEND_HOME = agend; process.env.CLAUDE_HOME = join(root, "shared-claude");
  delete process.env.CLAUDE_CODE_OAUTH_TOKEN; delete process.env.CLAUDE_CONFIG_DIR;
  writeFileSync(join(agend, "fleet.yaml"), [
    "instances:", "  dev:", `    working_directory: ${JSON.stringify(join(root, "w"))}`, "    backend: claude-code",
    "    backend_options:", "      claude-code:", "        credential_profile: work", ""].join("\n"));
  held = null; holdToken = "";
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
    const token = init.headers.Authorization.replace(/^Bearer /, "");
    if (token === holdToken) await new Promise<void>(r => { held = r; });
    return { ok: true, status: 200, json: async () => ({ five_hour: { utilization: USED[token] ?? 99, resets_at: null } }) };
  }));
  setUsageProvidersForTests(null); setUsageFetcherForTests(null);
});
afterEach(() => {
  vi.useRealTimers(); vi.unstubAllGlobals(); setUsageProvidersForTests(null); setUsageFetcherForTests(null);
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  rmSync(root, { recursive: true, force: true });
});

const login = (accessToken: string) => {
  const dir = credentialProfileHome(agend, "claude-code", "work");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ".credentials.json"), JSON.stringify({ claudeAiOauth: { accessToken, subscriptionType: "team", rateLimitTier: "default" } }));
  return dir;
};
const recreate = (accessToken: string) => { rmSync(credentialProfileHome(agend, "claude-code", "work"), { recursive: true, force: true }); login(accessToken); };
const used = (row: { metrics?: Array<{ used?: number }> } | undefined) => row?.metrics?.[0]?.used ?? null;
const until = async (test: () => boolean) => { for (let i = 0; i < 200 && !test(); i++) await new Promise(r => setTimeout(r, 5)); };

it("a full round: the old login's answer never becomes the recreated account's numbers", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  login("dummy-old"); holdToken = "dummy-old";
  const round = getUsageSnapshot(true);
  await until(() => held !== null);
  recreate("dummy-new");             // removed and added again under the same name while the request is out
  held!();
  const row = (await round).providers.find(p => p.id === "claude:work");
  expect(used(row)).not.toBe(81);
  expect(row?.metrics?.length ?? 0).toBe(0);   // this round shows no numbers for it, never the removed account's
  holdToken = "";
  vi.setSystemTime(Date.now() + 31_000);   // past the forced read's 30 s floor
  expect(used((await getUsageSnapshot(true)).providers.find(p => p.id === "claude:work"))).toBe(7);
});

it("a row's refresh: the old login's answer is not applied to the recreated account", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  login("dummy-old");
  await getUsageSnapshot(true);       // the snapshot the press refreshes
  vi.setSystemTime(Date.now() + 31_000);   // past the forced read's 30 s floor
  holdToken = "dummy-old";
  const press = refreshUsageAccount("claude:work", () => ["claude", "claude:work"], () => true);
  await until(() => held !== null);
  recreate("dummy-new");
  held!();
  const result = await press;
  expect(used(result?.row)).not.toBe(81);
  expect(used((await getUsageSnapshot()).providers.find(p => p.id === "claude:work"))).not.toBe(81);
});

// M-4802, the second race: two results in the same millisecond. Order, never the clock, decides which one stays. A row
// press waits for a full round in flight (and a round for a press); with the clock frozen, the second then falls inside
// the first's 30 s floor and reads nothing: it answers with what the first wrote. Nothing older ever lands last.
describe("results in the same millisecond", () => {
  const value = (row: { metrics?: Array<{ used?: number }> } | undefined) => row?.metrics?.[0]?.used ?? null;
  const grok = (payload: { providers: Array<{ id: string; metrics: Array<{ used?: number }> }> }) => payload.providers.find(p => p.id === "grok");
  const gated = () => {
    const answers: number[] = [], gates: Array<() => void> = [];
    const fetch = vi.fn(async () => {
      const n = gates.length;
      await new Promise<void>(r => gates.push(r));
      return { status: "ok" as const, metrics: [{ label: "Weekly", type: "percent" as const, used: answers[n] ?? -1 }] };
    });
    return { answers, gates, fetch };
  };
  it.each(["a press during a full round", "a full round during a press"])("%s: the later answer is the newer reading, with the clock frozen", async (order) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.UTC(2030, 0, 1, 6, 0));
    const p = gated();
    setUsageProvidersForTests([{ id: "grok", name: "Grok", fetch: p.fetch }]);
    p.answers.push(10, 20, 30);
    const warm = getUsageSnapshot(true, ["grok"]);
    await until(() => p.gates.length === 1); p.gates[0]!();
    expect(value(grok(await warm))).toBe(10);
    vi.setSystemTime(Date.now() + 31_000);   // past the warm read's floor; from here the clock stands still
    const round = () => getUsageSnapshot(true, ["grok"]).then(grok);
    const press = () => refreshUsageAccount("grok", () => ["grok"], () => true).then(r => r?.row);
    const first = order === "a press during a full round" ? round() : press();
    await until(() => p.gates.length === 2);
    const second = order === "a press during a full round" ? press() : round();
    await new Promise(r => setTimeout(r, 20));
    expect(p.gates).toHaveLength(2);         // the second waits for the first
    p.gates[1]!();
    expect(value(await first)).toBe(20);
    expect(value(await second)).toBe(20);    // same millisecond, inside the floor: the newer reading, never 10
    expect(value(grok(await getUsageSnapshot(false, ["grok"])))).toBe(20);
    expect(p.fetch).toHaveBeenCalledTimes(2);
  });
});
