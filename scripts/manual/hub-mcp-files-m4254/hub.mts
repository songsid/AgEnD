/** Scratch HTTPS Hub for the M-4254 walk: owned CA, s3b rig (real HTTP/SQLite), AI apps on, one room with three files. */
import { createServer } from "node:https";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { join } from "node:path";
const REPO = process.env.REPO!, OUT = process.env.OUT!, PORT = 18443, origin = `https://127.0.0.1:${PORT}`;
const { s3bRig } = await import(join(REPO, "tests/helpers/hub-s3b-rig.ts"));
const { personKeyString } = await import(join(REPO, "src/hub/identity.ts"));
const run = (a: string[]) => execFileSync("openssl", a, { stdio: "ignore" }), at = (n: string) => join(OUT, n);
run(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=rig ca", "-keyout", at("ca.key"), "-out", at("ca.pem"), "-addext", "basicConstraints=critical,CA:TRUE"]);
run(["req", "-new", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=127.0.0.1", "-keyout", at("server.key"), "-out", at("server.csr")]);
writeFileSync(at("server.ext"), "basicConstraints=critical,CA:FALSE\nkeyUsage=critical,digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n");
run(["x509", "-req", "-days", "1", "-in", at("server.csr"), "-CA", at("ca.pem"), "-CAkey", at("ca.key"), "-CAcreateserial", "-extfile", at("server.ext"), "-out", at("server.pem")]);
const r = await s3bRig({ webOrigin: origin, attachments: true, realAudit: true });
const server = createServer({ cert: readFileSync(at("server.pem")), key: readFileSync(at("server.key")) }, (req, res) => { if (!r.http.handle(req, res)) { res.writeHead(404); res.end(); } });
await new Promise<void>(y => server.listen(PORT, "127.0.0.1", y));
const casey = r.addPerson("casey", "Casey"), admin = await r.signIn("admin"), person = await r.signIn("casey");
const must = async (p: Promise<{ status: number; json: any }>) => { const o = await p; if (o.status >= 300) throw new Error("setup " + o.status + JSON.stringify(o.json)); return o.json; };
const cur = await must(r.call(admin, "GET", "/hub/v1/admin/ai-apps")); await must(r.call(admin, "PATCH", "/hub/v1/admin/ai-apps", { ...cur, enabled: true }));
const roomId = (await must(r.call(admin, "POST", "/hub/v1/rooms", { name: "Project", people: [personKeyString(casey)] }))).room.id;
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const share = async (name: string, body: Buffer) => {
  const up = await fetch(r.base + `/hub/v1/rooms/${roomId}/files`, { method: "POST", body: new Uint8Array(body), headers: { Origin: origin, Cookie: person.cookie, "X-AgEnD-Hub-CSRF": person.csrf, "X-File-Name": name } });
  const id = ((await up.json()) as any).file.id; await must(r.call(person, "POST", `/hub/v1/rooms/${roomId}/messages`, { text: `Shared ${name}`, files: [id], idempotencyKey: randomUUID() })); return id;
};
const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n% RIGMARK-PDF-BYTES\n"), Buffer.alloc(Number(process.env.PDF_PAD || 0), 0x41)]);
const files = { md: await share("plan.md", Buffer.from("# Plan\nRIGMARK-TEXT-INLINE ship on Tuesday.\n")), png: await share("dot.png", PNG), pdf: await share("report.pdf", pdf) };
const app = async (scopes: string[]) => {
  const verifier = "v".repeat(43), redirect = "http://127.0.0.1:43123/cb";
  const reg = await must(r.call(null, "POST", "/mcp/oauth/register", { client_name: "Walk app", redirect_uris: [redirect] }));
  const q = new URLSearchParams({ client_id: reg.client_id, redirect_uri: redirect, response_type: "code", resource: origin + "/mcp", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") });
  const pend = await fetch(r.base + "/mcp/oauth/authorize?" + q, { redirect: "manual" }), request = new URL(pend.headers.get("location")!, r.base).searchParams.get("request");
  const consent = await must(r.call(person, "POST", "/hub/v1/mcp/consent", { request, scopes }));
  const tok = await fetch(r.base + "/mcp/oauth/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", client_id: reg.client_id, code: new URL(consent.location).searchParams.get("code")!, code_verifier: verifier, redirect_uri: redirect, resource: origin + "/mcp" }) });
  return ((await tok.json()) as any).access_token as string;
};
writeFileSync(at("ready.json"), JSON.stringify({ origin, roomId, files, pdfSha: createHash("sha256").update(pdf).digest("hex"),
  token: await app(["rooms:read", "rooms:post", "agents:ask", "files:read", "files:write"]), oldToken: await app(["rooms:read", "rooms:post", "agents:ask"]) }));
setInterval(() => {
  writeFileSync(at("audit.json"), JSON.stringify(r.db.prepare("SELECT action,code_id FROM hub_audit WHERE action IN ('file.read','file.upload')").all()));
  // M-4254 upload walk: what the room shows (posts with files, made through an app).
  writeFileSync(at("room.json"), JSON.stringify(r.db.prepare(`SELECT p.id AS post, a.name, a.size, a.mime, a.state, a.sha256, m.app_name FROM hub_attachments a
    LEFT JOIN hub_room_posts p ON p.id=a.message_id LEFT JOIN hub_mcp_room_posts m ON m.post_id=a.message_id WHERE a.direction='question' ORDER BY a.created_at`).all()));
}, 300);
process.on("SIGTERM", async () => { server.close(); await r.close(); process.exit(0); });
