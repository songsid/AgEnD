/**
 * #5946 with both real halves: a real Hub and a real Fleet's Hub member over the private TLS link, and an agent stand-in
 * that takes the question as delivery hands it over and answers it as report_result does.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { createHubMemberFactory } from "../src/hub/compose/member.js";
import { MEMBER_COMPONENTS } from "../src/hub/runtime.js";
import { sha256 } from "../src/hub/identity.js";
import type { HubMemberExposureApi } from "../src/hub/member/exposure-api.js";
import type { HubMemberOwnerApi } from "../src/hub/member/owner-manage.js";
import type { OwnerQuestionInbox } from "../src/hub/member/owner-question-decision.js";
import type { HubRepresentativeDelivery } from "../src/hub/representative.js";
import { hubListenerPorts } from "./helpers/hub-listener-ports.js";
import { pairedHub } from "./helpers/hub-room-link-world.js";
import { randomUUID } from "node:crypto";

const cleanup: (() => Promise<void> | void)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0).reverse()) await dispose(); });

async function world(running = () => true) {
  const root = mkdtempSync(join(tmpdir(), "agend-hub-test-question-")); cleanup.push(() => rmSync(root, { recursive: true, force: true })); mkdirSync(join(root, "x"));
  const hub = await pairedHub({ ports: hubListenerPorts(), root, owner: true }); cleanup.push(() => hub.close());
  let api: HubMemberExposureApi | null = null, owner: HubMemberOwnerApi | null = null, inbox: OwnerQuestionInbox | null = null, attention: (() => unknown[]) | null = null, reports: any;
  const inputs: HubRepresentativeDelivery[] = [], links: string[] = [];
  const create = createHubMemberFactory({ home: hub.memberHome, components: MEMBER_COMPONENTS, boundHub: () => hub.identity.hubId, agents: () => [{ name: "notes", display: "Notes" }],
    representative: { agentToken: name => sha256(name), attachReports: fn => { reports = fn; },
      deliver: async input => { if (!running() || !await input.beforeInput()) return false; inputs.push(input); return true; } },
    attachExposures: value => { api = value; }, attachOwnerManage: value => { owner = value; }, attachOwnerQuestions: value => { inbox = value; }, attachAttention: read => { attention = read; },
    fleetInfo: { version: "2.5.0", runsAsService: true }, versionRegistry: async () => "found", updates: { idle: () => true, canInstall: async () => false, launch: async () => false, notify: () => true } as never, attachUpdates: () => {},
    pokeAttention: () => {}, linkState: state => { links.push(state); }, notice: () => {}, report: () => {}, log: () => {} });
  const service = await create({ enabled: true }, () => true); await service.start(); cleanup.push(() => service.close());
  await vi.waitFor(() => expect(links).toContain("online"), 10_000);
  const onHub = async () => (await hub.olivia("GET", "/hub/v1/exposures")).mine[0]?.test;
  const onFleet = async () => (await owner!.read("view", {})).exposures[0]?.test;
  const both = (view: unknown) => vi.waitFor(async () => { expect(await onHub()).toEqual(view); expect(await onFleet()).toEqual(view); }, 10_000);
  const share = () => api!.publish({ agent: "notes", dataViewId: "agent", tools: [], expectedRevision: 0 });
  const policy = (level: 1 | 3) => { const v = api!.sharingPolicy!("notes")!; api!.saveSharingPolicy!({ agent: "notes", exposureId: v.exposureId, consentId: v.consentId, expectedVersion: v.policy?.version ?? 0, level, text: "Answer questions about the project." }, { platform: "web", id: "owner" }, () => {}); };
  const answer = (text = "Yes.") => reports({ caller: "notes", correlationId: inputs.at(-1)!.correlationId, text });
  return { hub, inputs, links, share, policy, answer, both, onHub, get owner() { return owner!; }, get inbox() { return inbox!; }, attention: () => attention!() };
}

it("shared without a policy, then with one: ends with that reason, then runs by itself, and both pages say it was answered", async () => {
  const w = await world(); w.share();
  await w.both({ state: "failed", reason: "policy", at: expect.any(Number), runs: true });
  expect(w.inputs).toEqual([]); expect(w.attention()).toEqual([]);
  w.policy(1);
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), 10_000);
  expect(w.inputs[0]).toMatchObject({ agent: "notes", test: true });
  await w.both({ state: "testing" });
  expect(await w.answer()).toMatchObject({ ok: true });
  await w.both({ state: "answered", at: expect.any(Number) });
  expect(w.attention()).toEqual([]);
  // Nothing of it is a chat, for its owner or for anyone.
  expect((await w.hub.olivia("GET", "/hub/v1/rooms")).rooms).toEqual([]);
  expect(w.hub.db.prepare("SELECT COUNT(*) n FROM hub_messages").get()).toEqual({ n: 0 });
  // Its owner can't ask again within the minute, from the Fleet either.
  await expect(w.owner.write("test", { exposureId: w.hub.db.prepare("SELECT id FROM hub_exposures").pluck().get() }, randomUUID())).rejects.toMatchObject({ code: "limited" });
}, 30_000);

it("a policy saved while the Hub can't be reached: the test runs once when the link is back, and never for a link alone", async () => {
  const w = await world(), noPolicy = { state: "failed", reason: "policy", at: expect.any(Number), runs: true }; w.share(); await w.both(noPolicy);
  const again = async (meanwhile = () => {}) => { const n = w.links.length; await w.hub.down(); await vi.waitFor(() => expect(w.links.slice(n)).toContain("offline"), 10_000); meanwhile(); const m = w.links.length; await w.hub.up(); await vi.waitFor(() => expect(w.links.slice(m)).toContain("online"), 20_000); };
  await again(); await w.both(noPolicy); expect(w.inputs).toEqual([]);
  await again(() => w.policy(1));
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), 10_000);
  await w.answer(); await w.both({ state: "answered", at: expect.any(Number) });
  await again(); await new Promise(resolve => setTimeout(resolve, 200)); expect(w.inputs).toHaveLength(1);
}, 60_000);

it("the Hub can't be reached, the owner tests it there, then saves the policy: back on the link the first test runs once, theirs never", async () => {
  const w = await world(); w.share(); await w.both({ state: "failed", reason: "policy", at: expect.any(Number), runs: true });
  let n = w.links.length; await w.hub.down(); await vi.waitFor(() => expect(w.links.slice(n)).toContain("offline"), 10_000);
  w.hub.db.prepare("UPDATE hub_test_questions SET created_at=created_at-60000").run();      // a minute later
  const id = w.hub.db.prepare("SELECT id FROM hub_exposures").pluck().get();
  await vi.waitFor(async () => expect((await w.hub.olivia("POST", `/hub/v1/exposures/${id}/test`, {})).test).toMatchObject({ state: "failed", reason: "offline" }), 5_000);
  w.policy(1); n = w.links.length; await w.hub.up(); await vi.waitFor(() => expect(w.links.slice(n)).toContain("online"), 20_000);
  await vi.waitFor(() => expect(w.inputs).toHaveLength(1), 10_000);
  await w.answer(); await w.both({ state: "answered", at: expect.any(Number) });
  expect(w.inputs).toHaveLength(1);
  expect(w.hub.db.prepare("SELECT automatic, stage FROM hub_test_questions ORDER BY created_at, rowid").all()).toEqual([{ automatic: 1, stage: "failed" }, { automatic: 0, stage: "failed" }, { automatic: 1, stage: "answered" }]);
}, 60_000);

it("a policy that asks the owner about each question: waits for that approval, then goes on; declined is not an answer", async () => {
  const w = await world(); w.share(); await w.both({ state: "failed", reason: "policy", at: expect.any(Number), runs: true }); w.policy(3);
  await w.both({ state: "approval" });
  expect(w.inbox.list()).toMatchObject([{ agent: "notes", test: true }]);
  expect(w.inbox.decide(w.inbox.list()[0]!.id, "decline", () => {})).toBe(true);
  await w.both({ state: "failed", reason: "declined", at: expect.any(Number) });
  expect(w.inputs).toEqual([]);
}, 30_000);

it("an agent that isn't running says so", async () => {
  const w = await world(() => false); w.share(); await w.both({ state: "failed", reason: "policy", at: expect.any(Number), runs: true }); w.policy(1);
  await w.both({ state: "failed", reason: "stopped", at: expect.any(Number) });
  expect(w.attention()).toEqual([]);
}, 30_000);
