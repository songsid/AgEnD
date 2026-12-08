/**
 * M-4254 (S-359): an AI app adds a file the person chose to a room (files:write): inline up to 90 KiB or by a single-use PUT
 * link, as the person's private pending upload; nothing is shared until a post names it. Copied rig from the S-358 file:
 * an AI app opens room files with the person's new files:read scope, under the room's existing AI-app
 * setting. Text and pictures come inline; anything else (or the rest of a long text) by a single-use, 5-minute link bound
 * to the app, re-checked when fetched. Every read is audited with the app.
 */
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_MCP_SCOPES } from "../src/hub/mcp/auth.js";
import { HUB_UPLOAD_LINK_TTL, HUB_UPLOAD_LINKS_PER_APP, HubMcpTools } from "../src/hub/mcp/tools.js";
import { HUB_FILE_UPLOAD_INLINE } from "../src/hub/mcp/catalog.js";
import { HubGroupRooms } from "../src/hub/rooms/service.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
const clients: Client[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const c of clients.splice(0)) await c.close(); await rig?.close(); rig = undefined; });
const resource = "https://hub.example.test/mcp", redirect = "http://127.0.0.1:43123/callback", verifier = "v".repeat(43);
const READ_ONLY = ["rooms:read", "rooms:post", "agents:ask", "files:read"];
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);

async function world() {
  let now = Date.now(); rig = await s3bRig({ now: () => now, attachments: true });
  const member = rig.addPerson("member", "Example Person"); rig.addPerson("other", "Other Person");
  const admin = await rig.signIn("admin"), browser = await rig.signIn("member"), outsider = await rig.signIn("other");
  const made = await rig.call(admin, "POST", "/hub/v1/rooms", { name: "Project", people: [personKeyString(member)] }); expect(made.status).toBe(200);
  const roomId = made.json.room.id as string;
  const current = await rig.call(admin, "GET", "/hub/v1/admin/ai-apps");
  expect((await rig.call(admin, "PATCH", "/hub/v1/admin/ai-apps", { ...current.json, enabled: true })).status).toBe(200);
  const form = (path: string, value: Record<string, string>) => fetch(rig!.base + path, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(value) });
  const app = async (scopes: readonly string[] = HUB_MCP_SCOPES, who = browser) => {
    const reg = await rig!.call(null, "POST", "/mcp/oauth/register", { client_name: "Example AI", redirect_uris: [redirect], token_endpoint_auth_method: "none" });
    const clientId = reg.json.client_id as string;
    const query = new URLSearchParams({ client_id: clientId, redirect_uri: redirect, response_type: "code", resource, state: "s", code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url") });
    const pending = await fetch(rig!.base + "/mcp/oauth/authorize?" + query, { redirect: "manual" });
    const request = new URL(pending.headers.get("location")!, rig!.base).searchParams.get("request")!;
    const consent = await rig!.call(who, "POST", "/hub/v1/mcp/consent", { request, scopes }); expect(consent.status).toBe(200);
    const code = new URL(consent.json.location).searchParams.get("code")!;
    const token = await form("/mcp/oauth/token", { grant_type: "authorization_code", client_id: clientId, code, code_verifier: verifier, redirect_uri: redirect, resource });
    expect(token.status).toBe(200); const credentials = await token.json() as { access_token: string; refresh_token: string };
    const client = new Client({ name: "rig", version: "1" }); clients.push(client);
    await client.connect(new StreamableHTTPClientTransport(new URL(rig!.base + "/mcp"), { requestInit: { headers: { Authorization: `Bearer ${credentials.access_token}` } } }));
    const raw = (name: string, args: Record<string, unknown> = {}) => client.callTool({ name, arguments: args });
    const call = async (name: string, args: Record<string, unknown> = {}) => JSON.parse(((await raw(name, args)).content as { text: string }[])[0]!.text);
    const appId = (rig!.db.prepare("SELECT id FROM hub_mcp_apps WHERE client_id=?").get(clientId) as { id: string }).id;
    return { call, raw, clientId, credentials, appId };
  };
  const share = async (name: string, body: Buffer | string, room = roomId, who = browser) => {
    const up = await fetch(rig!.base + `/hub/v1/rooms/${room}/files`, { method: "POST", body: typeof body === "string" ? body : new Uint8Array(body), headers: { Origin: "https://hub.example.test", Cookie: who.cookie, "X-AgEnD-Hub-CSRF": who.csrf, "X-File-Name": name } });
    expect(up.status).toBe(200); const file = (await up.json() as { file: { id: string } }).file;
    const posted = await rig!.call(who, "POST", `/hub/v1/rooms/${room}/messages`, { text: "", files: [file.id], idempotencyKey: randomUUID() }); expect(posted.status).toBe(200);
    return file.id;
  };
  const reads = () => rig!.audits.filter(a => a.action === "file.read");
  const uploads = () => rig!.audits.filter(a => a.action === "file.upload");
  return { admin, browser, outsider, member, roomId, app, share, reads, uploads, form, advance: (ms: number) => { now += ms; } };
}


const b64 = (s: string | Buffer) => Buffer.from(s).toString("base64");
const put = (url: string, body: Buffer | string, length?: number) => fetch(rig!.base + new URL(url).pathname, { method: "PUT", body: new Uint8Array(Buffer.from(body)),
  headers: length === undefined ? {} : { "Content-Length": String(length) } });
const pending = (id: string) => rig!.db.prepare("SELECT state, uploader, room_id FROM hub_attachments WHERE id=?").get(id) as { state: string } | undefined;

it("an app without files:write can't upload or share files; a refresh can't add it", async () => {
  const w = await world(), a = await w.app(READ_ONLY);
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "a.txt", base64: b64("x") })).toMatchObject({ ok: false, code: "files-not-allowed" });
  expect(await a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name: "a.pdf", size: 10 })).toMatchObject({ ok: false, code: "files-not-allowed" });
  const mine = await w.share("own.txt", "mine");     // a file the person posted on the page: still not the app's to re-share
  expect(await a.call("hub_room_post", { room: w.roomId, text: "", files: [mine] })).toMatchObject({ ok: false, code: "files-not-allowed" });
  const refreshed = await w.form("/mcp/oauth/token", { grant_type: "refresh_token", client_id: a.clientId, refresh_token: a.credentials.refresh_token, resource, scope: "rooms:read files:write" });
  expect(refreshed.status).toBe(400);
  expect(w.uploads().filter(u => u.codeId)).toEqual([]);
});

