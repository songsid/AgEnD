/** S-483: "AgEnD Desktop" in a sign-in notice only for a sign-in that came straight from this computer. Real: the sign-in route over a real local socket. */
import { afterEach, describe, expect, it } from "vitest";
import { createServer, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { handleAuthRequest } from "../src/auth-api.js";
import { WebLoginCodes } from "../src/web-login.js";
import { bindGatewayRequest } from "../src/web-request-context.js";
import { WebSessionStore, tokenEpoch } from "../src/web-session.js";

const TOKEN = "c".repeat(48), LINK = "a".repeat(32), PUBLIC = "https://sample.trycloudflare.com";
const APP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36 AgEnDDesktop/1";
const servers: Server[] = [];
afterEach(async () => { for (const s of servers.splice(0)) await new Promise<void>(r => { s.closeAllConnections?.(); s.close(() => r()); }); });

async function signIn(headers: Record<string, string> = {}, viaLink = false): Promise<{ status: number; label: string | undefined }> {
  const sessions = new WebSessionStore(), codes = new WebLoginCodes();
  const ctx = { webToken: TOKEN, webSessions: sessions, webLoginCodes: codes, logger: { info() {}, warn() {}, debug() {}, error() {} }, confirmPublicWebLogin: async () => {} } as never;
  const server = createServer((req, res) => {
    if (viaLink) bindGatewayRequest(req, { surface: "gateway", exposureId: LINK, expectedOrigin: PUBLIC, isCurrent: () => true } as never);
    if (!handleAuthRequest(req, res, new URL(req.url ?? "/", `http://${req.headers.host}`), ctx)) { res.writeHead(404); res.end(); }
  });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const here = `127.0.0.1:${(server.address() as AddressInfo).port}`, host = headers.host ?? here;
  const issued = codes.issue({ epoch: tokenEpoch(TOKEN), audience: viaLink ? LINK : "local", ...(viaLink ? { owner: { adapterId: "owner", userId: "admin", chatId: "G" } } : {}) } as never);
  const payload = JSON.stringify({ code: issued.display });
  const status = await new Promise<number>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port: (server.address() as AddressInfo).port, path: "/auth/login", method: "POST",
      headers: { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), origin: viaLink ? PUBLIC : `http://${host}`, "user-agent": APP, ...headers, host } }, res => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
    req.on("error", reject); req.end(payload);
  });
  return { status, label: sessions.list()[0]?.label };
}

describe("what a sign-in with the desktop app's name is called", () => {
  it("straight from this computer: AgEnD Desktop", async () => expect(await signIn()).toEqual({ status: 200, label: "AgEnD Desktop on Windows" }));
  it("through the public link: the browser's name", async () => expect(await signIn({ host: "sample.trycloudflare.com" }, true)).toEqual({ status: 200, label: "Chrome on Windows" }));
  it("through the public link, also when the request reaches AgEnD under this computer's own address", async () => expect(await signIn({}, true)).toEqual({ status: 200, label: "Chrome on Windows" }));
  it.each([{ "x-forwarded-proto": "http" }, { "x-real-ip": "203.0.113.9" }, { via: "1.1 proxy" }])("with a proxy's mark %j: the browser's name", async mark =>
    expect((await signIn(mark as unknown as Record<string, string>)).label).toBe("Chrome on Windows"));
  it("under another host's name: the browser's name", async () => expect((await signIn({ host: "pc.example:19280" })).label).toBe("Chrome on Windows"));
  it("without the app's mark: the browser's name", async () => expect((await signIn({ "user-agent": APP.replace(" AgEnDDesktop/1", "") })).label).toBe("Chrome on Windows"));
});
