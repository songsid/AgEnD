/** M-4728: `agend ls` omitted the CLI header token on its /api/fleet fetch, so the
 * gate answered 401 and every running row fell through to Idle while the
 * dashboard showed the true execution state. */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  enrichLsRowsFromFleetApi,
  fleetApiTokenHeaders,
  lsStatusLabel,
  type LsRow,
} from "../src/ls-rows.js";

const row = (over: Partial<LsRow> = {}): LsRow => ({
  name: "worker", backend: "claude-code", status: "running", teams: [], source: "DC",
  context: null, memMb: null, lastActivity: null, classic: false,
  idle: undefined, state: undefined, ...over,
});

describe("fleet API token headers for ls", () => {
  it("sends the CLI header token when web.token exists", () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-api-"));
    writeFileSync(join(dir, "web.token"), "  secret-token-123  \n");
    expect(fleetApiTokenHeaders(dir)).toEqual({ "X-Agend-Token": "secret-token-123" });
  });
  it("sends nothing when web.token is missing", () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-api-"));
    expect(fleetApiTokenHeaders(dir)).toEqual({});
  });
});

describe("ls enrichment from /api/fleet", () => {
  // A mid-reply agent: the API says working, so the State column must too.
  const workingApi = () =>
    new Response(JSON.stringify({ instances: [{ name: "worker", status: "running", idle: false, state: "working" }] }));

  it("carries the header token and applies a working state", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-api-"));
    writeFileSync(join(dir, "web.token"), "tok");
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => workingApi());
    const rows = [row()];
    await enrichLsRowsFromFleetApi(rows, { port: 19280, dataDir: dir, classicNames: new Set(), fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [, init] = fetchImpl.mock.calls[0]!;
    expect((init!.headers as Record<string, string>)["X-Agend-Token"]).toBe("tok");
    expect(rows[0]).toMatchObject({ idle: false, state: "working" });
    expect(lsStatusLabel(rows[0].status, rows[0].idle, rows[0].state)).toBe("Working");
  });

  it("leaves rows untouched when the API refuses (401, no credential)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-api-"));
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => new Response(JSON.stringify({ error: "No session" }), { status: 401 }));
    const rows = [row()];
    await enrichLsRowsFromFleetApi(rows, { port: 19280, dataDir: dir, classicNames: new Set(), fetchImpl: fetchImpl as unknown as typeof fetch });
    const [, init] = fetchImpl.mock.calls[0]!;
    expect(init!.headers).toEqual({});
    expect(rows[0]).toMatchObject({ idle: undefined, state: undefined });
  });
});
