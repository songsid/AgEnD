/** #3226 D at the room level (createHubHttp + member receiver): a link that loses attachments-v1, and room scoping. */
import { afterEach, expect, it, vi } from "vitest";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { messageContentDigest } from "../src/hub/identity.js";
import type { HubExposure, PersonKey } from "../src/hub/types.js";

type Rig = Awaited<ReturnType<typeof s3bRig>>;
let rig: Rig | null = null;
afterEach(async () => { await rig?.close(); rig = null; });
const exposure = (fleetId: string, owner: PersonKey, name: string): HubExposure => ({ id: randomUUID(), fleetId, owner, displayName: name, revision: 1, state: "published",
  dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) });
async function world(r: Rig, names = ["Sales"]) {
  const owner = r.addPerson("olivia", "Olivia"); r.addPerson("alex", "Alex");
  const fleetId = randomUUID(), link = r.link(fleetId, owner, 1, ["attachments-v1"]), es = names.map(n => exposure(fleetId, owner, n));
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: es }, link) as never, link);
  const o = await r.signIn("olivia"), a = await r.signIn("alex"), rooms: string[] = [], grants: string[] = [];
  for (const e of es) {
    const g = await r.fixtureGrant(o, { exposureId: e.id, exposureRevision: 1, login: "alex", days: 7 });
    grants.push(g.json.grant.id);
    rooms.push((await r.call(a, "POST", "/hub/v1/rooms", { exposureId: e.id, grantId: g.json.grant.id })).json.room.id);
  }
  const upload = async (roomId: string, name: string, body: string | Blob) => {
    const res = await fetch(`${r.base}/hub/v1/rooms/${roomId}/files`, { method: "POST", body, headers: { Origin: "https://hub.example.test", Cookie: a.cookie, "X-AgEnD-Hub-CSRF": a.csrf, "X-File-Name": name } });
    return { status: res.status, json: await res.json() as any };
  };
  return { owner, fleetId, link, es, o, a, rooms, grants, upload };
}

it("deletes only the asker's own question, including its bound file, and withdraws queued delivery", async () => {
  rig = await s3bRig({ attachments: true, realAudit: true });
  const w = await world(rig), room = w.rooms[0]!, path = `/hub/v1/rooms/${room}/messages`;
  rig.setTransport(false);
  const upload = await w.upload(room, "statement.txt", "private text file");
  expect(upload.status).toBe(200);
  const asked = await rig.call(w.a, "POST", path, { idempotencyKey: randomUUID(), text: "private question", files: [upload.json.file.id] });
  expect(asked.status).toBe(200);
  const target = `${path}/${asked.json.id}`;
  expect((await rig.call(w.o, "DELETE", target)).status).toBe(404);
  expect((await rig.call(w.a, "DELETE", target)).status).toBe(200);
  expect((await rig.call(w.a, "DELETE", target)).status).toBe(200);
  expect(rig.db.prepare("SELECT stage, reason_code FROM hub_messages WHERE id=?").get(asked.json.id))
    .toEqual({ stage: "cancelled", reason_code: "author-deleted" });
  const last = await rig.call(w.a, "GET", path);
  expect(last.json.messages[0]).toMatchObject({ id: asked.json.id, removed: "author", text: "" });
  expect(last.json.messages[0]).not.toHaveProperty("files");
  expect(JSON.stringify(last.json)).not.toContain("private question");
  expect(rig.db.prepare("SELECT 1 FROM hub_attachments WHERE id=?").get(upload.json.file.id)).toBeUndefined();
  expect(rig.db.prepare("SELECT reason_code,content_ref FROM hub_audit WHERE action='question.deleted' AND message_id=?").all(asked.json.id))
    .toEqual([{ reason_code: "author", content_ref: null }]);
});

