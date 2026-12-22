import { expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  getUsageSnapshot, handleUsageRequest, onUsageSnapshot, setUsageFetcherForTests, type UsageApiContext, type UsagePayload,
} from "../src/usage/usage-api.js";
import { fetchCodexUsage, setUsageProvidersForTests } from "../src/usage/providers.js";

const ctx: UsageApiContext = {
  fleetConfig: { defaults: {}, instances: {} } as unknown as UsageApiContext["fleetConfig"],
  logger: { debug() {}, info() {}, warn() {}, error() {} } as unknown as UsageApiContext["logger"],
};
async function get(path: string, context = ctx): Promise<UsagePayload> {
  let body = "";
  const done = new Promise<void>(resolve => {
    const res = { writeHead() { return res; }, end(b?: string) { body = b ?? ""; resolve(); } } as unknown as ServerResponse;
    handleUsageRequest({ method: "GET" } as IncomingMessage, res, new URL(path, "http://localhost:19280"), context);
  });
  await done;
  return JSON.parse(body);
}

it("keeps the middle card on failure and login rotation, without exposing the retired reading", async () => {
  const home = mkdtempSync(join(tmpdir(), "usage-order-"));
  const file = join(home, "auth.json");
  const login = (access_token: string) => writeFileSync(file, JSON.stringify({ tokens: { access_token } }));
  const peer = (id: string) => ({ id, name: id, fetch: async () => ({ status: "ok" as const, metrics: [] }) });
  vi.stubEnv("AGEND_HOME", home);
  vi.stubEnv("CODEX_HOME", home);
  vi.useFakeTimers({ toFake: ["Date"] });
  setUsageFetcherForTests(null);
  setUsageProvidersForTests([peer("left"), { id: "codex", name: "Codex", fetch: () => fetchCodexUsage(home) }, peer("right")]);
  let status = 200;
  let rotate = false;
  vi.stubGlobal("fetch", async () => {
    if (rotate) login("second");
    return { ok: status === 200, status, json: async () => ({ credits: { balance: 10 } }) };
  });
  const refresh = () => {
    vi.setSystemTime(Date.now() + 31_000);
    return get("/api/ai-usage?force=1");
  };
  const ids = (d: UsagePayload) => d.providers.map(p => p.id);
  const observed: string[][] = [];
  const stop = onUsageSnapshot(d => observed.push(ids(d)));
  try {
    login("first");
    const good = await refresh();
    status = 503;
    const failed = await refresh();
    rotate = true;
    const changed = await refresh();
    expect(ids(await getUsageSnapshot())).toEqual(["left", "right"]);
    expect(observed.at(-1)).toEqual(["left", "right"]);
    const restricted = { ...ctx, getActiveUsageProviderIds: () => new Set(["left", "right"]) };
    expect(ids(await get("/api/ai-usage", restricted))).toEqual(["left", "right"]);
    expect(ids(await get("/api/ai-usage", { ...restricted, accountUsageForPanel: (_req, _url, _rows, admin) => admin() })))
      .toEqual(["left", "codex", "right"]);
    rotate = false;
    status = 200;
    const recovered = await refresh();
    expect([good, failed, changed, recovered].map(ids)).toEqual(Array(4).fill(["left", "codex", "right"]));
    expect(failed.providers[1]).toMatchObject({ stale: true });
    expect(changed.providers[1]).toMatchObject({ status: "error", metrics: [] });
    expect(recovered.providers[1]?.metrics.length).toBeGreaterThan(0);
    login("third");
    expect((await get("/api/ai-usage")).providers[1]).toMatchObject({ status: "error", metrics: [] });
    unlinkSync(file);
    expect(ids(await get("/api/ai-usage"))).toEqual(["left", "right"]);
  } finally {
    stop();
    setUsageProvidersForTests(null);
    setUsageFetcherForTests(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  }
});
