/**
 * M-4300: the Hub's other browser addresses (hub.webAliases) — the list's rules, the same-origin check, the sealed writer's
 * own v5 op (an empty list removes the key and leaves the old digest byte-identical; same session and authority at
 * commit; recovery after a crash at any step), and sessions that remember the alias they signed in at (removing it ends
 * them). Design: docs/design/hub-web-aliases.md.
 */
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { provisionHubIdentity } from "../src/hub/tls.js";
import { sealHubInitialization, verifyHubInitialization } from "../src/hub/initialization.js";
import { hubPlanDigest } from "../src/hub/init/plan-digest.js";
import { createHubSettingsWriter, HubSettingsError, SETTINGS_JOURNAL, type HubSettingsWriterDeps } from "../src/hub/settings-commit.js";
import { hubAcceptsOrigin, HubWebAliasError, HUB_WEB_ALIASES_MAX, hubPreviewOriginOf, parseHubWebAliases } from "../src/hub/web-aliases.js";
import { parseHubMemberAddressCandidate } from "../src/hub/settings-member-address-policy.js";
import { handleHubWebAliasesHttp } from "../src/hub/settings-web-aliases-http.js";
import { EventEmitter } from "node:events";
import { parseHubWebAddressCandidate } from "../src/hub/settings-web-address-policy.js";
import { roleAuthorityWorld } from "./support/hub-role-authority-rig.js";

const WEB = "https://hub.example.test", MEMBER = "https://hub.example.test:8443", CF = "https://hub.example.org";

describe("the list's rules", () => {
  const parse = (v: unknown) => parseHubWebAliases(v, WEB, MEMBER);
  const problem = (v: unknown) => { try { parse(v); return null; } catch (e) { return e instanceof HubWebAliasError ? e.problem : "other"; } };
  it("absent is none; addresses come back as bare origins in their order", () => {
    expect(parse(undefined)).toEqual([]);
    expect(parse([])).toEqual([]);
    expect(parse([CF, "https://b.example.org:9000"])).toEqual([CF, "https://b.example.org:9000"]);
  });
  it("refuses everything but a short list of distinct https origins other than the Hub and Fleet addresses", () => {
    expect(problem("https://hub.example.org")).toBe("not-a-list");
    expect(problem(Array.from({ length: HUB_WEB_ALIASES_MAX + 1 }, (_, i) => `https://h${i}.example.org`))).toBe("too-many");
    expect(problem(Array.from({ length: HUB_WEB_ALIASES_MAX }, (_, i) => `https://h${i}.example.org`))).toBeNull();
    for (const bad of ["http://hub.example.org", "https://hub.example.org/x", "https://u@hub.example.org", "https://hub.example.org/?q", "hub.example.org", 7]) {
      expect(problem([bad]), String(bad)).toBe("invalid");
    }
    expect(problem(["https://hub.example.org."])).toBe("trailing-dot");
    expect(problem([CF, CF])).toBe("duplicate");
    expect(problem([WEB])).toBe("hub-address");
    expect(problem([MEMBER])).toBe("member-address");
  });
  it("the Hub's preview origin can't be an alias (Fable #5024)", () => {
    const preview = hubPreviewOriginOf(WEB, { preview_port: 8445 });
    expect(preview).toBe("https://hub.example.test:8445");
    expect(hubPreviewOriginOf(WEB, {})).toBeNull();
    expect(() => parseHubWebAliases([preview], WEB, MEMBER, preview)).toThrow(/preview-address/);
    expect(parseHubWebAliases([preview], WEB, MEMBER, null)).toEqual([preview]);   // previews off: the port is free
  });
  it("the same-origin check accepts the Hub address and the listed ones only", () => {
    const config = { webOrigin: WEB, webAliases: [CF] };
    expect(hubAcceptsOrigin(WEB, config)).toBe(true);
    expect(hubAcceptsOrigin(CF, config)).toBe(true);
    expect(hubAcceptsOrigin("https://evil.example.org", config)).toBe(false);
    expect(hubAcceptsOrigin(undefined, config)).toBe(false);
    expect(hubAcceptsOrigin(CF, { webOrigin: WEB })).toBe(false);
    expect(hubAcceptsOrigin(`${CF}/`, config)).toBe(false);
  });
  it("a new Hub address that is already one of the other addresses is refused (take it off the list first)", () => {
    const alias = "https://new.example.test:19444";
    const hub = { webOrigin: "https://hub.example.test:18444", memberOrigin: "https://members.example.test:18443",
      webListen: { host: "127.0.0.1", port: 18444 }, memberListen: { host: "127.0.0.1", port: 18443 }, web: { preview_port: 18445 }, webAliases: [alias] };
    const candidate = () => ({ origin: alias, listen: { host: "127.0.0.1", port: 19444 }, certificate: { mode: "generate" } });
    expect(parseHubWebAddressCandidate(candidate(), { ...hub, webAliases: [] }).origin).toBe(alias);   // the same candidate passes otherwise
    expect(() => parseHubWebAddressCandidate(candidate(), hub)).toThrow("invalid");
    // nor one whose preview origin (its host on the preview port) is listed
    const previewOfNew = "https://new.example.test:18445";
    expect(() => parseHubWebAddressCandidate(candidate(), { ...hub, webAliases: [previewOfNew] })).toThrow("invalid");
  });
  it("the member address can't be moved onto one of the other addresses (Fable #5024: the next mount would refuse the list)", () => {
    const alias = "https://new.example.test:19444";
    const hub = { webOrigin: "https://hub.example.test:18444", memberOrigin: "https://members.example.test:18443",
      webListen: { host: "127.0.0.1", port: 18444 }, memberListen: { host: "127.0.0.1", port: 18443 }, web: { preview_port: 18445 } };
    const input = { origin: alias, listen: { host: "127.0.0.1", port: 19444 } };
    expect(parseHubMemberAddressCandidate(input, hub).origin).toBe(alias);                 // passes when it isn't listed
    expect(() => parseHubMemberAddressCandidate(input, { ...hub, webAliases: [alias] })).toThrow("invalid");
  });
});