it("uploads inline as the person's private pending file, says what will be shared, and shares it only on a post", async () => {
  const w = await world(), a = await w.app(), operationId = randomUUID();
  const up = await a.call("hub_file_upload", { room: w.roomId, name: "notes.md", base64: b64("# Notes\n"), operationId });
  expect(up).toMatchObject({ ok: true, operationId, status: "uploaded", room: { id: w.roomId, name: "Project" }, file: { name: "notes.md", size: 8, mime: "text/markdown" } });
  expect(up.next).toContain("Only after they confirm");
  expect(pending(up.file.id)).toMatchObject({ state: "pending", room_id: w.roomId });
  expect(w.uploads().at(-1)).toMatchObject({ roomId: w.roomId, codeId: a.appId });
  const before = await rig!.call(w.browser, "GET", `/hub/v1/rooms/${w.roomId}/messages`);
  expect(JSON.stringify(before.json)).not.toContain(up.file.id);
  const posted = await a.call("hub_room_post", { room: w.roomId, text: "", files: [up.file.id] });
  expect(posted).toMatchObject({ ok: true });
  const page = await rig!.call(w.browser, "GET", `/hub/v1/rooms/${w.roomId}/messages`), message = page.json.messages.find((m: { id: string }) => m.id === posted.messageId);
  expect(message.files).toMatchObject([{ id: up.file.id, name: "notes.md" }]); expect(message.author.via).toMatchObject({ kind: "app", name: "Example AI" });
  expect(pending(up.file.id)).toMatchObject({ state: "bound" });
  // Prism #4978: a replay after the post says it is shared, never asks to share it again.
  expect(await a.call("hub_file_upload", { room: w.roomId, name: "notes.md", base64: b64("# Notes\n"), operationId }))
    .toMatchObject({ ok: true, status: "shared", file: { id: up.file.id }, next: "This file is already shared in the room. Nothing more to do." });
});