it("a link that loses attachments-v1: a new question with files is refused, and a queued one fails visibly instead of being sent without them", async () => {
  rig = await s3bRig({ attachments: true }); const w = await world(rig);
  rig.setTransport(false);
  const one = await w.upload(w.rooms[0]!, "one.txt", "first"), two = await w.upload(w.rooms[0]!, "two.txt", "second");
  expect([one.status, two.status]).toEqual([200, 200]);
  const asked = await rig.call(w.a, "POST", `/hub/v1/rooms/${w.rooms[0]}/messages`, { idempotencyKey: randomUUID(), text: "with a file", files: [one.json.file.id] });
  expect(asked.status).toBe(200);
  // The member reconnects as an older build: its new link has no optional features.
  w.link.alive = false;
  const older = rig.link(w.fleetId, w.owner, 2);
  await rig.http.receive(rig.frame("exposure.snapshot", { revision: 1, exposures: w.es }, older) as never, older);
  expect((await rig.call(w.a, "GET", "/hub/v1/rooms")).json.rooms[0].features).toEqual([]);
  const refused = await rig.call(w.a, "POST", `/hub/v1/rooms/${w.rooms[0]}/messages`, { idempotencyKey: randomUUID(), text: "another", files: [two.json.file.id] });
  expect(refused.status).toBe(400); expect(refused.json.code).toBe("incompatible");
  rig.setTransport(true);
  await rig.http.receive(rig.frame("reconcile", { afterReceiptSequence: 0, messages: [] }, older) as never, older);
  await vi.waitFor(() => expect(rig!.db.prepare("SELECT stage, reason_code FROM hub_messages").get()).toEqual({ stage: "failed", reason_code: "incompatible" }));
  expect(rig.sent.filter(s => s.frame.type === "question")).toHaveLength(0);
  expect(rig.audits.some(x => x.action === "question.failed" && x.reasonCode === "incompatible")).toBe(true);
});

it("M-5438: a one-to-one download of a file stored under a name that reverses its text gives the clean name", async () => {
  rig = await s3bRig({ attachments: true }); const w = await world(rig), f = (await w.upload(w.rooms[0]!, "notes.txt", "hello")).json.file;
  rig.db.prepare("UPDATE hub_attachments SET name=? WHERE id=?").run("notes\u202Eexe.txt", f.id);
  const got = await rig.call(w.a, "GET", f.url); expect(got.status).toBe(200); expect(got.text).toBe("hello");
  expect(got.headers.get("content-disposition")).toBe("attachment; filename*=UTF-8''notesexe.txt");
});

it("M-5438: a one-to-one question sends such a stored name clean, under a checksum of the clean name; the same request again is the same question", async () => {
  rig = await s3bRig({ attachments: true }); const w = await world(rig), room = w.rooms[0]!, f = (await w.upload(room, "notes.txt", "hello")).json.file;
  rig.db.prepare("UPDATE hub_attachments SET name=? WHERE id=?").run("notes\u202Eexe.txt", f.id);
  const body = { idempotencyKey: randomUUID(), text: "look", files: [f.id] }, path = `/hub/v1/rooms/${room}/messages`;
  const asked = await rig.call(w.a, "POST", path, body); expect(asked.status).toBe(200);
  await vi.waitFor(() => expect(rig!.sent.some(s => s.frame.type === "question")).toBe(true));
  const { text, identity, attachments } = rig.sent.find(s => s.frame.type === "question")!.frame.payload as any;
  expect(attachments.map((a: any) => a.name)).toEqual(["notesexe.txt"]);
  expect(identity.contentDigest).toBe(messageContentDigest("question", text, { attachments }));   // what the Fleet checks
  expect((await rig.call(w.a, "POST", path, body)).json.id).toBe(asked.json.id);
});

it("a file belongs to its room: another room of the same asker cannot serve or attach it", async () => {
  rig = await s3bRig({ attachments: true }); const w = await world(rig, ["Sales", "Support"]);
  const f = await w.upload(w.rooms[0]!, "a.txt", "room one");
  expect((await rig.call(w.a, "GET", f.json.file.url)).status).toBe(200);
  expect((await rig.call(w.a, "GET", `/hub/v1/rooms/${w.rooms[1]}/files/${f.json.file.id}`)).status).toBe(404);
  expect((await rig.call(w.a, "POST", `/hub/v1/rooms/${w.rooms[1]}/messages`, { idempotencyKey: randomUUID(), text: "x", files: [f.json.file.id] })).status).toBe(404);
});

