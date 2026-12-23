/** #5845 part 2: a Hub room takes a file of any type, both ways, over the real Hub link. What the Hub doesn't show itself is only ever a download. */
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { roomLinkWorld, sha256 } from "./helpers/hub-room-link-world.js";
import { page } from "./helpers/app-harness.js";
import { HubMemberFiles } from "../src/hub/member/attachments.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";

const CAP = "any-file-v1", cleanup: (() => Promise<void> | void)[] = [];
const FILES: Record<string, string> = { "all.zip": "PK\u0003\u0004", "logo.svg": "<svg xmlns='http://www.w3.org/2000/svg' onload='alert(1)'/>", "run.sh": "#!/bin/sh\necho hi", "tool.exe": "MZ", "conf.yaml": "a: 1", "page.xhtml": "<script>alert(1)</script>", "clip.mp4": "....ftyp", Makefile: "all:" };
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });
async function world(without?: { hub?: string; fleet?: string }, receipt?: Parameters<typeof roomLinkWorld>[0]["receipt"]) {
  mkdirSync(".artifacts", { recursive: true });
  const root = mkdtempSync(join(process.cwd(), ".artifacts/hub-any-file-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = join(root, "state"), inputs: HubRepresentativeDelivery[] = [];
  const w = await roomLinkWorld({ ports: hubListenerPorts(), root, stateDir, inboxDir: join(stateDir, "inbox"), agent: "notes", ...(without ? { without } : {}), ...(receipt ? { receipt } : {}),
    deliver: async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; } });
  cleanup.push(w.close);
  const file = (name: string, bytes: string) => { const path = join(root, name); writeFileSync(path, bytes); return path; };
  return { ...w, inputs, file };
}

it("an agent posts files of any type; a member gets the same bytes, always as a download, however the link is opened", async () => {
  const w = await world(), names = Object.keys(FILES);
  expect(await w.posts.post({ agent: "notes", current: () => true }, { room: w.roomId, text: "all of them", files: names.map(n => w.file(n, FILES[n]!)), operationId: randomUUID() })).toMatchObject({ ok: true });
  const files = (await w.messages()).find(m => m.author.kind === "agent")!.files!;
  expect(files.map(f => f.name)).toEqual(names);
  for (const f of files) {
    expect(f.mime, f.name).toBe("application/octet-stream");
    for (const url of [f.url, `${f.url}/inline`, `${f.url}?inline=1`]) {
      const got = await w.alex("GET", url);
      expect(got, url).toMatchObject({ status: 200, type: "application/octet-stream" }); expect(got.disposition).toMatch(/^attachment;/);
      expect(sha256(got.bytes)).toBe(sha256(FILES[f.name]!));
    }
    expect((await w.carol("GET", f.url)).status).not.toBe(200);
  }
}, 60_000);

it("a person's files of any type reach the agent's inbox; its answer can carry them too; a fake picture is still refused", async () => {
  const w = await world(), names = ["all.zip", "run.sh", "logo.svg"];
  const ids = []; for (const n of names) ids.push(await w.upload(w.alex, n, Buffer.from(FILES[n]!)));
  await w.post(w.alex, "@Notes check these", { files: ids, ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 20_000 });
  const saved = [...w.inputs[0]!.text.matchAll(/\[📎 File: (\S+) → (\S+)\]/gu)];
  expect(saved.map(m => m[1])).toEqual(names);
  for (const [, name, path] of saved) expect(readFileSync(path!, "utf8")).toBe(FILES[name!]);
  const answer = (files: string[]) => w.adapter.report({ caller: "notes", correlationId: w.inputs[0]!.correlationId, text: "Here", extras: { files } });
  expect(await answer([w.file("fake.png", "MZ")])).toMatchObject({ ok: false, message: expect.stringContaining("not the image its name says") });
  expect(await answer([w.file("conf.yaml", FILES["conf.yaml"]!)])).toMatchObject({ ok: true });
  await vi.waitFor(async () => expect((await w.messages()).flatMap(m => m.author.kind === "agent" ? m.files ?? [] : []).map(f => f.name)).toEqual(["conf.yaml"]), { timeout: 20_000 });
  await expect(w.upload(w.alex, "fake.png", Buffer.from("MZ"))).rejects.toThrow("415");
}, 60_000);

it("a name can't hide its real type: characters that reverse the text are taken out, both ways", async () => {
  const w = await world(), trick = "invoice\u202Egpj.exe", id = await w.upload(w.alex, trick, Buffer.from("MZ"));
  await w.post(w.alex, "look", { files: [id] });
  expect(await w.posts.post({ agent: "notes", current: () => true }, { room: w.roomId, text: "and this", files: [w.file(`2${trick}`, "MZ"), w.file("\u2067報告.zip", "PK")], operationId: randomUUID() })).toMatchObject({ ok: true });
  expect((await w.messages()).flatMap(m => m.files ?? []).map(f => f.name)).toEqual(["invoicegpj.exe", "2invoicegpj.exe", "報告.zip"]);
  await expect(w.upload(w.alex, "\u202E.exe", Buffer.from("MZ"))).rejects.toThrow("400");   // nothing but a hidden name is left
}, 60_000);

it("M-5438: an older Fleet's answer and post under such a name still arrive, without those characters; so do names stored before the update", async () => {
  // As a Fleet before #5862 sends it: the file's own name, untouched.
  const prepare = HubMemberFiles.prototype.prepare, spy = vi.spyOn(HubMemberFiles.prototype, "prepare");
  spy.mockImplementation(async function (this: HubMemberFiles, agent, paths, anyType) {
    return (await prepare.call(this, agent, paths, anyType)).map((f, i) => ({ ...f, ref: { ...f.ref, name: basename(paths[i]!) } })); });
  cleanup.push(() => spy.mockRestore());
  const w = await world({ fleet: CAP }), agentFiles = async () => (await w.messages()).flatMap(m => m.author.kind === "agent" ? m.files ?? [] : []);
  await w.post(w.alex, "@Notes the notes please", { ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 20_000 });
  expect(await w.adapter.report({ caller: "notes", correlationId: w.inputs[0]!.correlationId, text: "Here", extras: { files: [w.file("notes\u202Eexe.txt", "a")] } })).toMatchObject({ ok: true });
  await vi.waitFor(async () => expect((await agentFiles()).map(f => f.name)).toEqual(["notesexe.txt"]), { timeout: 20_000 });
  expect(await w.posts.post({ agent: "notes", current: () => true }, { room: w.roomId, text: "one more", files: [w.file("\u2067plan.md", "b")], operationId: randomUUID() })).toMatchObject({ ok: true });
  expect((await agentFiles()).map(f => f.name)).toEqual(["notesexe.txt", "plan.md"]);
  expect((w.db.prepare("SELECT name FROM hub_attachments ORDER BY name").all() as { name: string }[]).map(r => r.name)).toEqual(["notesexe.txt", "plan.md"]);
  // A row from before the Hub's update still has its old name: neither the page nor the download shows it.
  w.db.prepare("UPDATE hub_attachments SET name=? WHERE name=?").run("notes\u202Eexe.txt", "notesexe.txt");
  const [old] = await agentFiles(); expect(old!.name).toBe("notesexe.txt");
  const got = await w.alex("GET", old!.url); expect(got.status).toBe(200); expect(got.disposition).toMatch(/filename\*=UTF-8''notesexe\.txt$/);
}, 60_000);

it("an older Hub: the agent's answer with another type is refused with the reason, before anything is sent", async () => {
  const w = await world({ hub: CAP });
  await w.post(w.alex, "@Notes the logs please", { ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 20_000 });
  const answer = (name: string, body: string) => w.adapter.report({ caller: "notes", correlationId: w.inputs[0]!.correlationId, text: "Here", extras: { files: [w.file(name, body)] } });
  expect(await answer("all.zip", "PK")).toMatchObject({ ok: false, message: expect.stringContaining("all.zip: this Hub takes only some types until it is updated") });
  expect(await answer("a.txt", "a")).toMatchObject({ ok: true });
}, 60_000);

it("a post under the owner's receipt carries the agent's files, shown under the person's name via the agent; a lapsed receipt sends nothing", async () => {
  const receiptId = `hmsg-${randomUUID()}`; let valid = true;
  const w = await world(undefined, (_caller, id) => id === receiptId ? { receiptId, current: () => valid, fresh: () => valid } : null);
  const send = (name: string) => w.posts.post({ agent: "notes", current: () => true }, { room: w.roomId, text: "For the team", files: [w.file(name, FILES[name]!)], operationId: randomUUID(), receiptId });
  expect(await send("all.zip")).toMatchObject({ ok: true });
  const [post] = (await w.messages()).filter(m => m.files?.length);
  expect(post).toMatchObject({ author: { kind: "person", name: "olivia", via: { name: "Notes" } }, files: [{ name: "all.zip", mime: "application/octet-stream" }] });
  expect(sha256((await w.alex("GET", post!.files![0]!.url)).bytes)).toBe(sha256(FILES["all.zip"]!));
  expect((await w.carol("GET", post!.files![0]!.url)).status).not.toBe(200);
  valid = false; expect(await send("run.sh")).toMatchObject({ ok: false, code: "denied" });
  expect((await w.messages()).flatMap(m => m.files ?? []).map(f => f.name)).toEqual(["all.zip"]);
}, 60_000);

it("an older Fleet in a group room still gets the files it can take, and the names of the others; the Hub keeps that form for every resend", async () => {
  const w = await world({ fleet: CAP });
  const ids = []; for (const [n, b] of [["a.txt", "a"], ["all.zip", "PK"], ["b.md", "b"], ["run.sh", "#!"]] as const) ids.push(await w.upload(w.alex, n, Buffer.from(b)));
  await w.post(w.alex, "@Notes check these", { files: ids, ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 20_000 });
  const text = w.inputs[0]!.text, saved = [...text.matchAll(/\[📎 File: (\S+) → (\S+)\]/gu)];
  expect(saved.map(m => [m[1], readFileSync(m[2]!, "utf8")])).toEqual([["a.txt", "a"], ["b.md", "b"]]);
  expect(text).toContain("(From the Hub: this Fleet's AgEnD needs an update to receive these files: all.zip, run.sh)"); expect(text).not.toContain("could not be fetched");
  expect(w.stored()).toMatchObject([{ text: "@Notes check these\n\n(From the Hub: this Fleet's AgEnD needs an update to receive these files: all.zip, run.sh)", attachments: [{ name: "a.txt" }, { name: "b.md" }] }]);
  // Only such files: the question goes without a list, and still names them.
  const zip = await w.upload(w.alex, "all.zip", Buffer.from("PK2")); await w.post(w.alex, "@Notes and this", { files: [zip], ask: true });
  await vi.waitFor(() => expect(w.stored()[1]).toBeDefined(), { timeout: 20_000 });
  await vi.waitFor(() => { expect(w.stored()[1]!.attachments).toBeUndefined(); expect(w.stored()[1]!.text).toContain("to receive this file: all.zip)"); }, { timeout: 20_000 });
  // The room itself still shows every file.
  expect((await w.messages()).find(m => m.text.includes("check these"))!.files!.map(f => f.name)).toEqual(["a.txt", "all.zip", "b.md", "run.sh"]);
}, 60_000);

it("a Fleet that takes any type gets the question unchanged", async () => {
  const w = await world(), zip = await w.upload(w.alex, "all.zip", Buffer.from("PK"));
  await w.post(w.alex, "@Notes check this", { files: [zip], ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 20_000 });
  expect(w.stored()).toMatchObject([{ text: "@Notes check this", attachments: [{ name: "all.zip" }] }]); expect(w.inputs[0]!.text).not.toContain("From the Hub");
}, 60_000);

describe("on the page", () => {
  let att: any, R: any;
  beforeAll(async () => { const pg = page({ url: "http://127.0.0.1:19281/ui" }); att = await import("/ui/js/hub-attachments.js"); R = (globalThis as any).AgendChatRender ?? (await import("../src/ui/shared/chat-render.js" as string)).default; pg.restore(); });
  const shown = (name: string, mime: string) => att.hubFileAttachment({ id: randomUUID(), name, size: 4, mime, url: "/hub/v1/rooms/r/files/f" });
  it("a download-only file gets no text card, player or preview, whatever its name; today's types keep theirs", () => {
    for (const name of [...Object.keys(FILES), "a.html", "a.md", "a.json"]) {
      const a = shown(name, "application/octet-stream");
      expect(a, name).toMatchObject({ downloadOnly: true }); expect(a).not.toHaveProperty("kind");
      expect(R.attachmentPreviewType(a), name).toBeNull(); expect(R.isHtmlAttachment(a), name).toBe(false);
    }
    expect(R.attachmentPreviewType(shown("a.md", "text/markdown"))).toBe("md"); expect(R.isHtmlAttachment(shown("a.html", "text/html"))).toBe(true);
    expect(R.attachmentPreviewType({ id: "a".repeat(32), name: "a.yaml" })).toBe("text");   // the Fleet's own chat is unchanged
  });
});