describe("the sealed writer's web-aliases op (v6)", () => {
  let home: string, hub: Record<string, unknown>, initialManifest: string, initialDigest: string;
  const manifestPath = () => join(home, "hub/init-manifest.json");
  const verifies = (h = hub) => { try { verifyHubInitialization({ home, hubId: h.hubId as string, memberOrigin: MEMBER, planDigest: hubPlanDigest(h) }); return true; } catch { return false; } };
  const leftovers = () => [existsSync(join(home, SETTINGS_JOURNAL)), existsSync(join(home, "hub/settings-staged")) ? readdirSync(join(home, "hub/settings-staged")).length : 0];
  const owner = (sessionId = "s1") => ({ kind: "host-owner" as const, sessionId, requestId: "r1" });
  const yes = () => true;
  const ext = (...origins: string[]) => ({ external: origins.map(origin => ({ origin, verify: "on" as const })), internal: [] as string[] });
  beforeEach(async () => {
    home = mkdtempSync(join(tmpdir(), "hub-aliases-")); chmodSync(home, 0o700);
    const identity = await provisionHubIdentity({ home, memberOrigin: MEMBER });
    hub = { enabled: true, name: "Pilot", hubId: identity.hubId, webOrigin: WEB, memberOrigin: MEMBER,
      webListen: { host: "127.0.0.1", port: 8444 }, memberListen: { host: "127.0.0.1", port: 8443 },
      webTls: { certificateFile: "hub/web-tls/cert.pem", keyFile: "hub/web-tls/key.pem" },
      directory: { realm: "corp", url: "ldaps://dc.example.test", baseDn: "DC=example,DC=test", bindDn: "CN=svc", profile: "ad", bindPasswordRef: "agend-hub-secret:bind" },
      administrator: { realm: "corp", objectId: "0f1e2d3c-4b5a-4968-8776-655443322110" }, retention: { contentDays: 30, eventDays: 90 }, coexistence: "dedicated", web: { preview_port: 8445 } };
    const committedAt = "2026-11-08T00:00:00.000Z", confirmationId = "c".repeat(32);
    initialDigest = hubPlanDigest(hub);
    const signature = sealHubInitialization({ home, planDigest: initialDigest, confirmationId, committedAt });
    initialManifest = `${JSON.stringify({ v: 1, hubId: identity.hubId, planDigest: initialDigest, committedAt, confirmationId, signature }, null, 2)}\n`;
    writeFileSync(manifestPath(), initialManifest, { mode: 0o600 });
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));
  function writer(over: Partial<HubSettingsWriterDeps> = {}) {
    const w = createHubSettingsWriter({ home, now: () => 1_000_000, hubEmail: () => "ready", readHub: () => structuredClone(hub),
      saveHub: (patches) => { for (const p of patches) { if (p.remove) delete hub[p.path[1]!]; else hub[p.path[1]!] = p.value; } }, ...over });
    return Object.assign(w, { webAliases: w.webAliases! });
  }
  const code = (f: () => unknown) => { try { f(); return null; } catch (e) { return e instanceof HubSettingsError ? [e.code, e.message] : ["other", String(e)]; } };

  it("adding seals the list; removing the last one removes the key and the digest is byte-identical to before", () => {
    const w = writer();
    const p = w.webAliases.prepare(ext(CF), owner(), yes);
    expect(p.summary).toEqual({ field: "web-addresses", from: ext(), to: ext(CF) });
    expect(hub.webAliases).toBeUndefined();                   // prepare writes nothing
    const done = w.webAliases.commit(p.ref, owner(), yes);
    expect(hub.webAliases).toEqual([CF]);
    expect(verifies()).toBe(true);
    expect(hubPlanDigest(hub)).not.toBe(initialDigest);
    const receipt = JSON.parse(readFileSync(join(home, "hub/settings-receipts", `${done.receiptId}.json`), "utf8"));
    expect(receipt).toMatchObject({ op: "web-addresses", actor: { kind: "host-owner", sessionId: "s1" }, requestId: "r1" });
    expect(leftovers()).toEqual([false, 0]);

    w.webAliases.commit(w.webAliases.prepare(ext(), owner(), yes).ref, owner(), yes);
    expect(Object.hasOwn(hub, "webAliases")).toBe(false);
    expect(hubPlanDigest(hub)).toBe(initialDigest);
    expect(verifies()).toBe(true);
  });
  it("refuses an invalid list (naming its problem) and an unchanged one", () => {
    const w = writer();
    expect(code(() => w.webAliases.prepare(ext(WEB), owner(), yes))).toEqual(["invalid", "hub-address"]);
    expect(code(() => w.webAliases.prepare(ext("http://x.example.org"), owner(), yes))).toEqual(["invalid", "invalid"]);
    expect(code(() => w.webAliases.prepare(ext(), owner(), yes))?.[0]).toBe("unchanged");
    expect(code(() => w.webAliases.prepare(ext("https://hub.example.test:8445"), owner(), yes))).toEqual(["invalid", "preview-address"]);
  });
  it("commit needs the session that prepared it, still holding its authority, and the settings it was prepared against", () => {
    const w = writer();
    expect(code(() => w.webAliases.prepare(ext(CF), owner(), () => false))?.[0]).toBe("denied");
    expect(code(() => w.webAliases.commit(w.webAliases.prepare(ext(CF), owner(), yes).ref, owner("s2"), yes))?.[0]).toBe("denied");
    let preparedLive = true;
    const lapsed = w.webAliases.prepare(ext(CF), owner(), () => preparedLive).ref;
    preparedLive = false;                                        // the authority it was prepared under has ended
    expect(code(() => w.webAliases.commit(lapsed, owner(), yes))?.[0]).toBe("denied");
    expect(code(() => w.webAliases.commit(w.webAliases.prepare(ext(CF), owner(), yes).ref, owner(), () => false))?.[0]).toBe("denied");
    const ref = w.webAliases.prepare(ext(CF), owner(), yes).ref;
    writeFileSync(manifestPath(), initialManifest + " ", { mode: 0o600 });   // the sealed pair changed after prepare
    expect(code(() => w.webAliases.commit(ref, owner(), yes))?.[0]).toBe("stale");
    writeFileSync(manifestPath(), initialManifest, { mode: 0o600 });
    expect(code(() => w.webAliases.commit(ref, owner(), yes))?.[0]).toBe("expired");   // one use
    expect(hub.webAliases).toBeUndefined();
    expect(code(() => w.webAliases.prepare(ext(CF), { ...owner(), kind: "hub-administrator" } as never, yes))?.[0]).toBe("denied");
  });
  for (const at of ["staged", "committed", "manifest", "config", "done"] as const) {
    it(`a crash after "${at}" is finished or rolled back by recover()`, () => {
      const crash = writer({ step: (s) => { if (s === at) throw new Error(`crash at ${s}`); } });
      expect(() => crash.webAliases.commit(crash.webAliases.prepare(ext(CF), owner(), yes).ref, owner(), yes)).toThrow(`crash at ${at}`);
      expect(crash.pending()).toBe(true);
      const journal = JSON.parse(readFileSync(join(home, SETTINGS_JOURNAL), "utf8"));
      expect(journal).toMatchObject({ v: 7, op: "web-addresses" });
      writer().recover();
      if (at === "staged") { expect(hub.webAliases).toBeUndefined(); expect(readFileSync(manifestPath(), "utf8")).toBe(initialManifest); }
      else expect(hub.webAliases).toEqual([CF]);
      expect(verifies()).toBe(true);
      expect(leftovers()).toEqual([false, 0]);
    });
  }
  it.each([6, 7])("recovers a committed v%i address journal with its complete row", v => {
    const crash = writer({ step: s => { if (s === "committed") throw new Error("crash"); } });
    const preview = v === 7 ? "https://preview.example.org" : undefined;
    const input = ext(CF);
    if (preview) Object.assign(input.external[0]!, { preview });
    expect(() => crash.webAliases.commit(crash.webAliases.prepare(input, owner(), yes).ref, owner(), yes)).toThrow("crash");
    const file = join(home, SETTINGS_JOURNAL);
    const journal = JSON.parse(readFileSync(file, "utf8"));
    expect(journal.v).toBe(7);
    if (v === 6) writeFileSync(file, JSON.stringify({ ...journal, v }), { mode: 0o600 });
    writer().recover();
    expect(hub.webAliases).toEqual([CF]);
    expect(hub.webAliasPreviews).toEqual(preview ? { [CF]: preview } : undefined);
    expect(verifies()).toBe(true);
  });
  it("a v7 journal with any other key is refused, not guessed at", () => {
    const crash = writer({ step: (s) => { if (s === "committed") throw new Error("crash"); } });
    expect(() => crash.webAliases.commit(crash.webAliases.prepare(ext(CF), owner(), yes).ref, owner(), yes)).toThrow("crash");
    const j = JSON.parse(readFileSync(join(home, SETTINGS_JOURNAL), "utf8"));
    writeFileSync(join(home, SETTINGS_JOURNAL), JSON.stringify({ ...j, extra: 1 }), { mode: 0o600 });
    expect(code(() => writer().recover())?.[0]).toBe("recovery");
    expect(hub.webAliases).toBeUndefined();
  });
  it("recovery refuses an outside change to hub.* and leaves it as is", () => {
    const crash = writer({ step: (s) => { if (s === "committed") throw new Error("crash"); } });
    expect(() => crash.webAliases.commit(crash.webAliases.prepare(ext(CF), owner(), yes).ref, owner(), yes)).toThrow("crash");
    hub.retention = { contentDays: 7, eventDays: 90 };
    expect(() => writer().recover()).toThrow(/hub\.\* changed outside/);
    expect(hub.webAliases).toBeUndefined();
    expect(readFileSync(manifestPath(), "utf8")).toBe(initialManifest);
  });
});