it("M-4144: an image with no words is a one-to-one question; no words and no files is still refused", async () => {
  rig = await s3bRig({ attachments: true }); const w = await world(rig);
  const empty = await rig.call(w.a, "POST", `/hub/v1/rooms/${w.rooms[0]}/messages`, { idempotencyKey: randomUUID(), text: "   " });
  expect([empty.status, empty.json.code]).toEqual([400, "invalid"]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("image body")]);
  const f = await w.upload(w.rooms[0]!, "chart.png", new Blob([png]));
  expect(f.status).toBe(200);
  const asked = await rig.call(w.a, "POST", `/hub/v1/rooms/${w.rooms[0]}/messages`, { idempotencyKey: randomUUID(), text: "", files: [f.json.file.id] });
  expect(asked.status).toBe(200);
  await rig.http.receive(rig.frame("reconcile", { afterReceiptSequence: 0, messages: [] }, w.link) as never, w.link);
  await vi.waitFor(() => expect(rig!.sent.some(s => s.frame.type === "question")).toBe(true));
  const q = rig.sent.find(s => s.frame.type === "question")!.frame as any;
  expect(q.payload.text).toBe("");
  expect(q.payload.attachments.map((a: { id: string }) => a.id)).toEqual([f.json.file.id]);
  const history = await rig.call(w.a, "GET", `/hub/v1/rooms/${w.rooms[0]}/messages`);
  expect(history.status).toBe(200);
});

// ── Prism R1 on #3247 ────────────────────────────────────────────────────────────────────────────────────────────────

/** A question with one file, sent to the fleet; returns how to pull its first chunk. */
async function sentWithFile(r: Rig) {
  const w = await world(r);
  const f = await w.upload(w.rooms[0]!, "secret.txt", "private question file");
  const asked = await r.call(w.a, "POST", `/hub/v1/rooms/${w.rooms[0]}/messages`, { idempotencyKey: randomUUID(), text: "see file", files: [f.json.file.id] });
  expect(asked.status).toBe(200);
  await r.http.receive(r.frame("reconcile", { afterReceiptSequence: 0, messages: [] }, w.link) as never, w.link);
  await vi.waitFor(() => expect(r.sent.some(s => s.frame.type === "question")).toBe(true));
  const get = () => r.http.receive(r.frame("attachment.get", { id: f.json.file.id, offset: 0 }, w.link) as never, w.link) as Promise<any>;
  return { ...w, fileId: f.json.file.id, get };
}
it("P1: every chunk is a fresh disclosure — a permitted pull works; after a grant revoke, an exposure withdrawal or a disabled person it is refused", async () => {
  for (const change of ["none", "revoke", "withdraw", "disable-asker", "disable-owner"] as const) {
    rig = await s3bRig({ attachments: true }); const w = await sentWithFile(rig);
    if (change === "revoke") expect((await rig.fixtureRevokeGrant(w.o, w.grants[0], 1)).status).toBe(200);   // the real catalog path
    if (change === "withdraw") await rig.http.receive(rig.frame("exposure.snapshot", { revision: 2, exposures: [] }, w.link) as never, w.link);
    if (change === "disable-asker") rig.setEligible("alex", false); await rig.refreshPerson("alex");
    if (change === "disable-owner") rig.setEligible("olivia", false); await rig.refreshPerson("olivia");
    if (change === "none") expect(Buffer.from((await w.get()).payload.data, "base64").toString()).toBe("private question file");
    else await expect(w.get(), change).rejects.toThrow();
    await rig.close(); rig = null;
  }
});
it("P1: a revocation that lands while the eligibility check is held stops that very chunk", async () => {
  rig = await s3bRig({ attachments: true }); const w = await sentWithFile(rig);
  rig.forgetEligibility("alex"); rig.forgetEligibility("olivia");   // M-4143: no kept answer, so the check reads the directory
  const real = rig.directory.checkEligibility.bind(rig.directory);
  let release!: () => void; const held = new Promise<void>(r => { release = r; });
  rig.directory.checkEligibility = async (key) => { await held; return real(key); };
  const pending = w.get();
  await new Promise(r => setTimeout(r, 20));
  await rig.http.receive(rig.frame("exposure.snapshot", { revision: 2, exposures: [] }, w.link) as never, w.link);
  release();
  await expect(pending).rejects.toThrow();
});