it("an identical retry returns the same file, never a second one; a changed input under the same operation is refused", async () => {
  const w = await world(), a = await w.app(), operationId = randomUUID(), input = { room: w.roomId, name: "a.txt", base64: b64("same"), operationId };
  const first = await a.call("hub_file_upload", input), again = await a.call("hub_file_upload", input);
  expect(again.file.id).toBe(first.file.id);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
  expect(await a.call("hub_file_upload", { ...input, base64: b64("different") })).toMatchObject({ ok: false, code: "conflict" });
  expect(rig!.db.prepare("SELECT used FROM hub_mcp_budgets WHERE kind='upload'").get()).toEqual({ used: 1 });
});

it("states the inline limit, the types and empty files; a refused upload leaves nothing and its operation can be retried", async () => {
  const w = await world(), a = await w.app();
  const full = Buffer.alloc(HUB_FILE_UPLOAD_INLINE, 0x61);
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "full.txt", base64: b64(full) })).toMatchObject({ ok: true, file: { size: HUB_FILE_UPLOAD_INLINE } });
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "over.txt", base64: b64(Buffer.alloc(HUB_FILE_UPLOAD_INLINE + 1, 0x61)) })).toMatchObject({ ok: false, code: "too-large", message: expect.stringContaining("90 KiB") });
  const operationId = randomUUID();
  expect(await a.call("hub_file_upload", { room: w.roomId, name: "run.exe", base64: b64("MZ"), operationId })).toMatchObject({ ok: false, code: "type-not-allowed", message: expect.stringContaining("Rooms take png") });
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "fake.png", base64: b64("not a png") })).toMatchObject({ ok: false, code: "image-mismatch" });
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "../x.txt", base64: b64("x") })).toMatchObject({ ok: false, code: "invalid" });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
  expect(await a.call("hub_file_upload", { room: w.roomId, name: "run.txt", base64: b64("MZ"), operationId })).toMatchObject({ ok: true });
});

it("uploads a larger file through a single-use PUT link; a lost result is recovered with the same operation", async () => {
  const w = await world(), a = await w.app(), operationId = randomUUID(), bytes = Buffer.alloc(300 * 1024, 0x25);
  bytes.write("%PDF-1.4");
  const begin = { room: w.roomId, name: "big.pdf", size: bytes.length, operationId };
  const first = await a.call("hub_file_upload_begin", begin);
  expect(first).toMatchObject({ ok: true, status: "send-bytes", room: { id: w.roomId, name: "Project" }, upload: { singleUse: true, size: bytes.length } });
  expect(first.upload.url).toMatch(/^https:\/\/hub\.example\.test\/mcp\/uploads\/[A-Za-z0-9_-]{43}$/);
  expect(first.upload.curl).toBe(`curl --fail --silent --show-error --upload-file <the file> ${first.upload.url}`);
  const sent = await put(first.upload.url, bytes); expect(sent.status).toBe(200);
  const result = await sent.json() as { file: { id: string; size: number; mime: string } };
  expect(result).toMatchObject({ ok: true, status: "uploaded", file: { size: bytes.length, mime: "application/pdf" } });
  expect((await put(first.upload.url, bytes)).status).toBe(404);                                  // single use
  expect(await a.call("hub_file_upload_begin", begin)).toMatchObject({ ok: true, status: "uploaded", file: { id: result.file.id } });   // recovered, no second file
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
  expect(w.uploads().at(-1)).toMatchObject({ codeId: a.appId });
});

it("a link takes exactly the declared size, once; a failed send leaves no file and the same operation gets a fresh link", async () => {
  const w = await world(), a = await w.app(), operationId = randomUUID(), begin = { room: w.roomId, name: "n.txt", size: 10, operationId };
  const first = await a.call("hub_file_upload_begin", begin);
  expect((await put(first.upload.url, "too short")).status).toBe(400);                            // 9 bytes declared against 10
  const second = await a.call("hub_file_upload_begin", begin); expect(second.upload.url).not.toBe(first.upload.url);
  expect((await put(first.upload.url, "0123456789")).status).toBe(404);                           // the old link is gone
  expect((await put(second.upload.url, "0123456789")).status).toBe(200);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
  const late = await a.call("hub_file_upload_begin", { ...begin, operationId: randomUUID() });
  w.advance(HUB_UPLOAD_LINK_TTL); expect((await put(late.upload.url, "0123456789")).status).toBe(404);
  expect(await a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name: "huge.pdf", size: 20 * 1024 * 1024 + 1 })).toMatchObject({ ok: false, code: "invalid" });
});