describe("sessions remember the alias they signed in at", () => {
  it("removing the alias ends its sessions; Hub-address sessions and other aliases' sessions stay", async () => {
    const w = await roleAuthorityWorld();
    const config = w.core.deps.config as { webOrigin: string; webAliases?: readonly string[] };
    config.webAliases = [CF, "https://other.example.org"];
    const atAlias = await w.sessions.signIn(w.admin.objectId, "synthetic", CF);
    const atOther = await w.sessions.signIn(w.admin.objectId, "synthetic", "https://other.example.org");
    const atHub = await w.sessions.signIn(w.admin.objectId, "synthetic", "https://hub.example.test");
    const unlisted = await w.sessions.signIn(w.admin.objectId, "synthetic", "https://evil.example.org");
    const rows = w.db.prepare("SELECT origin FROM hub_session_origins ORDER BY origin").all();
    expect(rows).toEqual([{ origin: CF }, { origin: "https://other.example.org" }]);
    for (const s of [atAlias, atOther, atHub, unlisted]) expect(w.sessions.session(s.token)).not.toBeNull();

    config.webAliases = ["https://other.example.org"];
    expect(w.sessions.session(atAlias.token)).toBeNull();
    config.webAliases = [CF, "https://other.example.org"];   // adding it back doesn't revive the ended session
    expect(w.sessions.session(atAlias.token)).toBeNull();
    expect(w.sessions.session(atOther.token)).not.toBeNull();
    expect(w.sessions.session(atHub.token)).not.toBeNull();
  });
});