/** Upload with a body that never ends (a held connection). Resolves with the status, or "pending" if none came in time. */
async function heldUpload(r: Rig, b: { cookie: string; csrf: string }, roomId: string, length = 1_000_000) {
  const { request } = await import("node:http");
  const url = new URL(`${r.base}/hub/v1/rooms/${roomId}/files`);
  return new Promise<number | "pending">((resolve) => {
    const req = request({ host: url.hostname, port: url.port, path: url.pathname, method: "POST", headers: { Origin: "https://hub.example.test", Cookie: b.cookie,
      "X-AgEnD-Hub-CSRF": b.csrf, "X-File-Name": "big.txt", "Content-Length": String(length) } }, (res) => { resolve(res.statusCode ?? 0); res.resume(); });
    req.on("error", () => resolve(0));
    req.write(Buffer.alloc(1024, 97));                                   // a first piece, then nothing more
    setTimeout(() => { resolve("pending"); req.destroy(); }, 1500);
  });
}
it("P2: an upload is refused before its body is read — unknown room, no feature, missing length — and held bodies are capped per session", async () => {
  rig = await s3bRig({ attachments: true }); const w = await world(rig);
  expect(await heldUpload(rig, w.a, randomUUID())).toBe(404);              // answered while the body is still open
  const plain = await fetch(`${rig.base}/hub/v1/rooms/${w.rooms[0]}/files`, { method: "POST", headers: { Origin: "https://hub.example.test", Cookie: w.a.cookie, "X-AgEnD-Hub-CSRF": w.a.csrf, "X-File-Name": "a.txt" },
    body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode("abc")); c.close(); } }), duplex: "half" } as RequestInit);
  expect(plain.status).toBe(411);
  // Two bodies held open for this session, a third is refused at once (429), and capacity returns when they end.
  const a = heldUpload(rig, w.a, w.rooms[0]!), b = heldUpload(rig, w.a, w.rooms[0]!);
  await new Promise(r => setTimeout(r, 200));
  expect(await heldUpload(rig, w.a, w.rooms[0]!)).toBe(429);
  expect([await a, await b]).toEqual(["pending", "pending"]);
  await new Promise(r => setTimeout(r, 200));
  expect((await w.upload(w.rooms[0]!, "ok.txt", "fine")).status).toBe(200);
  // A link without the feature: refused before reading.
  w.link.alive = false; const older = rig.link(w.fleetId, w.owner, 2);
  await rig.http.receive(rig.frame("exposure.snapshot", { revision: 1, exposures: w.es }, older) as never, older);
  expect(await heldUpload(rig, w.a, w.rooms[0]!)).toBe(400);
});

it("refuses a download when the grant is revoked while opening the segments", async () => {
  const r = rig = await s3bRig({ attachments: true }), w = await world(r);
  const f = await w.upload(w.rooms[0]!, "private.txt", "restricted bytes");
  const store = r.httpDeps.attachments!, download = store.download.bind(store);
  let revoked = false;
  vi.spyOn(store, "download").mockImplementationOnce(async (...args) => {
    const bytes = await download(...args);
    revoked = (await r.fixtureRevokeGrant(w.o, w.grants[0], 1)).status === 200;
    return bytes;
  });
  const reply = await r.call(w.a, "GET", f.json.file.url);
  expect(revoked).toBe(true);
  expect([403, 404, 410]).toContain(reply.status);
});

