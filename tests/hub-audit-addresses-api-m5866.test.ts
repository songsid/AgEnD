import { afterEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import type { IncomingMessage } from "node:http";
import { handleSettingsRequest } from "../src/settings-api.js";
import { createSettingsReplay } from "../src/settings-request-capability.js";
import { SettingsExecution } from "../src/settings-transaction.js";
import { bindGatewayRequest } from "../src/web-request-context.js";

const path = "/api/settings/hub/audit-addresses", input = { on: true, revision: 1 }, view = { on: false, revision: 1, changedAt: null, deleting: false };
const caps: SettingsExecution[] = [];
afterEach(() => { for (const cap of caps.splice(0)) cap.close(); });
async function call(o: { method?: string; replay?: boolean; admin?: boolean; gateway?: boolean; absent?: boolean;
  json?: unknown; overLink?: boolean; localAdmin?: () => boolean; meanwhile?: (ctx: any, cap: SettingsExecution) => void } = {}) {
  const body = Buffer.from(JSON.stringify("json" in o ? o.json : input)), method = o.method ?? "PUT";
  const cap = new SettingsExecution({ current: () => true, snapshot: () => null }); caps.push(cap);
  const req = o.replay ? createSettingsReplay({ method, url: path, body, binding: "owner", ...(o.overLink ? { requester: { handle: "h", label: "Anna", overLink: true as const } } : {}), localAdmin: o.localAdmin ?? (() => o.admin !== false) }, cap)
    : Object.assign(new EventEmitter(), { method, url: path, headers: o.admin === false ? { cookie: "__Host-agend_hub_fake=not-a-host-session" } : { "x-agend-token": "tok" } }) as unknown as IncomingMessage;
  if (o.gateway) bindGatewayRequest(req, { surface: "gateway", exposureId: "scratch", expectedOrigin: "https://scratch.invalid", isCurrent: () => true });
  const control = { read: vi.fn(() => view), turn: vi.fn(async (on: boolean, revision: number, _by: unknown, apply: (change: () => void) => void) => {
    if (revision !== 1) throw new Error("conflict");
    let turned = false; apply(() => { turned = true; }); return { ...view, on: turned && on, revision: 2 }; }) };
  const ctx = { webToken: "tok", webSessions: null, fleetConfig: { defaults: {}, instances: {} }, logger: { warn: vi.fn() }, hubAuditAddresses: () => o.absent ? null : control };
  const response = await new Promise<{ status: number; body: any }>(resolve => {
    let status = 0;
    const res = { writeHead(v: number) { status = v; }, setHeader() {}, end(v: string) { resolve({ status, body: JSON.parse(v) }); } };
    expect(handleSettingsRequest(req, res as never, new URL(path, "http://localhost"), ctx as never)).toBe(true);
    o.meanwhile?.(ctx, cap);
    if (!o.replay) { req.emit("data", body); req.emit("end"); }
  });
  return { ...response, control };
}
describe("the Hub host's Settings: full IP addresses in the audit log", () => {
  it("only the host's administrator reads it; without a recorder there is nothing to turn on, and no error", async () => {
    expect(await call({ method: "GET" })).toMatchObject({ status: 200, body: { addresses: view } });
    expect(await call({ method: "GET", admin: false })).toMatchObject({ status: 403 });
    expect(await call({ method: "GET", absent: true })).toMatchObject({ status: 200, body: { ok: true, addresses: null } });
  });
  it("changes only as a confirmed change of the host's administrator, not with a token or a body", async () => {
    for (const options of [{}, { replay: true, admin: false }, { replay: true, gateway: true }]) {
      const r = await call(options); expect(r.status).toBe(403); expect(r.control.turn).not.toHaveBeenCalled();
    }
    const r = await call({ replay: true }); expect(r).toMatchObject({ status: 200, body: { ok: true, addresses: { on: true, revision: 2 } } });
    expect(r.control.turn).toHaveBeenCalledWith(true, 1, null, expect.any(Function));
    expect((await call({ replay: true, overLink: true })).control.turn).toHaveBeenCalledWith(true, 1, { who: "Anna" }, expect.any(Function));
  });
  it("asks again at the change itself, and says what was wrong", async () => {
    const localAdmin = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    expect(await call({ replay: true, localAdmin })).toMatchObject({ status: 503, body: { ok: false, error: "unavailable" } });
    expect(await call({ replay: true, meanwhile: ctx => { ctx.hubAuditAddresses = () => null; } })).toMatchObject({ status: 503, body: { error: "unavailable" } });
    expect((await call({ replay: true, meanwhile: (_ctx, cap) => cap.cancel() })).status).toBe(503);
    expect(await call({ replay: true, absent: true })).toMatchObject({ status: 503, body: { error: "unavailable" } });
    expect(await call({ replay: true, json: { on: false, revision: 7 } })).toMatchObject({ status: 409, body: { error: "conflict" } });
    for (const json of [{ on: 1, revision: 1 }, { on: true }, { on: true, revision: 0 }, { on: true, revision: 1, who: "x" }, [], null]) expect(await call({ replay: true, json })).toMatchObject({ status: 400, body: { error: "invalid" } });
  });
});