describe("the route is the host owner's only", () => {
  const call = async (owner: () => unknown) => {
    let opened = 0;
    const req = Object.assign(new EventEmitter(), { method: "GET", headers: {} });
    const res = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false, status: 0, body: "",
      writeHead(status: number) { this.status = status; return this; }, end(body: string) { this.body = body; this.writableEnded = true; } });
    const handled = handleHubWebAliasesHttp(req as never, res as never, new URL("http://127.0.0.1/api/settings/hub/web-aliases"), {
      hubSetupSession: owner as never, hubWebAliases: async () => { opened++; throw Error("must not be reached"); } });
    await new Promise(r => setTimeout(r, 5));
    return { handled, status: res.status, body: JSON.parse(res.body || "{}"), opened };
  };
  it("no host session, or a check that throws, is refused 403 before the list is opened", async () => {
    for (const owner of [() => null, () => { throw Error("not this computer's owner"); }]) {
      expect(await call(owner)).toEqual({ handled: true, status: 403, body: { ok: false, code: "host_session_required" }, opened: 0 });
    }
  });
  it("an owner whose session is no longer current is refused before the list is opened", async () => {
    const owner = { sessionId: "s1", requestId: "r1", ownerKey: "k", authorityEpoch: 1, current: () => false };
    expect(await call(() => owner)).toMatchObject({ status: 403, body: { code: "denied" }, opened: 0 });
  });
});
