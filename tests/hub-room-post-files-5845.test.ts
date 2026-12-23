/** #5845: an agent's own post in a group room carries files, over the real Hub link: who can open them, what is refused, and older versions. */
import Database from "better-sqlite3";
import { createDecipheriv, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { roomLinkWorld, sha256 } from "./helpers/hub-room-link-world.js";
import { HubRoomPostAdapter } from "../src/hub/member/room-post.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";

const CAP = "room-post-files-v1", PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(400_000, 7)]);
const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });
async function world(without?: { hub?: string; fleet?: string }) {
  mkdirSync(".artifacts", { recursive: true });
  const root = mkdtempSync(join(process.cwd(), ".artifacts/hub-post-files-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = join(root, "state"), inputs: HubRepresentativeDelivery[] = [];
  const w = await roomLinkWorld({ ports: hubListenerPorts(), root, stateDir, inboxDir: join(stateDir, "inbox"), agent: "notes", ...(without ? { without } : {}),
    deliver: async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; } });
  cleanup.push(w.close);
  const file = (name: string, bytes: Buffer | string) => { const path = join(root, name); writeFileSync(path, bytes); return path; };
  const send = (text: string, files: string[], operationId = randomUUID()) => w.posts.post({ agent: "notes", current: () => true }, { room: w.roomId, text, files, operationId });
  const agentPosts = async () => (await w.messages()).filter(m => m.author.kind === "agent");
  return { ...w, inputs, file, send, agentPosts };
}

it("an agent posts a picture nobody asked for: members open the same bytes, others can't, and deleting the post removes it", async () => {
  const w = await world(), sent = await w.send("this week's chart", [w.file("chart.png", PNG)]);
  expect(sent).toMatchObject({ ok: true, roomId: w.roomId });
  const [post] = await w.agentPosts();
  expect(post).toMatchObject({ text: "this week's chart", files: [{ name: "chart.png", mime: "image/png", size: PNG.length }] });
  const url = post!.files![0]!.url, got = await w.alex("GET", url);
  expect(got).toMatchObject({ status: 200, type: "image/png" }); expect(sha256(got.bytes)).toBe(sha256(PNG));
  expect((await w.carol("GET", url)).status).not.toBe(200);
  await w.olivia("DELETE", `/hub/v1/rooms/${w.roomId}/messages/${post!.id}`);
  expect((await w.alex("GET", url)).status).not.toBe(200);
}, 40_000);

it("after its answer, the agent follows up with a PDF and no text", async () => {
  const w = await world();
  await w.post(w.alex, "@Notes the report please", { ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 15_000 });
  await w.adapter.report({ caller: "notes", correlationId: w.inputs[0]!.correlationId, text: "On its way." });
  expect(await w.send("", [w.file("report.pdf", "%PDF-1.7 report")])).toMatchObject({ ok: true });
  await vi.waitFor(async () => expect((await w.agentPosts()).map(m => [m.text, m.files?.map(f => f.name) ?? []])).toEqual([["On its way.", []], ["", ["report.pdf"]]]), { timeout: 10_000 });
}, 40_000);

it("one refused file refuses the post: nothing appears, and the agent is told which file and why", async () => {
  const w = await world(), good = w.file("good.txt", "fine"), put = vi.spyOn(w.postLink(), "putFile");
  const why = async (...files: string[]) => { const r = await w.send("look", files); expect(r).toMatchObject({ ok: false, code: "invalid" }); return (r as { message: string }).message; };
  expect(await why(good, w.file("fake.png", "not a picture"))).toBe("Not sent: fake.png: not the image its name says");
  expect(await why(good, w.file("empty.txt", ""))).toBe("Not sent: empty.txt: empty");
  expect(await why(w.file("big.txt", Buffer.alloc(20 * 1024 * 1024 + 1, 97)))).toBe("Not sent: big.txt: over the size limit");
  expect(await why(...[1, 2, 3].map(i => w.file(`m${i}.txt`, Buffer.alloc(17 * 1024 * 1024, 96 + i))))).toBe("Not sent: more than 50 MB together");
  expect(await why(join(good, "..", "missing.txt"))).toBe("Not sent: missing.txt: cannot be read");
  expect(put).not.toHaveBeenCalled(); expect(await w.agentPosts()).toEqual([]);
}, 40_000);

it("a lost reply is not confirmed; the same call again finds the one post", async () => {
  const w = await world(), link = w.postLink(), post = link.post, id = randomUUID(), files = [w.file("a.txt", "a"), w.file("b.txt", "b")];
  link.post = async value => { await post(value); throw new Error("the reply was lost"); };
  expect(await w.send("two files", files, id)).toEqual({ ok: false, code: "uncertain" });
  link.post = post;
  expect(await w.send("two files", files, id)).toMatchObject({ ok: true });
  expect((await w.agentPosts()).map(m => m.files?.map(f => f.name))).toEqual([["a.txt", "b.txt"]]);
}, 40_000);

it("files that don't reach the Hub: the agent is told that nothing was posted", async () => {
  const w = await world(); w.postLink().putFile = async () => { throw new Error("link closed"); };
  expect(await w.send("look", [w.file("a.txt", "a")])).toEqual({ ok: false, code: "unavailable", message: "Not sent: the files didn't reach the Hub. Try again." });
  expect(await w.agentPosts()).toEqual([]);
}, 40_000);

it("the Hub binds only this Fleet's own complete files, and a refused one undoes the post", async () => {
  const w = await world(), link = w.postLink(), id = randomUUID(), bytes = Buffer.from("not a picture");
  const raw = (ref: object) => link.post({ exposureId: w.exposureId, room: w.roomId, text: "raw", idempotencyKey: randomUUID(), attachments: [ref as never] });
  const ref = { id, name: "a.txt", size: bytes.length, mime: "text/plain", sha256: sha256(bytes) };
  expect(await raw(ref)).toMatchObject({ ok: false });                                          // never sent
  await link.putFile!({ id, offset: 0, total: bytes.length, sha256: ref.sha256, data: bytes.toString("base64") });
  expect(await raw({ ...ref, name: "a.png", mime: "image/png" })).toMatchObject({ ok: false });      // not the image its name says
  expect(await w.agentPosts()).toEqual([]);
  expect(await raw(ref)).toMatchObject({ ok: true });
}, 40_000);

it("an older Hub: the agent is told, and nothing is sent; text still works", async () => {
  const w = await world({ hub: CAP }), put = vi.spyOn(w.postLink(), "putFile");
  expect(await w.send("look", [w.file("a.txt", "a")])).toEqual({ ok: false, code: "invalid", message: "Not sent: this Hub can't take files in this chat yet. Send the text alone, or attach the files to an answer." });
  expect(put).not.toHaveBeenCalled(); expect(await w.send("look", [])).toMatchObject({ ok: true });
}, 40_000);

it("a Fleet that didn't negotiate it can't post files, whatever it sends", async () => {
  const w = await world({ fleet: CAP }), link = w.postLink(), id = randomUUID(), bytes = Buffer.from("a");
  expect(w.features().has(CAP)).toBe(false);
  await link.putFile!({ id, offset: 0, total: 1, sha256: sha256(bytes), data: bytes.toString("base64") });
  await expect(link.post({ exposureId: w.exposureId, room: w.roomId, text: "raw", idempotencyKey: randomUUID(), attachments: [{ id, name: "a.txt", size: 1, mime: "text/plain", sha256: sha256(bytes) }] })).rejects.toThrow();
  expect(await w.agentPosts()).toEqual([]);
}, 40_000);

it("going back to an older Fleet: its journal reader never meets a group post with `files`", async () => {
  // That reader refuses the whole journal, and the Hub connection with it, when a post without `direct` has `files` or `attachments`.
  const db = new Database(":memory:"); cleanup.push(() => { db.close(); });
  const key = Buffer.alloc(32, 17), id = randomUUID(), local = { exposureId: randomUUID(), revision: 1, consentId: randomUUID(), token: "t" };
  const ref = { id: randomUUID(), name: "a.txt", size: 1, mime: "text/plain", sha256: "1".repeat(64) }, options = { db, binding: "b", encryptionKey: key, current: () => true, local: () => local,
    files: { prepare: async () => [{ ref, bytes: Buffer.from("a") }], send: async () => {} } as never };
  const adapter = new HubRoomPostAdapter(options);
  adapter.connected({ features: new Set(["welcome-caps-v1", "room-ask-v1", "room-post-v1", "attachments-v1", CAP]), current: () => true, putFile: async () => {}, list: vi.fn(), post: async () => { throw new Error("lost"); } });
  await adapter.post({ agent: "notes", current: () => true }, { room: randomUUID(), text: "x", files: ["a.txt"], operationId: id });
  const bytes = Buffer.from((db.prepare("SELECT value FROM hub_room_posts").get() as { value: string }).value, "base64"), open = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  open.setAAD(Buffer.from(JSON.stringify(["agend-room-post-v1", "b", id]))); open.setAuthTag(bytes.subarray(12, 28));
  const saved = JSON.parse(Buffer.concat([open.update(bytes.subarray(28)), open.final()]).toString("utf8"));
  expect(saved).toMatchObject({ roomFiles: ["a.txt"], roomAttachments: [ref] });
  for (const old of ["direct", "files", "attachments"]) expect(saved).not.toHaveProperty(old);
  adapter.close(); expect(() => new HubRoomPostAdapter(options)).not.toThrow();
});
