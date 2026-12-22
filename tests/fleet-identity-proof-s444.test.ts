/**
 * S-444 (M-5204): the fleet proves who it is to a program on the same computer.
 *
 * Real: the calculation (fleet-identity-proof.ts), and the real auth routes (handleAuthRequest) over a real HTTP
 * socket, with this process's own lock record set as a starting fleet sets it. "Not this computer" is what
 * classifyWebPeer calls it: a Host that is not a loopback name, or a forwarding header.
 */
import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { createServer, request, type Server } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { bypassesWebGate, handleAuthRequest, isAuthPath } from "../src/auth-api.js";
import { FLEET_IDENTITY_PATH, FLEET_IDENTITY_PURPOSE, fleetIdentityProof, isFleetIdentityChallenge, newFleetIdentityChallenge, verifyFleetIdentityProof, type FleetIdentityFacts } from "../src/fleet-identity-proof.js";
import { setProcessFleetLock, type FleetLockHandle } from "../src/fleet-lock.js";
import { bindGatewayRequest } from "../src/web-request-context.js";

const TOKEN = "identity-test-web-token-0123456789abcdef0123456789";
const NONCE = "a1".repeat(16);
const FACTS: FleetIdentityFacts = { port: 19280, challenge: "c0".repeat(32), nonce: NONCE, pid: 4242 };

describe("the calculation", () => {
  it("is 64 hex digits, the same for the same facts, and verifies", () => {
    const proof = fleetIdentityProof(TOKEN, FACTS);
    expect(proof).toMatch(/^[0-9a-f]{64}$/);
    expect(fleetIdentityProof(TOKEN, { ...FACTS })).toBe(proof);
    expect(verifyFleetIdentityProof(TOKEN, FACTS, proof)).toBe(true);
  });

  it("is exactly this: HMAC-SHA-256 with the token over purpose, port, challenge, nonce and pid, each after its length", () => {
    // Written out a second time, here, from the description alone: the asker's side may be another program one day.
    const part = (text: string): Buffer => { const length = Buffer.alloc(4); length.writeUInt32BE(Buffer.byteLength(text)); return Buffer.concat([length, Buffer.from(text, "utf8")]); };
    const byHand = createHmac("sha256", TOKEN).update(Buffer.concat(["AgEnD fleet identity proof v1", "19280", FACTS.challenge, NONCE, "4242"].map(part))).digest("hex");
    expect(fleetIdentityProof(TOKEN, FACTS)).toBe(byHand);
    // Without the purpose it is another value: the purpose is part of what is signed.
    const withoutPurpose = createHmac("sha256", TOKEN).update(Buffer.concat(["19280", FACTS.challenge, NONCE, "4242"].map(part))).digest("hex");
    expect(fleetIdentityProof(TOKEN, FACTS)).not.toBe(withoutPurpose);
  });

  it("fails for a wrong token, port, nonce, pid or challenge", () => {
    const proof = fleetIdentityProof(TOKEN, FACTS);
    expect(verifyFleetIdentityProof(`${TOKEN}x`, FACTS, proof)).toBe(false);
    expect(verifyFleetIdentityProof(TOKEN, { ...FACTS, port: 19281 }, proof)).toBe(false);
    expect(verifyFleetIdentityProof(TOKEN, { ...FACTS, nonce: "b2".repeat(16) }, proof)).toBe(false);
    expect(verifyFleetIdentityProof(TOKEN, { ...FACTS, pid: 4243 }, proof)).toBe(false);
    expect(verifyFleetIdentityProof(TOKEN, { ...FACTS, challenge: "c1".repeat(32) }, proof)).toBe(false);
  });

  it("gives different proofs for facts whose texts only join to the same string", () => {
    // Without a length before each part, port 12 with pid 345 and port 123 with pid 45 could read alike.
    const proofs = new Set([
      fleetIdentityProof(TOKEN, { ...FACTS, port: 12, pid: 345 }), fleetIdentityProof(TOKEN, { ...FACTS, port: 123, pid: 45 }),
      fleetIdentityProof(TOKEN, { ...FACTS, port: 1234, pid: 5 }),
      fleetIdentityProof(TOKEN, { ...FACTS, challenge: "ab".repeat(16), nonce: "ab".repeat(17) }), fleetIdentityProof(TOKEN, { ...FACTS, challenge: "ab".repeat(17), nonce: "ab".repeat(16) }),
    ]);
    expect(proofs.size).toBe(5);
    // And the purpose is part of what is signed: the same key and bytes without it give something else.
    expect(FLEET_IDENTITY_PURPOSE).toBe("AgEnD fleet identity proof v1");
  });

  it("refuses to sign nonsense, and says no to a proof that is not a proof", () => {
    for (const bad of [{ ...FACTS, port: 0 }, { ...FACTS, port: 65536 }, { ...FACTS, port: 1.5 }, { ...FACTS, pid: 1 }, { ...FACTS, pid: -3 }, { ...FACTS, nonce: "" }, { ...FACTS, nonce: "n".repeat(257) },
      { ...FACTS, challenge: "c0".repeat(15) }, { ...FACTS, challenge: "C0".repeat(32) }, { ...FACTS, challenge: "c".repeat(33) }]) {
      expect(() => fleetIdentityProof(TOKEN, bad)).toThrow(TypeError);
      expect(verifyFleetIdentityProof(TOKEN, bad, fleetIdentityProof(TOKEN, FACTS))).toBe(false);
    }
    expect(() => fleetIdentityProof("", FACTS)).toThrow(TypeError);
    const proof = fleetIdentityProof(TOKEN, FACTS);
    // Every digit counts: one that differs only at its end, and one that only begins alike, are not the proof.
    const lastOther = proof.slice(0, 63) + (proof.endsWith("0") ? "1" : "0");
    const beginsAlike = proof.slice(0, 8) + (proof[8] === "f" ? "0" : "f").repeat(56);
    for (const notProof of [undefined, null, 5, "", proof.slice(0, 63), `${proof}0`, proof.toUpperCase(), proof.replace(/.$/, "g"), [proof], { proof }, lastOther, beginsAlike]) {
      expect(verifyFleetIdentityProof(TOKEN, FACTS, notProof)).toBe(false);
    }
  });

  it("knows a challenge: 32 to 128 lower-case hex digits, an even number, and makes one of 256 bits", () => {
    for (const good of ["0f".repeat(16), "0f".repeat(64), newFleetIdentityChallenge()]) expect(isFleetIdentityChallenge(good)).toBe(true);
    for (const bad of ["0f".repeat(15), "0f".repeat(65), "0F".repeat(16), `${"0f".repeat(16)}0`, "zz".repeat(16), "", 5, null, undefined, ["0f".repeat(16)]]) expect(isFleetIdentityChallenge(bad)).toBe(false);
    expect(newFleetIdentityChallenge()).toMatch(/^[0-9a-f]{64}$/);
    expect(newFleetIdentityChallenge()).not.toBe(newFleetIdentityChallenge());
  });
});