it("checks membership, the room setting and the app at send time", async () => {
  const w = await world(), a = await w.app(), begin = (name: string) => a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name, size: 1 });
  const off = await begin("a.txt");
  expect((await rig!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.roomId}/ai-apps`, { enabled: false })).status).toBe(200);
  expect((await put(off.upload.url, "x")).status).toBe(403);
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "a.txt", base64: b64("x") })).toMatchObject({ ok: false, code: "room-apps-off" });
  expect((await rig!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.roomId}/ai-apps`, { enabled: true })).status).toBe(200);
  const removed = await begin("b.txt");
  const me = rig!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(w.roomId, personKeyString(w.member)) as { id: string };
  expect((await rig!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.roomId}/members/${me.id}`)).status).toBe(200);
  expect((await put(removed.upload.url, "x")).status).toBe(404);
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "c.txt", base64: b64("x") })).toMatchObject({ ok: false, code: "not-found" });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 0 });
});

it("an outsider can't upload into a room by guessing it, nor share someone else's pending upload", async () => {
  const w = await world(), a = await w.app(), outsider = await w.app(HUB_MCP_SCOPES, w.outsider);
  expect(await outsider.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "a.txt", base64: b64("x") })).toMatchObject({ ok: false, code: "not-found" });
  const mine = await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "a.txt", base64: b64("x") });
  const other = await rig!.call(w.admin, "POST", `/hub/v1/rooms/${w.roomId}/messages`, { text: "", files: [mine.file.id], idempotencyKey: randomUUID() });
  expect(other.status).not.toBe(200); expect(pending(mine.file.id)).toMatchObject({ state: "pending" });
});

it("allows 10 uploads an hour per person and 2 sends at once per app", async () => {
  const w = await world(), a = await w.app();
  const links = [];
  for (let i = 0; i < 3; i++) links.push((await a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name: `f${i}.txt`, size: 1 })).upload.url);
  let release!: () => void; const gate = new Promise<void>(y => { release = y; });
  const real = HubMcpTools.prototype.linkUpload;
  vi.spyOn(HubMcpTools.prototype, "linkUpload").mockImplementation(async function (this: HubMcpTools, ...args: Parameters<HubMcpTools["linkUpload"]>) { await gate; return real.apply(this, args); });
  const held = [put(links[0]!, "a"), put(links[1]!, "b")];
  for (let i = 0; i < 50 && vi.mocked(HubMcpTools.prototype.linkUpload).mock.calls.length < 2; i++) await new Promise(y => setTimeout(y, 10));
  expect((await put(links[2]!, "c")).status).toBe(429);
  release(); expect((await Promise.all(held)).map(r => r.status)).toEqual([200, 200]);
  expect((await put(links[2]!, "c")).status).toBe(200);
  for (let i = 3; i < 10; i++) expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: `g${i}.txt`, base64: b64("x") })).toMatchObject({ ok: true });
  expect(await a.call("hub_file_upload", { operationId: randomUUID(), room: w.roomId, name: "h.txt", base64: b64("x") })).toMatchObject({ ok: false, code: "backpressure", message: "Not uploaded: 10 files an hour is the limit." });
});

it(`holds at most ${HUB_UPLOAD_LINKS_PER_APP} open upload links per app`, async () => {
  const w = await world(), a = await w.app();
  for (let i = 0; i < HUB_UPLOAD_LINKS_PER_APP; i++) expect((await a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name: `f${i}.txt`, size: 1 })).ok).toBe(true);
  expect(await a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name: "x.txt", size: 1 })).toMatchObject({ ok: false, code: "backpressure" });
});

it("an upload link stops working when the app's scopes are narrowed to exclude files:write", async () => {
  const w = await world(), a = await w.app();
  const link = await a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name: "a.txt", size: 1 });
  const narrowed = await w.form("/mcp/oauth/token", { grant_type: "refresh_token", client_id: a.clientId, refresh_token: a.credentials.refresh_token, resource, scope: "rooms:read files:read" });
  expect(narrowed.status).toBe(200);
  expect((await put(link.upload.url, "x")).status).toBe(403);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 0 });
});

it("refuses a send before reading its bytes when the person left the room or the app's room access ended", async () => {
  const w = await world(), a = await w.app(), read = vi.fn();
  const real = HubMcpTools.prototype.linkUpload;
  vi.spyOn(HubMcpTools.prototype, "linkUpload").mockImplementation(async function (this: HubMcpTools, p, link, body) { return real.call(this, p, link, () => { read(); return body(); }); });
  const removed = await a.call("hub_file_upload_begin", { operationId: randomUUID(), room: w.roomId, name: "b.txt", size: 1 });
  const me = rig!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(w.roomId, personKeyString(w.member)) as { id: string };
  expect((await rig!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.roomId}/members/${me.id}`)).status).toBe(200);
  expect((await put(removed.upload.url, "x")).status).toBe(404);
  expect(read).not.toHaveBeenCalled();
});

