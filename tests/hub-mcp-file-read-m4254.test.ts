/**
 * M-4254 (S-358): an AI app opens room files with the person's new files:read scope, under the room's existing AI-app
 * setting. Text and pictures come inline; anything else (or the rest of a long text) by a single-use, 5-minute link bound
 * to the app, re-checked when fetched. Every read is audited with the app.
 */
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { personKeyString } from "../src/hub/identity.js";
import { HUB_MCP_SCOPES } from "../src/hub/mcp/auth.js";
import { HUB_FILE_LINKS_PER_APP, HUB_FILE_TEXT_INLINE, HubMcpTools } from "../src/hub/mcp/tools.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
const clients: Client[] = [];
afterEach(async () => { vi.restoreAllMocks(); for (const c of clients.splice(0)) await c.close(); await rig?.close(); rig = undefined; });
const resource = "https://hub.example.test/mcp", redirect = "http://127.0.0.1:43123/callback", verifier = "v".repeat(43);
const OLD_SCOPES = ["rooms:read", "rooms:post", "agents:ask"];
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
  return { admin, browser, outsider, member, roomId, app, share, reads, form, advance: (ms: number) => { now += ms; } };
}

it("an app connected without files:read sees names only and is told to connect again; it can't widen itself on refresh", async () => {
  const w = await world(), a = await w.app(OLD_SCOPES), fileId = await w.share("notes.txt", "private notes");
  const page = await a.call("hub_room_read", { room: w.roomId });
  expect(page.data.messages.at(-1).files).toEqual([{ name: "notes.txt" }]);
  expect(JSON.stringify(page)).not.toContain(fileId);
  expect(await a.call("hub_file_read", { room: w.roomId, file: fileId })).toMatchObject({ ok: false, code: "files-not-allowed" });
  expect(w.reads()).toEqual([]);
  const refreshed = await w.form("/mcp/oauth/token", { grant_type: "refresh_token", client_id: a.clientId, refresh_token: a.credentials.refresh_token, resource, scope: "rooms:read files:read" });
  expect(refreshed.status).toBe(400); expect(await refreshed.json()).toEqual({ error: "invalid_scope" });
});

it("reads a text file inline, quoted, and audits the read with the app", async () => {
  const w = await world(), a = await w.app(), fileId = await w.share("notes.md", "# Plan\nShip it.");
  const page = await a.call("hub_room_read", { room: w.roomId });
  expect(page.data.messages.at(-1).files).toEqual([{ id: fileId, name: "notes.md", size: 15, mime: "text/markdown" }]);
  const read = await a.call("hub_file_read", { room: w.roomId, file: fileId });
  expect(read).toEqual({ data: { file: { id: fileId, name: "notes.md", size: 15, mime: "text/markdown" }, text: "# Plan\nShip it.", truncated: false }, note: expect.stringContaining("quoted data") });
  expect(w.reads()).toHaveLength(1); expect(w.reads()[0]).toMatchObject({ roomId: w.roomId, codeId: a.appId });
});