const servers: Server[] = [];
afterEach(async () => {
  setProcessFleetLock(undefined as unknown as FleetLockHandle);
  for (const s of servers.splice(0)) await new Promise<void>(r => { s.closeAllConnections?.(); s.close(() => r()); });
});

const lockOf = (record: Partial<FleetLockHandle["record"]> = {}): FleetLockHandle =>
  ({ path: "/scratch/fleet.lock", serialized: "", record: { pid: process.pid, nonce: NONCE, createdAt: "2026-12-23T00:00:00.000Z", ...record } });

interface Answer { status: number; type: string; cache: string; text: string; cors: string[] }
async function fleet(opts: { token?: string | null; viaLink?: boolean } = {}) {
  const ctx = { webToken: opts.token === undefined ? TOKEN : opts.token, webSessions: null, webLoginCodes: null, logger: { info() {}, warn() {}, debug() {}, error() {} } } as never;
  const server = createServer((req, res) => {
    if (opts.viaLink) bindGatewayRequest(req, { exposureId: "x" } as never);
    if (!handleAuthRequest(req, res, new URL(req.url ?? "/", `http://${req.headers.host}`), ctx)) { res.writeHead(404); res.end(); }
  });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const send = (path: string, payload: string, headers: Record<string, string> = {}, method = "POST") => new Promise<Answer>((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, headers: { host: `127.0.0.1:${port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), ...headers } }, res => {
      let text = ""; res.on("data", c => { text += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, type: String(res.headers["content-type"] ?? ""), cache: String(res.headers["cache-control"] ?? ""), text,
        cors: Object.keys(res.headers).filter(name => name.startsWith("access-control-")) }));
    });
    req.on("error", reject); req.end(payload);
  });
  const ask = (challenge: unknown, headers: Record<string, string> = {}, method = "POST") => send(FLEET_IDENTITY_PATH, JSON.stringify({ challenge }), headers, method);
  return { port, send, ask, unknown: () => send("/auth/no-such-thing", "{}") };
}

describe("the route", () => {
  it("answers a challenge from this computer with the proof and nothing else", async () => {
    setProcessFleetLock(lockOf());
    const f = await fleet();
    const challenge = newFleetIdentityChallenge();
    const answer = await f.ask(challenge);
    expect(answer.status).toBe(200);
    expect(answer.type).toBe("application/json");
    expect(answer.cache).toBe("no-store");
    expect(answer.cors).toEqual([]);
    const body = JSON.parse(answer.text) as Record<string, unknown>;
    // Only the proof: no nonce, no id, no version, no name. Nothing of what it is made from stands in the answer.
    expect(Object.keys(body)).toEqual(["proof"]);
    // (That the id is not in it is shown by the key list and by the proof verifying whole: 64 hex digits may hold a
    // short id's digits by chance, so its text is not searched for them.)
    expect(answer.text).not.toContain(NONCE);
    expect(answer.text).not.toContain(TOKEN);
    // The asker calculates the same from the folder's files and the port it connected to.
    expect(verifyFleetIdentityProof(TOKEN, { port: f.port, challenge, nonce: NONCE, pid: process.pid }, body.proof)).toBe(true);
    // And every fact counts: checked with a wrong nonce, pid, port, token or challenge it does not verify.
    expect(verifyFleetIdentityProof(TOKEN, { port: f.port, challenge, nonce: "b2".repeat(16), pid: process.pid }, body.proof)).toBe(false);
    expect(verifyFleetIdentityProof(TOKEN, { port: f.port, challenge, nonce: NONCE, pid: process.pid + 1 }, body.proof)).toBe(false);
    expect(verifyFleetIdentityProof(TOKEN, { port: f.port + 1, challenge, nonce: NONCE, pid: process.pid }, body.proof)).toBe(false);
    expect(verifyFleetIdentityProof(`${TOKEN}x`, { port: f.port, challenge, nonce: NONCE, pid: process.pid }, body.proof)).toBe(false);
    expect(verifyFleetIdentityProof(TOKEN, { port: f.port, challenge: newFleetIdentityChallenge(), nonce: NONCE, pid: process.pid }, body.proof)).toBe(false);
  });

  it("a relayed challenge fails: an answer fetched from a fleet on another port does not verify for this one", async () => {
    setProcessFleetLock(lockOf());
    const here = await fleet(), elsewhere = await fleet();
    const challenge = newFleetIdentityChallenge();
    // A look-alike on the asker's port passes the challenge on to the real fleet, which listens somewhere else.
    const relayed = JSON.parse((await elsewhere.ask(challenge)).text) as { proof: string };
    expect(verifyFleetIdentityProof(TOKEN, { port: elsewhere.port, challenge, nonce: NONCE, pid: process.pid }, relayed.proof)).toBe(true);
    expect(verifyFleetIdentityProof(TOKEN, { port: here.port, challenge, nonce: NONCE, pid: process.pid }, relayed.proof)).toBe(false);
  });

  it("gives everyone else exactly what an unknown path gives", async () => {
    setProcessFleetLock(lockOf());
    const f = await fleet();
    const unknown = await f.unknown();
    expect([unknown.status, unknown.text]).toEqual([404, JSON.stringify({ error: "not found" })]);
    const challenge = newFleetIdentityChallenge();
    const refused: Array<[string, Promise<Answer>]> = [
      ["a Host that is not this computer", f.ask(challenge, { host: "agend.lan.test" })],
      ["a forwarding header", f.ask(challenge, { "x-forwarded-for": "203.0.113.9" })],
      ["a tunnel's forwarding header", f.ask(challenge, { "cf-connecting-ip": "203.0.113.9" })],
      // A proxy that says only how the caller reached it is still a proxy: not among the six names the shared
      // classifier knows, so this route looks for them itself.
      ["X-Forwarded-Proto alone", f.ask(challenge, { "x-forwarded-proto": "https" })],
      ["X-Forwarded-Port alone", f.ask(challenge, { "x-forwarded-port": "443" })],
      ["any other X-Forwarded-*", f.ask(challenge, { "x-forwarded-server": "edge-1" })],
      ["another tunnel's header", f.ask(challenge, { "cf-ray": "8a1b2c3d4e5f-TPE" })],
      ["True-Client-IP", f.ask(challenge, { "true-client-ip": "203.0.113.9" })],
      ["Via", f.ask(challenge, { via: "1.1 proxy" })],
      ["Forwarded", f.ask(challenge, { forwarded: "for=203.0.113.9" })],
      ["a web page (Origin)", f.ask(challenge, { origin: `http://127.0.0.1:${f.port}` })],
      ["a web page (Sec-Fetch-Site)", f.ask(challenge, { "sec-fetch-site": "same-origin" })],
      ["a form, not JSON", f.send(FLEET_IDENTITY_PATH, JSON.stringify({ challenge }), { "content-type": "text/plain" })],
      ["GET", f.ask(challenge, {}, "GET")],
      ["a short challenge", f.ask("0f".repeat(15))],
      ["an upper-case challenge", f.ask("0F".repeat(32))],
      ["a challenge that is not text", f.ask(12345)],
      ["no challenge", f.send(FLEET_IDENTITY_PATH, "{}")],
      ["more than the challenge", f.send(FLEET_IDENTITY_PATH, JSON.stringify({ challenge, nonce: NONCE }))],
      ["a list", f.send(FLEET_IDENTITY_PATH, JSON.stringify([challenge]))],
      ["not JSON at all", f.send(FLEET_IDENTITY_PATH, "challenge=0f0f")],
    ];
    for (const [what, pending] of refused) {
      const answer = await pending;
      expect([what, answer.status, answer.type, answer.text, answer.cors]).toEqual([what, unknown.status, unknown.type, unknown.text, []]);
    }
  });

  it("gives the unknown path's answer whatever the size of the body, and never closes the connection for it", async () => {
    setProcessFleetLock(lockOf());
    const f = await fleet();
    const unknown = await f.unknown();
    const challenge = newFleetIdentityChallenge();
    // The bound is 1024 bytes. At it, one byte above it and far above it, well formed around a real challenge or not:
    // the same 404, and an answer every time (a destroyed socket would be an error here, not an answer).
    const padded = (bytes: number): string => { const body = JSON.stringify({ challenge, pad: "" }); return JSON.stringify({ challenge, pad: "x".repeat(bytes - body.length) }); };
    for (const bytes of [1024, 1025, 4096, 200_000]) {
      const body = padded(bytes);
      expect(Buffer.byteLength(body)).toBe(bytes);
      const [here, there] = await Promise.all([f.send(FLEET_IDENTITY_PATH, body), f.send("/auth/no-such-thing", body)]);
      expect([bytes, here.status, here.type, here.text]).toEqual([bytes, unknown.status, unknown.type, unknown.text]);
      expect([there.status, there.text]).toEqual([unknown.status, unknown.text]);
    }
    // The bound itself: a right challenge with nothing else, followed by blanks. Within the bound it is answered;
    // one byte above, it is not read, although it would be right.
    const blanks = (bytes: number): string => JSON.stringify({ challenge }).padEnd(bytes, " ");
    expect((await f.send(FLEET_IDENTITY_PATH, blanks(1024))).status).toBe(200);
    const above = await f.send(FLEET_IDENTITY_PATH, blanks(1025));
    expect([above.status, above.type, above.text]).toEqual([unknown.status, unknown.type, unknown.text]);
    // The same when the size is not announced: a body sent in pieces, with no Content-Length.
    const inPieces = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      const req = request({ host: "127.0.0.1", port: f.port, path: FLEET_IDENTITY_PATH, method: "POST", headers: { host: `127.0.0.1:${f.port}`, "content-type": "application/json", "transfer-encoding": "chunked" } }, res => {
        let text = ""; res.on("data", c => { text += c; }); res.on("end", () => resolve({ status: res.statusCode ?? 0, text }));
      });
      req.on("error", reject);
      // Right in itself, and too long only by its blanks: what refuses it is the bound, counted while it arrives.
      req.write(JSON.stringify({ challenge }));
      for (let i = 0; i < 8; i += 1) req.write(" ".repeat(512));
      req.end();
    });
    expect([inPieces.status, inPieces.text]).toEqual([unknown.status, unknown.text]);
    // And the route still answers a right request afterwards.
    expect((await f.ask(challenge)).status).toBe(200);
  });

  it("after a body that was too long, what was left of it is never taken for the next request on the same connection", async () => {
    setProcessFleetLock(lockOf());
    let requests = 0;
    const paths: string[] = [];
    const ctx = { webToken: TOKEN, webSessions: null, webLoginCodes: null, logger: { info() {}, warn() {}, debug() {}, error() {} } } as never;
    const server = createServer((req, res) => {
      requests += 1;
      paths.push(`${req.method} ${req.url}`);
      if (!handleAuthRequest(req, res, new URL(req.url ?? "/", `http://${req.headers.host}`), ctx)) { res.writeHead(404); res.end(); }
    });
    servers.push(server);
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    const challenge = newFleetIdentityChallenge();
    // One connection, two requests one after the other. The first one's body is far above the bound, and inside it
    // stands something that reads like a third request, to a path that would be counted if it were ever taken for one.
    const smuggled = `POST /auth/smuggled HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Length: 0\r\n\r\n`;
    const longBody = `{"challenge":"${challenge}","pad":"${"x".repeat(3000)}${smuggled}${"x".repeat(3000)}"}`;
    const head = (length: number): string => `POST ${FLEET_IDENTITY_PATH} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nContent-Type: application/json\r\nContent-Length: ${length}\r\n\r\n`;
    const rightBody = JSON.stringify({ challenge });
    const received = await new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1");
      let text = "";
      socket.on("data", chunk => { text += chunk.toString("latin1"); });
      socket.on("error", reject);
      socket.on("connect", () => {
        socket.write(head(Buffer.byteLength(longBody)) + longBody + head(Buffer.byteLength(rightBody)) + rightBody);
        setTimeout(() => { socket.destroy(); resolve(text); }, 600);
      });
    });
    // Two answers, in order: the unknown path's for the long one, the proof for the right one. And the server saw two
    // requests, both to this route: nothing inside the long body was read as a request.
    const statuses = [...received.matchAll(/HTTP\/1\.1 (\d{3})/g)].map(match => match[1]);
    expect(statuses).toEqual(["404", "200"]);
    expect(requests).toBe(2);
    expect(paths).toEqual([`POST ${FLEET_IDENTITY_PATH}`, `POST ${FLEET_IDENTITY_PATH}`]);
    const proof = /\{"proof":"([0-9a-f]{64})"\}/.exec(received)?.[1];
    expect(verifyFleetIdentityProof(TOKEN, { port, challenge, nonce: NONCE, pid: process.pid }, proof)).toBe(true);
  });

  it("gives the same to a request that came through a link", async () => {
    setProcessFleetLock(lockOf());
    const f = await fleet({ viaLink: true });
    const answer = await f.ask(newFleetIdentityChallenge());
    expect([answer.status, answer.text]).toEqual([404, JSON.stringify({ error: "not found" })]);
  });

  it("gives the same when this process holds no fleet lock, holds another kind of lock or another process's, or has no token", async () => {
    const challenge = newFleetIdentityChallenge();
    const cases: Array<[string, FleetLockHandle | undefined, string | null]> = [
      ["no lock", undefined, TOKEN],
      ["an update's lock", lockOf({ role: "update" }), TOKEN],
      ["the setup page's lock", lockOf({ role: "setup-host" }), TOKEN],
      ["a record of another process", lockOf({ pid: process.pid + 1 }), TOKEN],
      ["no web token", lockOf(), null],
      ["an empty web token", lockOf(), ""],
    ];
    for (const [what, lock, token] of cases) {
      setProcessFleetLock(lock as FleetLockHandle);
      const f = await fleet({ token });
      const answer = await f.ask(challenge);
      expect([what, answer.status, answer.text]).toEqual([what, 404, JSON.stringify({ error: "not found" })]);
    }
    // A record that names the role "fleet" outright is the fleet's, like one without a role.
    setProcessFleetLock(lockOf({ role: "fleet" }));
    expect((await (await fleet()).ask(challenge)).status).toBe(200);
  });

  it("is reachable before the fleet has finished starting: its path is one of the sign-in routes, which skip the gate and the start's hold on writes", () => {
    expect(FLEET_IDENTITY_PATH).toBe("/auth/fleet-identity");
    expect(isAuthPath(FLEET_IDENTITY_PATH)).toBe(true);
    expect(bypassesWebGate({ method: "POST", url: FLEET_IDENTITY_PATH }, FLEET_IDENTITY_PATH, null, () => false)).toBe(true);
  });
});