it("while a link's bytes are still being sent, the same operation gets no second link (Fable #4978 b)", async () => {
  const w = await world(), a = await w.app(), begin = { room: w.roomId, name: "n.txt", size: 10, operationId: randomUUID() };
  const first = await a.call("hub_file_upload_begin", begin);
  let release!: () => void; const gate = new Promise<void>(y => { release = y; });
  const real = HubMcpTools.prototype.linkUpload;
  vi.spyOn(HubMcpTools.prototype, "linkUpload").mockImplementation(async function (this: HubMcpTools, ...args: Parameters<HubMcpTools["linkUpload"]>) { await gate; return real.apply(this, args); });
  const held = put(first.upload.url, "0123456789");
  for (let i = 0; i < 50 && !vi.mocked(HubMcpTools.prototype.linkUpload).mock.calls.length; i++) await new Promise(y => setTimeout(y, 10));
  expect(await a.call("hub_file_upload_begin", begin)).toMatchObject({ ok: false, code: "still-sending" });
  release(); const sent = await (await held).json() as { file: { id: string } };
  expect(await a.call("hub_file_upload_begin", begin)).toMatchObject({ ok: true, status: "uploaded", file: { id: sent.file.id } });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
});

it("needs a caller-held operationId on both upload tools (Prism #4978)", async () => {
  const w = await world(), a = await w.app();
  expect(await a.call("hub_file_upload", { room: w.roomId, name: "a.txt", base64: b64("x") })).toMatchObject({ ok: false, code: "invalid" });
  expect(await a.call("hub_file_upload_begin", { room: w.roomId, name: "a.txt", size: 1 })).toMatchObject({ ok: false, code: "invalid" });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_calls").get()).toEqual({ n: 0 });
});

it("a file and its operation receipt commit together: a failed receipt leaves no file, and the exact retry makes one (Prism #4978)", async () => {
  const w = await world(), a = await w.app(), files = () => rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get();
  const fail = (on: boolean) => rig!.db.exec(on ? "CREATE TEMP TRIGGER fail_receipt BEFORE UPDATE OF message_id ON hub_mcp_calls BEGIN SELECT RAISE(ABORT,'receipt'); END"
    : "DROP TRIGGER fail_receipt");
  const inline = { room: w.roomId, name: "a.txt", base64: b64("inline"), operationId: randomUUID() };
  fail(true); expect((await a.raw("hub_file_upload", inline)).isError).toBe(true); fail(false);
  expect(files()).toEqual({ n: 0 });
  const done = await a.call("hub_file_upload", inline); expect(done).toMatchObject({ ok: true, status: "uploaded" });
  expect(await a.call("hub_file_upload", inline)).toMatchObject({ file: { id: done.file.id } }); expect(files()).toEqual({ n: 1 });
  const begin = { room: w.roomId, name: "b.txt", size: 4, operationId: randomUUID() };
  fail(true); expect((await put((await a.call("hub_file_upload_begin", begin)).upload.url, "link")).ok).toBe(false); fail(false);
  expect(files()).toEqual({ n: 1 });
  const sent = await put((await a.call("hub_file_upload_begin", begin)).upload.url, "link"); expect(sent.status).toBe(200);
  const file = (await sent.json() as { file: { id: string } }).file.id;
  expect(await a.call("hub_file_upload_begin", begin)).toMatchObject({ status: "uploaded", file: { id: file } }); expect(files()).toEqual({ n: 2 });
});

