/**
 * M-5838 (#6110): the Hub's internal and external addresses and their switches. An update changes nothing, an address added
 * later is never open by omission, a switch needs Hub email, and whatever removes protection leaves a notice.
 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it } from "vitest";
import { provisionHubIdentity } from "../src/hub/tls.js";
import { sealHubInitialization, verifyHubInitialization } from "../src/hub/initialization.js";
import { hubPlanDigest } from "../src/hub/init/plan-digest.js";
import { createHubSettingsWriter, HubSettingsError, SETTINGS_JOURNAL, SETTINGS_STAGED } from "../src/hub/settings-commit.js";
import { hubWebAddressesOf, type HubEmailState } from "../src/hub/web-addresses.js";
import { hubAcceptsOrigin, HubWebAliasError } from "../src/hub/web-aliases.js";
import { handleHubWebAliasesHttp } from "../src/hub/settings-web-aliases-http.js";
import { parseHubMemberAddressCandidate } from "../src/hub/settings-member-address-policy.js";
import { hubServerDatabasePlan } from "../src/hub/compose/server.js";
import { HubLinkNoticeBook } from "../src/hub-link-notice.js";
import { t } from "../src/locale.js";

const WEB = "https://hub.example.test", MEMBER = "https://hub.example.test:8443", A = "https://hub.example.org", B = "https://b.example.org", OFFICE = "https://office.example.test";
let home: string, hub: Record<string, unknown>, email: HubEmailState;
const owner = { kind: "host-owner" as const, sessionId: "s1", requestId: "r1" }, yes = () => true;
const seal = (block: Record<string, unknown>) => {
  const committedAt = "2026-12-29T00:00:00.000Z", confirmationId = "c".repeat(32), planDigest = hubPlanDigest(block);
  writeFileSync(join(home, "hub/init-manifest.json"), JSON.stringify({ v: 1, hubId: block.hubId, planDigest, committedAt, confirmationId, signature: sealHubInitialization({ home, planDigest, confirmationId, committedAt }) }), { mode: 0o600 });
};
const verifies = (block = hub) => { try { verifyHubInitialization({ home, hubId: block.hubId as string, memberOrigin: MEMBER, planDigest: hubPlanDigest(block) }); return true; } catch { return false; } };
const writer = (step?: (s: string) => void) => createHubSettingsWriter({ home, readHub: () => structuredClone(hub), hubEmail: () => email, ...(step ? { step } : {}),
  saveHub: patches => { for (const p of patches) if (p.remove) delete hub[p.path[1]!]; else hub[p.path[1]!] = p.value; } }).webAliases!;
const rows = (external: Record<string, string>, internal: string[] = []) => ({ external: Object.entries(external).map(([origin, verify]) => ({ origin, verify })), internal });
const save = (next: unknown, w = writer()) => w.commit(w.prepare(next, owner, yes).ref, owner, yes);
const problem = (f: () => unknown) => { try { f(); return null; } catch (e) { return e instanceof HubSettingsError ? e.message : e instanceof HubWebAliasError ? e.problem : String(e); } };

beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), "hub-addresses-")); chmodSync(home, 0o700); email = "ready";
  const identity = await provisionHubIdentity({ home, memberOrigin: MEMBER });
  hub = { enabled: true, name: "Pilot", hubId: identity.hubId, webOrigin: WEB, memberOrigin: MEMBER, webListen: { host: "127.0.0.1", port: 8444 }, memberListen: { host: "127.0.0.1", port: 8443 },
    webTls: { certificateFile: "c.pem", keyFile: "k.pem" }, directory: { realm: "corp", url: "ldaps://dc.example.test", baseDn: "DC=example,DC=test", bindDn: "CN=svc", profile: "ad", bindPasswordRef: "agend-hub-secret:bind" },
    administrator: { realm: "corp", objectId: "0f1e2d3c-4b5a-4968-8776-655443322110" }, retention: { contentDays: 30, eventDays: 90 }, coexistence: "dedicated" };
  seal(hub);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

it("leaves an updated Hub as it was: its addresses are external, never chosen, and its seal still holds", () => {
  hub.webAliases = [A, B]; seal(hub);
  expect(hubWebAddressesOf(hub)).toEqual(rows({ [A]: "unset", [B]: "unset" })); expect(verifies()).toBe(true);
  expect(hubServerDatabasePlan(hub, []).settings.webAddresses).toEqual(rows({ [A]: "unset", [B]: "unset" }));
  save(rows({ [A]: "unset", [B]: "unset" }, [OFFICE]));
  expect(hub).toMatchObject({ webAliases: [A, B], webAliasGates: { [A]: "unset", [B]: "unset" }, webInternal: [OFFICE] }); expect(verifies()).toBe(true);
});
it("treats an address without a value as on once the switches exist, and such an edit breaks the seal anyway", () => {
  save(rows({ [A]: "on" })); hub.webAliases = [A, B];
  expect(hubWebAddressesOf(hub)).toEqual(rows({ [A]: "on", [B]: "on" })); expect(verifies()).toBe(false);
  for (const gates of [undefined, { [A]: "off" }, {}]) expect(verifies({ ...hub, webAliases: [A], webAliasGates: gates }), JSON.stringify(gates)).toBe(false);
  for (const gates of [null, [], "on", { [A]: true }, { [A]: "on", "https://other.example": "off" }]) expect(problem(() => hubWebAddressesOf({ ...hub, webAliases: [A], webAliasGates: gates })), JSON.stringify(gates)).toBe("invalid");
  expect(() => hubServerDatabasePlan({ ...hub, webAliasGates: { [A]: "maybe" } }, [])).toThrow();
});
it("starts a new external address on, or undecided without Hub email, and never open unasked", () => {
  for (const verify of ["off", "unset"]) expect(problem(() => save(rows({ [A]: verify })))).toBe("choice");
  save(rows({ [A]: "on" })); save(rows({ [A]: "off" })); expect(hub.webAliasGates).toEqual({ [A]: "off" });
  expect(problem(() => save(rows({ [A]: "unset" })))).toBe("invalid");
  for (const state of ["no-email", "stopped"] as const) {
    email = state;
    expect(problem(() => save(rows({ [A]: "on" })))).toBe(state); expect(problem(() => save(rows({ [A]: "off", [B]: "on" })))).toBe(state); expect(problem(() => save(rows({ [A]: "off", [B]: "off" })))).toBe("choice");
  }
  save(rows({ [A]: "off", [B]: "unset" })); save(rows({ [A]: "off", [B]: "off" })); expect(hub.webAliasGates).toEqual({ [A]: "off", [B]: "off" });
});
it("checks Hub email again when saving, and keeps a switch that is already on when email goes away", () => {
  const w = writer(), { ref } = w.prepare(rows({ [A]: "on" }), owner, yes); email = "no-email";
  expect(problem(() => w.commit(ref, owner, yes))).toBe("no-email"); expect(hub.webAliases).toBeUndefined();
  email = "ready"; save(rows({ [A]: "on" })); email = "stopped"; save(rows({ [A]: "on" }, [OFFICE])); expect(hub.webAliasGates).toEqual({ [A]: "on" });
});
it("keeps one address in one list, at most four in each, and never moves one across in a single save", () => {
  save(rows({ [A]: "on" }, [OFFICE]));
  expect(problem(() => save(rows({ [A]: "on" }, [A])))).toBe("other-list"); expect(problem(() => save(rows({}, [A])))).toBe("other-list"); expect(problem(() => save(rows({ [OFFICE]: "on" })))).toBe("other-list");
  const five = Array.from({ length: 5 }, (_, i) => `https://h${i}.example.test`);
  expect(problem(() => save(rows({ [A]: "on" }, five)))).toBe("too-many"); expect(problem(() => save(rows(Object.fromEntries(five.map(x => [x, "on"])))))).toBe("too-many");
  for (const bad of [[A], { aliases: [A] }, { external: [A], internal: [] }, { external: [{ origin: A }], internal: [] }, null]) expect(problem(() => save(bad)), JSON.stringify(bad)).toMatch(/not-a-list|invalid/);
  save(rows({}, [])); expect(["webAliases", "webAliasGates", "webInternal"].filter(k => k in hub)).toEqual([]); expect(verifies()).toBe(true);
});
it("accepts sign-in from an internal address, and keeps the Fleet address off both lists", () => {
  expect(hubAcceptsOrigin(OFFICE, { webOrigin: WEB, webInternal: [OFFICE] })).toBe(true); expect(hubAcceptsOrigin(OFFICE, { webOrigin: WEB })).toBe(false);
  expect(() => parseHubMemberAddressCandidate({ origin: "https://office.example.test:9443", listen: { host: "127.0.0.1", port: 9443 } }, { ...hub, webInternal: ["https://office.example.test:9443"] })).toThrow();
});
it("finishes a save an older AgEnD left half done, and refuses one that was tampered with", () => {
  const before = structuredClone(hub);
  expect(() => save(rows({ [A]: "on" }), writer(s => { if (s === "committed") throw Error("crash"); }))).toThrow("crash");
  const journal = JSON.parse(readFileSync(join(home, SETTINGS_JOURNAL), "utf8")), staged = join(home, SETTINGS_STAGED, `${journal.id}.web-aliases.json`), stage = JSON.parse(readFileSync(staged, "utf8"));
  // What the version before the switches would have written for the same moment.
  const old = { ...before, webAliases: [A] }, digest = hubPlanDigest(old), manifestPath = join(home, SETTINGS_STAGED, `${journal.id}.manifest.json`), manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const sealed = { ...manifest, planDigest: digest, signature: sealHubInitialization({ home, planDigest: digest, confirmationId: manifest.confirmationId, committedAt: manifest.committedAt }) }, text = JSON.stringify(sealed);
  writeFileSync(manifestPath, text, { mode: 0o600 });
  const sha = (x: string) => import("node:crypto").then(c => c.createHash("sha256").update(x).digest("hex"));
  return sha(text).then(manifestSha => {
    writeFileSync(join(home, SETTINGS_JOURNAL), JSON.stringify({ v: 5, id: journal.id, op: "web-aliases", phase: "committed" }), { mode: 0o600 });
    writeFileSync(staged, JSON.stringify({ old: stage.old, new: { digest, manifestSha, addresses: stage.new.addresses } }), { mode: 0o600 });
    const all = () => createHubSettingsWriter({ home, readHub: () => structuredClone(hub), saveHub: patches => { for (const p of patches) if (p.remove) delete hub[p.path[1]!]; else hub[p.path[1]!] = p.value; } });
    expect(() => all().recover()).toThrow(/unreadable/); expect(hub).toEqual(before);
    writeFileSync(staged, JSON.stringify({ old: stage.old, new: { digest, manifestSha, aliases: [A] } }), { mode: 0o600 });
    all().recover(); expect(hubWebAddressesOf(hub)).toEqual(rows({ [A]: "unset" })); expect(verifies()).toBe(true); expect(existsSync(join(home, SETTINGS_JOURNAL))).toBe(false);
  });
});

/** The Settings routes over the real writer. */
function settings(overLink?: { who: string }) {
  const local: string[] = [], link: string[] = [], w = writer(); let settled = 0;
  const say = (lines: readonly { key: string; args?: string[] }[]) => lines.map(l => t(l.key, ...(l.args ?? [])));
  const book = new HubLinkNoticeBook((entry, who) => { link.push(...say(entry.lines).map(x => `${who}: ${x}`)); });
  const call = (action: string, body?: unknown) => new Promise<{ status: number; body: any }>(done => {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method: body === undefined ? "GET" : "POST", headers: { "content-type": "application/json" }, url: "" });
    let status = 0; const res = { once() { return res; }, writeHead(s: number) { status = s; return res; }, end(text: string) { done({ status, body: JSON.parse(text) }); } };
    handleHubWebAliasesHttp(req as never, res as never, new URL(`http://127.0.0.1/api/settings/hub/web-aliases${action}`), { hubLinkNotices: book, hubLocalNotice: lines => { local.push(...say(lines)); },
      hubSetupSession: () => ({ sessionId: "s1", requestId: "r1", ownerKey: "k", authorityEpoch: 1, current: yes, ...(overLink ? { overLink } : {}) }) as never,
      hubWebAliases: async () => ({ readHub: () => hub, writer: w, email: () => email, settle: () => { settled++; } }) });
  });
  const change = async (addresses: unknown) => { const p = await call("/prepare", { addresses }); return p.status === 200 ? call("/commit", { ref: p.body.ref }) : p; };
  return { call, change, local, link, settled: () => settled };
}
it("shows Settings both lists and whether email is ready, and refuses a save from a page older than the switches", async () => {
  hub.webAliases = [A]; seal(hub); email = "no-email"; const s = settings();
  expect((await s.call("")).body).toEqual({ ok: true, webOrigin: WEB, ...rows({ [A]: "unset" }), email: "no-email", max: 4, aliases: [A] });
  expect(await s.call("/prepare", { aliases: [A, B] })).toEqual({ status: 409, body: { ok: false, code: "stale" } });
  expect(await s.change(rows({ [A]: "on" }))).toEqual({ status: 400, body: { ok: false, code: "invalid", problem: "no-email" } }); expect(s.settled()).toBe(0);
});
it("leaves one notice for a switch turned off and for an internal address, here and over the public link", async () => {
  for (const over of [undefined, { who: "Han" }]) {
    if (hub.webAliases || hub.webInternal) save(rows({})); const s = settings(over);
    expect((await s.change(rows({ [A]: "on" }))).status).toBe(200); expect(s.local).toEqual([]);
    await s.change(rows({ [A]: "off" })); await s.change(rows({ [A]: "off" }, [OFFICE])); await s.change(rows({ [A]: "on" }, [OFFICE])); await s.change(rows({}, []));
    const removed = [`Hub address: email verification turned off for ${A}.`, `Hub address: ${OFFICE} added as an internal address, without email verification.`];
    if (over) { expect(s.local).toEqual([]); expect(s.link).toEqual([`Hub address: now also accepts ${A}.`, ...removed].map(x => `Han: ${x}`)); }
    else { expect(s.local).toEqual(removed); expect(s.link).toEqual([]); }
  }
});

