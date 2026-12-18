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
  validLsFleetPort,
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

  it("ignores a non-2xx body even when shaped like instances", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-api-"));
    const body = JSON.stringify({ instances: [
      { name: "worker", status: "running", idle: false, state: "working" },
      { name: "room", status: "running", idle: false, state: "working", classic: true, channelId: "-100" },
    ] });
    const fetchImpl = vi.fn(async (): Promise<Response> => new Response(body, { status: 503 }));
    const classicNames = new Set<string>();
    const rows = [row({ status: "paused", idle: true, state: "idle" })];
    await enrichLsRowsFromFleetApi(rows, { port: 19280, dataDir: dir, classicNames, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ status: "paused", idle: true, state: "idle" });
    expect(classicNames.size).toBe(0);
  });

  it("pins the exact loopback URL and never follows redirects", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ls-api-"));
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit): Promise<Response> => new Response(JSON.stringify({ instances: [] })));
    const rows = [row()];
    await enrichLsRowsFromFleetApi(rows, { port: "19280", dataDir: dir, classicNames: new Set(), fetchImpl: fetchImpl as unknown as typeof fetch });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe("http://127.0.0.1:19280/api/fleet");
    expect(init!.redirect).toBe("error");
  });

  it.each([0, -1, 65536, 19280.5, NaN, "abc", "19x", "", null, undefined, {}, [19280]])("never fetches for malformed port %p", async (port) => {
    const dir = mkdtempSync(join(tmpdir(), "ls-api-"));
    const fetchImpl = vi.fn(async (): Promise<Response> => new Response(JSON.stringify({ instances: [] })));
    const rows = [row()];
    await enrichLsRowsFromFleetApi(rows, { port, dataDir: dir, classicNames: new Set(), fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(rows[0]).toMatchObject({ idle: undefined, state: undefined });
  });

  it("accepts valid ports", () => {
    expect(validLsFleetPort(1)).toBe(1);
    expect(validLsFleetPort(65535)).toBe(65535);
    expect(validLsFleetPort("19280")).toBe(19280);
    expect(validLsFleetPort(0)).toBeNull();
  });
});