/** Holds the next uploadAdmit (the reissue's) until released; returns when it is held. */
async function holdAdmission() {
  let release!: () => void; const gate = new Promise<void>(y => { release = y; });
  const real = HubGroupRooms.prototype.uploadAdmit;
  const spy = vi.spyOn(HubGroupRooms.prototype, "uploadAdmit").mockImplementationOnce(async function (this: HubGroupRooms, ...args: Parameters<HubGroupRooms["uploadAdmit"]>) { await gate; return real.apply(this, args); });
  return { release, held: async () => { for (let i = 0; i < 100 && !spy.mock.calls.length; i++) await new Promise(y => setTimeout(y, 5)); expect(spy.mock.calls.length).toBe(1); } };
}

it("a reissue held in admission while the old link's send starts gets no second link (Prism #4978)", async () => {
  const w = await world(), a = await w.app(), begin = { room: w.roomId, name: "n.txt", size: 10, operationId: randomUUID() };
  const first = await a.call("hub_file_upload_begin", begin);
  const admission = await holdAdmission(), reissue = a.call("hub_file_upload_begin", begin); await admission.held();
  let release!: () => void; const gate = new Promise<void>(y => { release = y; });
  const real = HubMcpTools.prototype.linkUpload;
  const send = vi.spyOn(HubMcpTools.prototype, "linkUpload").mockImplementation(async function (this: HubMcpTools, ...args: Parameters<HubMcpTools["linkUpload"]>) { await gate; return real.apply(this, args); });
  const old = put(first.upload.url, "0123456789");
  for (let i = 0; i < 100 && !send.mock.calls.length; i++) await new Promise(y => setTimeout(y, 5));
  admission.release(); expect(await reissue).toMatchObject({ ok: false, code: "still-sending" });
  release(); expect((await old).status).toBe(200);
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_upload_links").get()).toEqual({ n: 0 });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
});

it("a reissue held in admission while the old link's send settles returns that file, with no new link (Prism #4978)", async () => {
  const w = await world(), a = await w.app(), begin = { room: w.roomId, name: "n.txt", size: 10, operationId: randomUUID() };
  const first = await a.call("hub_file_upload_begin", begin);
  const admission = await holdAdmission(), reissue = a.call("hub_file_upload_begin", begin); await admission.held();
  const old = await put(first.upload.url, "0123456789"); expect(old.status).toBe(200);
  const file = (await old.json() as { file: { id: string } }).file.id;
  admission.release(); expect(await reissue).toMatchObject({ ok: true, status: "uploaded", file: { id: file } });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_mcp_upload_links").get()).toEqual({ n: 0 });
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
});

it("a link for an operation that already has its file takes no bytes and makes no second file (Prism #4978)", async () => {
  const w = await world(), a = await w.app(), begin = { room: w.roomId, name: "n.txt", size: 10, operationId: randomUUID() };
  const first = await a.call("hub_file_upload_begin", begin);
  const stale = rig!.db.prepare("SELECT * FROM hub_mcp_upload_links").get() as Record<string, unknown>;
  expect((await put(first.upload.url, "0123456789")).status).toBe(200);
  // A second live link for the settled operation (the window the issue-time checks close), sent with its own token.
  const token = "t".repeat(43), { hubFileLinkHash } = await import("../src/hub/mcp/tools.js");
  rig!.db.prepare("INSERT INTO hub_mcp_upload_links VALUES(?,?,?,?,?,?,?)").run(hubFileLinkHash(token), stale.app_id, stale.operation_id, stale.room_id, stale.name, stale.size, stale.expires_at);
  const read = vi.fn(), real = HubMcpTools.prototype.linkUpload;
  vi.spyOn(HubMcpTools.prototype, "linkUpload").mockImplementation(async function (this: HubMcpTools, p, link, body) { return real.call(this, p, link, () => { read(); return body(); }); });
  expect((await put(first.upload.url.replace(/[^/]+$/, token), "0123456789")).status).toBe(409);
  expect(read).not.toHaveBeenCalled();
  expect(rig!.db.prepare("SELECT count(*) AS n FROM hub_attachments WHERE direction='question'").get()).toEqual({ n: 1 });
});