it("reports a new or changed preview destination locally and over the link, once per change", async () => {
  for (const over of [undefined, { who: "Han" }]) {
    if (!hub.webAliases) save(rows({ [A]: "on" }));
    const s = settings(over);
    const set = (preview: string) => s.change({ external: [{ origin: A, verify: "on", preview }], internal: [] });
    const hosts = ["https://one.example.org", "https://two.example.org"];
    for (const host of hosts) expect((await set(host)).status).toBe(200);
    await s.change(rows({ [A]: "on" }));
    await set("");
    const lines = hosts.map(host => `Hub address: HTML previews for ${A} now load from ${host}.`);
    lines.push(`Hub address: HTML previews are now off at ${A}.`);
    expect(s.local).toEqual(over ? [] : lines);
    expect(s.link).toEqual(over ? lines.map(x => "Han: " + x) : []);
  }
});

it("seals a preview per external address, preserves it for older tabs and removes it on explicit clear or removal", () => {
  const preview = "https://preview.example.org";
  const pair = { external: [{ origin: A, verify: "on", preview }], internal: [] };
  save(pair);
  expect(hubWebAddressesOf(hub)).toEqual(pair);
  expect(verifies()).toBe(true);
  expect(verifies({ ...hub, webAliasPreviews: undefined })).toBe(false);
  save(rows({ [A]: "off" }));
  expect(hub.webAliasPreviews).toEqual({ [A]: preview });
  save({ external: [{ origin: A, verify: "off", preview: "" }], internal: [] });
  expect(hub).not.toHaveProperty("webAliasPreviews");
  save(pair);
  save(rows({}));
  expect(hub).not.toHaveProperty("webAliasPreviews");
  expect(verifies()).toBe(true);
});

it("reserves distinct HTTPS hostnames across both lists, the Hub, Fleet and other preview pairs", () => {
  const good = "https://view.example.org";
  const candidate = (preview: unknown) => ({ external: [{ origin: A, verify: "on", preview },
    { origin: B, verify: "on", preview: good }], internal: [OFFICE] });
  for (const bad of [null, false, "http://view.test", "https://view.test/path", "https://user@view.test",
    "https://view.test.", WEB, MEMBER, A, B, OFFICE, good, ...[WEB, A, OFFICE, good].map(x => x + ":9999")]) {
    expect(() => save(candidate(bad)), String(bad)).toThrow();
  }
  save(candidate("https://other.example.org:8443"));
  expect(() => hubWebAddressesOf({ ...hub, webAliasPreviews: { [OFFICE]: good } })).toThrow();
  expect(() => save(rows({ [A]: "on", [B]: "on" }, [good + ":9443"]))).toThrow();
});