it.each(["held", "renamed"])("rechecks the direct room and file after decryption (%s)", async change => {
  const r = rig = await s3bRig({ attachments: true, realAudit: true }), w = await world(r);
  const room = w.rooms[0]!, f = (await w.upload(room, "a.txt", "secret")).json.file;
  const store = r.httpDeps.attachments!, download = store.download.bind(store);
  vi.spyOn(store, "download").mockImplementationOnce(async (...args) => {
    const bytes = await download(...args);
    // Holding the room leaves the grant intact. A rename leaves access and digest intact.
    if (change === "held") r.db.prepare("UPDATE hub_rooms SET state='held' WHERE id=?").run(room);
    else r.db.prepare("UPDATE hub_attachments SET name='other.txt' WHERE id=?").run(f.id);
    return bytes;
  });
  const reply = await r.call(w.a, "GET", f.url);
  expect(reply.status).toBe(change === "held" ? 403 : 410);
  expect(r.db.prepare("SELECT 1 FROM hub_audit WHERE action='file.read' AND result='allowed'").get()).toBeUndefined();
});

it.each(["paused", "held", "incompatible"] as const)("rejects a prepared direct upload before publication (%s)", async change => {
  const r = rig = await s3bRig({ attachments: true, realAudit: true }), w = await world(r);
  const store = r.httpDeps.attachments!, upload = store.upload.bind(store);
  let prepared = false;
  vi.spyOn(store, "upload").mockImplementationOnce((name, bytes, check, commit) =>
    upload(name, bytes, check, save => {
      prepared = true;
      if (change === "paused") r.db.prepare("UPDATE hub_exposures SET sharing_paused=1, sharing_epoch=sharing_epoch+1 WHERE id=?").run(w.es[0]!.id);
      else if (change === "held") r.db.prepare("UPDATE hub_rooms SET state='held' WHERE id=?").run(w.rooms[0]!);
      else { w.link.alive = false; r.link(w.fleetId, w.owner, 2); }
      return commit(save);
    }));
  const reply = await w.upload(w.rooms[0]!, "hidden.txt", "do not publish");
  expect(prepared).toBe(true);
  // The permit detects a changed sharing epoch first. Holding the room leaves that permit unchanged.
  const expected = { paused: [409, "stale"], held: [403, "revoked"], incompatible: [400, "incompatible"] };
  expect([reply.status, reply.json.code]).toEqual(expected[change]);
  expect(r.db.prepare("SELECT 1 FROM hub_attachments").get()).toBeUndefined();
  expect(r.db.prepare("SELECT 1 FROM hub_attachment_blobs").get()).toBeUndefined();
  expect(r.db.prepare("SELECT 1 FROM hub_attachment_segments").get()).toBeUndefined();
  expect(r.db.prepare("SELECT 1 FROM hub_audit WHERE action='file.upload' AND result='allowed'").get()).toBeUndefined();
});

it("rejects a completed answer from a member link lost after admission", async () => {
  const r = rig = await s3bRig({ attachments: true }), w = await world(r);
  const store = r.httpDeps.attachments!, receive = store.receive.bind(store);
  const bytes = Buffer.from("answer"), id = randomUUID();
  const frame = r.frame("attachment.put", { id, offset: 0, total: bytes.length,
    sha256: createHash("sha256").update(bytes).digest("hex"), data: bytes.toString("base64") }, w.link);
  vi.spyOn(store, "receive").mockImplementationOnce((fleet, chunk, read, write, check) =>
    receive(fleet, chunk, read, work => { w.link.alive = false; return write(work); }, check));
  await expect(r.http.receive(frame as never, w.link)).rejects.toMatchObject({ code: "stale" });
  expect(w.link.alive).toBe(false);
  expect(store.row(r.db, id)).toBeUndefined();
  expect(r.db.prepare("SELECT 1 FROM hub_attachment_blobs").get()).toBeUndefined();
});
