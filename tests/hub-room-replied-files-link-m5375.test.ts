/** M-5375 (#5824) end to end over the real Hub link: the replied-to message's files land in the agent's inbox, byte for byte. */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { roomLinkWorld, sha256 } from "./helpers/hub-room-link-world.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });
async function world() {
  mkdirSync(".artifacts", { recursive: true });
  const root = mkdtempSync(join(process.cwd(), ".artifacts/hub-replied-")); cleanup.push(() => rmSync(root, { recursive: true, force: true }));
  const stateDir = join(root, "state"), inboxDir = join(stateDir, "inbox"), inputs: HubRepresentativeDelivery[] = [];
  const w = await roomLinkWorld({ ports: hubListenerPorts(), root, stateDir, inboxDir, agent: "notes", deliver: async input => { if (!input.stillCurrent() || !await input.beforeInput()) return false; inputs.push(input); return true; } });
  cleanup.push(w.close);
  const saved = () => readdirSync(inboxDir).sort().map(name => sha256(readFileSync(join(inboxDir, name))));
  return { ...w, inputs, saved };
}

it("a reply + @mention brings both files of the message, a 2.2 MB page among them, and the answer reaches the room", async () => {
  const w = await world(), page = Buffer.from(`<h1>Report</h1>\n${"<p>north 42</p>\n".repeat(150_000)}`.slice(0, 2_200_000)), notes = Buffer.from("the notes");
  expect(w.features().has("room-replied-files-v1")).toBe(true);
  const target = await w.post(w.bea, "the report", { files: [await w.upload(w.bea, "report.html", page), await w.upload(w.bea, "notes.txt", notes)] });
  await w.post(w.alex, "@Notes what does it say?", { replyTo: target, ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 15_000 });
  expect(w.inputs[0]!.text).toMatch(/Files on the message being replied to \(saved in your inbox\):\n\[📎 File: report\.html → .+-1\.html\]\n\[📎 File: notes\.txt → .+-2\.txt\]/);
  expect(w.saved()).toEqual([sha256(page), sha256(notes)]);
  expect(w.reads).toEqual([page, notes].map(b => expect.stringContaining(sha256(b))));
  await w.adapter.report({ caller: "notes", correlationId: w.inputs[0]!.correlationId, text: "North sold 42." });
  await vi.waitFor(async () => expect((await w.messages()).some(m => m.author.kind === "agent" && m.text === "North sold 42.")).toBe(true), { timeout: 10_000 });
}, 40_000);

it("nine files on the question leave room for one of the message's two: the other is named, and never sent", async () => {
  const w = await world(), own: string[] = [];
  for (let i = 0; i < 9; i++) own.push(await w.upload(w.alex, `own-${i}.txt`, Buffer.from(`own ${i}`)));
  const target = await w.post(w.bea, "two files", { files: [await w.upload(w.bea, "first.txt", Buffer.from("first")), await w.upload(w.bea, "second.txt", Buffer.from("second"))] });
  await w.post(w.alex, "@Notes compare these", { files: own, replyTo: target, ask: true });
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), { timeout: 15_000 });
  expect(w.inputs[0]!.text).toMatch(/being replied to \(saved in your inbox\):\n\[📎 File: first\.txt → .+-10\.txt\]/);
  expect(w.inputs[0]!.text).toContain("over the limit for one question, so not given to you:\nsecond.txt");
  expect(w.saved()).toHaveLength(10); expect(w.saved()).not.toContain(sha256("second"));
}, 40_000);