it("M-5438: a name stored before the Hub took out the characters that reverse its text is clean in every answer of the file tools", async () => {
  const w = await world(), a = await w.app(), old = (id: string, name: string) => expect(rig!.db.prepare("UPDATE hub_attachments SET name=? WHERE id=?").run(name, id).changes).toBe(1);
  const text = await w.share("notes.txt", "hello"), pdf = await w.share("report.pdf", "%PDF-1.4 fake"), picture = await w.share("shot.png", PNG);
  old(text, "notes\u202Eexe.txt"); old(pdf, "\u2067report.pdf"); old(picture, "\u202E.png");
  expect((await a.call("hub_room_read", { room: w.roomId })).data.messages.flatMap((m: any) => m.files ?? []).map((f: any) => f.name)).toEqual(["notesexe.txt", "report.pdf", "_.png"]);
  expect((await a.call("hub_file_read", { room: w.roomId, file: text })).data).toMatchObject({ file: { name: "notesexe.txt" }, text: "hello" });
  const shown = (await a.raw("hub_file_read", { room: w.roomId, file: picture })).content as { text?: string }[];
  expect(JSON.parse(shown[0]!.text!).data.file.name).toBe("_.png");
  const linked = (await a.call("hub_file_read", { room: w.roomId, file: pdf })).data; expect(linked.file.name).toBe("report.pdf");
  expect((await fetch(rig!.base + new URL(linked.download.url).pathname)).headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''report.pdf");
  // An upload still waiting to be posted, asked for again with the same call.
  const upload = { room: w.roomId, name: "draft.txt", base64: Buffer.from("draft").toString("base64"), operationId: randomUUID() };
  const first = await a.call("hub_file_upload", upload); expect(first).toMatchObject({ ok: true, file: { name: "draft.txt" } }); old(first.file.id, "draft\u202Eexe.txt");
  expect(await a.call("hub_file_upload", upload)).toMatchObject({ ok: true, file: { id: first.file.id, name: "draftexe.txt" } });
});

it("cuts a long text at 256 KiB on a character boundary and links the whole file, fetched once", async () => {
  // A 3-byte character, so the 256 KiB cut falls inside one.
  const w = await world(), a = await w.app(), body = "中".repeat(HUB_FILE_TEXT_INLINE / 2), fileId = await w.share("long.txt", body);
  const read = await a.call("hub_file_read", { room: w.roomId, file: fileId });
  expect(read.data.truncated).toBe(true); expect(read.data.text).toBe("中".repeat(Math.floor(HUB_FILE_TEXT_INLINE / 3)));
  const { url, curl, singleUse } = read.data.download;
  expect(singleUse).toBe(true); expect(url).toMatch(/^https:\/\/hub\.example\.test\/mcp\/files\/[A-Za-z0-9_-]{43}$/);
  expect(curl).toBe(`curl --fail --silent --show-error --output hub-file-${fileId}.txt ${url}`);
  expect(read.data.download.how).toContain("Never turn certificate checks off");
  const local = rig!.base + new URL(url).pathname;
  const fetched = await fetch(local); expect(fetched.status).toBe(200);
  expect(fetched.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''long.txt");
  expect(fetched.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await fetched.arrayBuffer()).toString()).toBe(body);
  expect((await fetch(local)).status).toBe(404);
  expect(w.reads().map(r => r.codeId)).toEqual([a.appId, a.appId]);
});

it("returns a picture as MCP image content", async () => {
  const w = await world(), a = await w.app(), fileId = await w.share("shot.png", PNG);
  const result = await a.raw("hub_file_read", { room: w.roomId, file: fileId });
  const content = result.content as { type: string; text?: string; data?: string; mimeType?: string }[];
  expect(content.map(c => c.type)).toEqual(["text", "image"]);
  expect(JSON.parse(content[0]!.text!).data.file).toEqual({ id: fileId, name: "shot.png", size: PNG.length, mime: "image/png" });
  expect(content[1]).toMatchObject({ mimeType: "image/png", data: PNG.toString("base64") });
});

it("links any other type; the link is bound to the app, expires after 5 minutes and stops when access ends", async () => {
  const w = await world(), a = await w.app(), fileId = await w.share("report.pdf", "%PDF-1.4 fake");
  const link = async () => { const r = await a.call("hub_file_read", { room: w.roomId, file: fileId }); expect(r.data).not.toHaveProperty("text"); return rig!.base + new URL(r.data.download.url).pathname; };
  expect(w.reads()).toEqual([]);                                     // issuing a link reads nothing
  const late = await link(); w.advance(5 * 60_000); expect((await fetch(late)).status).toBe(404);
  const off = await link();
  expect((await rig!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.roomId}/ai-apps`, { enabled: false })).status).toBe(200);
  expect((await fetch(off)).status).toBe(403); expect((await fetch(off)).status).toBe(404);   // spent even when refused
  expect((await rig!.call(w.admin, "PATCH", `/hub/v1/rooms/${w.roomId}/ai-apps`, { enabled: true })).status).toBe(200);
  const ended = await link();
  expect((await rig!.call(w.browser, "DELETE", `/hub/v1/me/ai-apps/${a.appId}`)).status).toBe(200);
  expect((await fetch(ended)).status).toBe(403);
  expect(w.reads()).toEqual([]);
  expect((await fetch(rig!.base + "/mcp/files/" + "A".repeat(43))).status).toBe(404);
  expect((await fetch(rig!.base + "/mcp/files/short")).status).toBe(404);
});

it("opens only files the person can see in that room", async () => {
  const w = await world(), a = await w.app();
  const other = await rig!.call(w.admin, "POST", "/hub/v1/rooms", { name: "Private", people: [] });
  const hidden = await w.share("secret.txt", "not yours", other.json.room.id, w.admin);
  expect(await a.call("hub_file_read", { room: w.roomId, file: hidden })).toMatchObject({ ok: false, code: "not-found" });
  expect(await a.call("hub_file_read", { room: other.json.room.id, file: hidden })).toMatchObject({ ok: false, code: "not-found" });
  expect(await a.call("hub_file_read", { room: w.roomId, file: randomUUID() })).toMatchObject({ ok: false, code: "not-found" });
  expect(w.reads()).toEqual([]);
});

it("allows 30 files an hour per person", async () => {
  const w = await world(), a = await w.app(), fileId = await w.share("n.txt", "x");
  for (let i = 0; i < 30; i++) expect((await a.call("hub_file_read", { room: w.roomId, file: fileId })).data.text).toBe("x");
  expect(await a.call("hub_file_read", { room: w.roomId, file: fileId })).toMatchObject({ ok: false, code: "backpressure", message: "Not opened: 30 files an hour is the limit." });
  w.advance(60 * 60_000);                                            // the next hour (the old token has expired too)
  expect((await (await w.app()).call("hub_file_read", { room: w.roomId, file: fileId })).data.text).toBe("x");
});

it("#4970: removing the person from the room refuses the next read and a link issued before", async () => {
  const w = await world(), a = await w.app(), text = await w.share("a.txt", "x"), pdf = await w.share("b.pdf", "%PDF-1.4");
  const linked = await a.call("hub_file_read", { room: w.roomId, file: pdf }), url = rig!.base + new URL(linked.data.download.url).pathname;
  const me = rig!.db.prepare("SELECT id FROM hub_room_members WHERE room_id=? AND kind='person' AND subject=?").get(w.roomId, personKeyString(w.member)) as { id: string };
  expect((await rig!.call(w.admin, "DELETE", `/hub/v1/rooms/${w.roomId}/members/${me.id}`)).status).toBe(200);
  expect(await a.call("hub_file_read", { room: w.roomId, file: text })).toMatchObject({ ok: false, code: "not-found" });
  expect((await fetch(url)).status).toBe(404);
  expect(w.reads()).toEqual([]);
});

it("#4970: a person outside the room can't open its files by guessing the room or file id", async () => {
  const w = await world(), fileId = await w.share("a.txt", "members only"), outsider = await w.app(HUB_MCP_SCOPES, w.outsider);
  expect(await outsider.call("hub_file_read", { room: w.roomId, file: fileId })).toMatchObject({ ok: false, code: "not-found" });
  expect(await outsider.call("hub_file_read", { room: "Project", file: fileId })).toMatchObject({ ok: false, code: "not-found" });
  expect(w.reads()).toEqual([]);
});

it("a link stops working when the app's scopes are narrowed to exclude files:read", async () => {
  const w = await world(), a = await w.app(), pdf = await w.share("b.pdf", "%PDF-1.4");
  const linked = await a.call("hub_file_read", { room: w.roomId, file: pdf }), url = rig!.base + new URL(linked.data.download.url).pathname;
  const narrowed = await w.form("/mcp/oauth/token", { grant_type: "refresh_token", client_id: a.clientId, refresh_token: a.credentials.refresh_token, resource, scope: "rooms:read" });
  expect(narrowed.status).toBe(200);
  expect((await fetch(url)).status).toBe(403);
  expect(w.reads()).toEqual([]);
});

it("runs at most 2 link fetches per app at once; a third is refused without spending its link", async () => {
  const w = await world(), a = await w.app(), pdf = await w.share("b.pdf", "%PDF-1.4");
  const link = async () => rig!.base + new URL((await a.call("hub_file_read", { room: w.roomId, file: pdf })).data.download.url).pathname;
  const urls = [await link(), await link(), await link()];
  let release!: () => void; const gate = new Promise<void>(y => { release = y; });
  const real = HubMcpTools.prototype.linkFile;
  vi.spyOn(HubMcpTools.prototype, "linkFile").mockImplementation(async function (this: HubMcpTools, ...args: Parameters<HubMcpTools["linkFile"]>) { await gate; return real.apply(this, args); });
  const held = [fetch(urls[0]!), fetch(urls[1]!)];
  for (let i = 0; i < 50 && vi.mocked(HubMcpTools.prototype.linkFile).mock.calls.length < 2; i++) await new Promise(y => setTimeout(y, 10));
  expect((await fetch(urls[2]!)).status).toBe(429);
  release(); expect((await Promise.all(held)).map(r => r.status)).toEqual([200, 200]);
  expect((await fetch(urls[2]!)).status).toBe(200);                  // the refused fetch did not spend it
});

it(`holds at most ${HUB_FILE_LINKS_PER_APP} open links per app`, async () => {
  const w = await world(), a = await w.app(), pdf = await w.share("b.pdf", "%PDF-1.4");
  const insert = rig!.db.prepare("INSERT INTO hub_mcp_file_links VALUES(?,?,?,?,?)"), until = Date.now() + 60_000;
  for (let i = 0; i < HUB_FILE_LINKS_PER_APP; i++) insert.run(`seed-${i}`, a.appId, w.roomId, pdf, until);
  expect(await a.call("hub_file_read", { room: w.roomId, file: pdf })).toMatchObject({ ok: false, code: "backpressure" });
  rig!.db.prepare("DELETE FROM hub_mcp_file_links WHERE token_hash='seed-0'").run();
  expect((await a.call("hub_file_read", { room: w.roomId, file: pdf })).data.download.singleUse).toBe(true);
});
