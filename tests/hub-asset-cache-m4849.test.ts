/**
 * M-4849 W1-4 (P2a) + W2-9 (P7d): Hub immutable asset versioning (M-3314), importmap, modulepreload
 * (11 waves -> 1 wave), in-memory /assets/* cache (0 warm readFileSync), agent picture 304,
 * and Hub-only entry (/assets/hub-app.js) with lazy-split admin/notifications/owner/office modules.
 */
import { createHash, randomUUID } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as fs from "node:fs";
import vm from "node:vm";
import {
  assetSnapshotForTests,
  assetVersion,
  IMMUTABLE_PRIVATE,
  IMMUTABLE_PUBLIC,
  loadWaves,
  resetAssetVersion,
  STALE_MODULE_BODY,
} from "../src/web-asset-version.js";
import { appModuleGraph } from "../src/web-api.js";
import { page, settle } from "./helpers/app-harness.js";
import { s3bRig } from "./helpers/hub-s3b-rig.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, readFileSync: vi.fn(actual.readFileSync) };
});

type Rig = Awaited<ReturnType<typeof s3bRig>>;
const rigs: Rig[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  resetAssetVersion();
  for (const r of rigs.splice(0)) await r.close();
});

const OLD = "0123456789ab";

describe("M-4849 W1-4: Hub asset versioning, modulepreload, RAM cache & 304", () => {
  it("Hub shell is no-store, carries importmap + nonced CSP, and preloads hub-app.js + panel-hub.js in 1 wave without Fleet or lazy modules", async () => {
    const r = await s3bRig();
    rigs.push(r);
    const V = assetVersion();

    const res = await r.call(null, "GET", "/ui/hub");
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.text).not.toContain("agend-auth.js");
    expect(res.text).toContain(`"/assets/":"/assets/v-${V}/"`);
    expect(res.text).toContain(`"/ui/js/":"/ui/js/v-${V}/"`);
    expect(res.text).toContain(`<script type="application/json" id="agend-modules">`);
    expect(res.text).not.toContain("/ui/js/settings-discord.js");
    expect(res.text).not.toContain("/ui/js/workspace-panel.js");
    expect(res.text).toContain(`src="/assets/v-${V}/hub-app.js"`);
    expect(res.text).not.toContain(`src="/assets/v-${V}/app.js"`);

    // Importmap inline script carries the CSP nonce and precedes modulepreloads.
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(res.text).toContain(`<script type="importmap" nonce="${nonce}">`);
    expect(res.text.indexOf('type="importmap"')).toBeLessThan(res.text.indexOf("modulepreload"));

    // Preload links cover the full static closure of hub-app.js + panel-hub.js -> 1 wave.
    const preloaded = new Set<string>();
    const prefix = new RegExp(`^/(assets|ui/js)/v-${V}/`);
    for (const m of res.text.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)) {
      preloaded.add(m[1]!.replace(prefix, "/$1/"));
    }
    const graph = appModuleGraph();
    expect(loadWaves(graph, ["/assets/hub-app.js", "/ui/js/panel-hub.js"], new Set())).toBeGreaterThanOrEqual(4);
    expect(loadWaves(graph, ["/assets/hub-app.js", "/ui/js/panel-hub.js"], preloaded)).toBe(1);

    // W2-9: Fleet-only modules and lazy Hub modules stay off the cold-boot preload closure.
    const forbidden = [
      "/assets/app.js", "/assets/app-shell.js", "/assets/instance-nav.js", "/assets/usage-dialog.js",
      "/assets/app-update.js", "/assets/update-card-ui.js", "/assets/app-stream.js", "/assets/app-prefs.js",
      "/assets/app-themes.js", "/assets/owner-css.js", "/assets/agent-widget.js", "/assets/web-authorize.js",
      "/ui/js/hub-admin-manage.js", "/ui/js/hub-notifications-section.js", "/ui/js/hub-owner-pages.js",
      "/ui/js/hub-fleet-versions.js", "/ui/js/hub-company-join.js", "/ui/js/hub-join-steps.js",
      "/ui/js/hub-quick-pairing.js", "/ui/js/hub-ai-apps.js", "/ui/js/hub-room-office.js",
      "/ui/js/hub-preview-sharing.js",
    ];
    for (const path of forbidden) expect(preloaded.has(path), `${path} must stay off Hub cold preload`).toBe(false);

    // W2-9: every new public Hub entry asset and lazy Hub UI module is served cleanly under v-<V> and returns stale stub on old <V>.
    for (const asset of ["hub-app.js", "hub-shell.js", "shell-core.js", "text-size.js", "grapheme.js"]) {
      const ok = await r.call(null, "GET", `/assets/v-${V}/${asset}`);
      expect([ok.status, ok.headers.get("cache-control")], asset).toEqual([200, IMMUTABLE_PUBLIC]);
      const stale = await r.call(null, "GET", `/assets/v-${OLD}/${asset}`);
      expect([stale.status, stale.text, stale.headers.get("cache-control")], asset).toEqual([200, STALE_MODULE_BODY, "no-store"]);
    }
    for (const mod of ["hub-admin-manage.js", "hub-notifications-section.js", "hub-owner-pages.js"]) {
      const ok = await r.call(null, "GET", `/ui/js/v-${V}/${mod}`);
      expect([ok.status, ok.headers.get("cache-control")], mod).toEqual([200, IMMUTABLE_PRIVATE]);
      const stale = await r.call(null, "GET", `/ui/js/v-${OLD}/${mod}`);
      expect([stale.status, stale.text, stale.headers.get("cache-control")], mod).toEqual([200, STALE_MODULE_BODY, "no-store"]);
    }
  });

  it("serves /assets/v-<V>/* as public immutable from RAM cache (0 warm readFileSync) and rewrites CSS urls", async () => {
    const r = await s3bRig();
    rigs.push(r);
    const V = assetVersion();
    const reads = vi.mocked(fs.readFileSync);

    // Prime the RAM cache once, then measure warm requests.
    const prime = await r.call(null, "GET", `/assets/v-${V}/app.js`);
    expect(prime.status).toBe(200);
    expect(prime.headers.get("cache-control")).toBe(IMMUTABLE_PUBLIC);
    expect(prime.headers.get("x-content-type-options")).toBe("nosniff");
    const etag = prime.headers.get("etag")!;
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}(?:-(?:br|gz))?"$/);

    reads.mockClear();
    for (let i = 0; i < 4; i++) {
      const hit = await r.call(null, "GET", `/assets/v-${V}/app.js`);
      expect(hit.status).toBe(200);
      expect(hit.text).toBe(prime.text);
      expect(hit.headers.get("cache-control")).toBe(IMMUTABLE_PUBLIC);
    }
    expect(reads.mock.calls.filter(([p]) => String(p).endsWith("/app.js"))).toHaveLength(0);

    // Plain /assets/ stays no-cache with ETag 304 revalidation and 0 warm disk reads.
    const plain = await r.call(null, "GET", "/assets/app.js");
    expect(plain.status).toBe(200);
    expect(plain.headers.get("cache-control")).toBe("no-cache");
    const reval = await r.call(null, "GET", "/assets/app.js", undefined, { "If-None-Match": plain.headers.get("etag")! });
    expect(reval.status).toBe(304);
    expect(reval.text).toBe("");
    expect(reads.mock.calls.filter(([p]) => String(p).endsWith("/app.js"))).toHaveLength(0);

    // Versioned stylesheet rewrites url("/assets/...") to url("/assets/v-<V>/...").
    const css = await r.call(null, "GET", `/assets/v-${V}/app.css`);
    expect(css.status).toBe(200);
    expect(css.headers.get("cache-control")).toBe(IMMUTABLE_PUBLIC);
    expect(css.text).not.toContain('url("/assets/inter');
  });

  it("serves /ui/js/v-<V>/* as private immutable and answers stale/mismatched versions safely", async () => {
    const r = await s3bRig();
    rigs.push(r);
    const V = assetVersion();

    const ver = await r.call(null, "GET", `/ui/js/v-${V}/panel-hub.js`);
    expect(ver.status).toBe(200);
    expect(ver.headers.get("cache-control")).toBe(IMMUTABLE_PRIVATE);

    const plain = await r.call(null, "GET", "/ui/js/panel-hub.js");
    expect(plain.status).toBe(200);
    expect(plain.headers.get("cache-control")).toBe("no-cache");
    expect(ver.text).toBe(plain.text);

    // Stale version gets SyntaxError stub for modules, 404 for stylesheets and unknown modules.
    const staleJs = await r.call(null, "GET", `/ui/js/v-${OLD}/panel-hub.js`);
    expect([staleJs.status, staleJs.text, staleJs.headers.get("cache-control")]).toEqual([200, STALE_MODULE_BODY, "no-store"]);
    const staleAssetJs = await r.call(null, "GET", `/assets/v-${OLD}/app.js`);
    expect([staleAssetJs.status, staleAssetJs.text, staleAssetJs.headers.get("cache-control")]).toEqual([200, STALE_MODULE_BODY, "no-store"]);
    expect((await r.call(null, "GET", `/assets/v-${OLD}/app.css`)).status).toBe(404);
    expect((await r.call(null, "GET", `/ui/js/v-${OLD}/not-a-module.js`)).status).toBe(404);

    // In-place file mismatch under running process refuses immutable caching under <V>.
    const snap = assetSnapshotForTests();
    snap.set("panel-hub.js", "0".repeat(64));
    snap.set("shared/app.js", "0".repeat(64));
    const mismatchUi = await r.call(null, "GET", `/ui/js/v-${V}/panel-hub.js`);
    expect([mismatchUi.status, mismatchUi.text, mismatchUi.headers.get("cache-control")]).toEqual([200, STALE_MODULE_BODY, "no-store"]);
    const mismatchAsset = await r.call(null, "GET", `/assets/v-${V}/app.js`);
    expect([mismatchAsset.status, mismatchAsset.text, mismatchAsset.headers.get("cache-control")]).toEqual([200, STALE_MODULE_BODY, "no-store"]);
  });

  it("upgrade flow: after Hub upgrades to a new asset version, an old cached tab gets stale SyntaxError and reload picks up the new version", async () => {
    const V1 = "111111111111";
    const V2 = "222222222222";
    resetAssetVersion(V1);
    const r = await s3bRig();
    rigs.push(r);

    // 1. Tab opens on V1 and caches V1 assets as immutable.
    const shellV1 = await r.call(null, "GET", "/ui/hub");
    expect(shellV1.status).toBe(200);
    expect(shellV1.headers.get("cache-control")).toBe("no-store");
    expect(shellV1.text).toContain(`/assets/v-${V1}/hub-app.js`);
    expect(shellV1.text).toContain(`/ui/js/v-${V1}/panel-hub.js`);
    const v1Asset = await r.call(null, "GET", `/assets/v-${V1}/hub-app.js`);
    expect(v1Asset.status).toBe(200);
    expect(v1Asset.headers.get("cache-control")).toBe(IMMUTABLE_PUBLIC);

    // 2. Hub upgrades and restarts serving V2.
    resetAssetVersion(V2);

    // 3. Old cached V1 tab dynamically imports a V1 module -> gets no-store SyntaxError stub (stale-tab reload prompt).
    const staleLazy = await r.call(null, "GET", `/ui/js/v-${V1}/hub-teams.js`);
    expect([staleLazy.status, staleLazy.headers.get("cache-control"), staleLazy.text]).toEqual([200, "no-store", STALE_MODULE_BODY]);
    let thrown: unknown;
    try { vm.runInNewContext(staleLazy.text); } catch (e) { thrown = e; }
    expect((thrown as Error)?.name).toBe("SyntaxError");
    const staleCss = await r.call(null, "GET", `/assets/v-${V1}/app.css`);
    expect(staleCss.status).toBe(404);

    // 4. Reloading /ui/hub (no-store) serves the new V2 shell and immutable V2 assets.
    const shellV2 = await r.call(null, "GET", "/ui/hub");
    expect(shellV2.status).toBe(200);
    expect(shellV2.headers.get("cache-control")).toBe("no-store");
    expect(shellV2.text).toContain(`/assets/v-${V2}/hub-app.js`);
    expect(shellV2.text).toContain(`/ui/js/v-${V2}/panel-hub.js`);
    expect(shellV2.text).not.toContain(`/assets/v-${V1}/`);

    const v2Asset = await r.call(null, "GET", `/assets/v-${V2}/hub-app.js`);
    const v2Mod = await r.call(null, "GET", `/ui/js/v-${V2}/panel-hub.js`);
    expect(v2Asset.status).toBe(200);
    expect(v2Asset.headers.get("cache-control")).toBe(IMMUTABLE_PUBLIC);
    expect(v2Mod.status).toBe(200);
    expect(v2Mod.headers.get("cache-control")).toBe(IMMUTABLE_PRIVATE);
  });

  it("agent picture endpoint honors If-None-Match -> 304 after auth/membership check", async () => {
    const r = await s3bRig({ roomOffice: true });
    rigs.push(r);
    const admin = await r.signIn("admin");
    const fleetId = randomUUID();
    r.store.mutate({ requestId: randomUUID(), at: Date.now(), actor: { kind: "local-host" }, action: "fixture.fleet", result: "completed" }, (state: any) => {
      state.fleets.push({ id: fleetId, owner: r.admin, generation: 1, credentialHash: null, status: "active", label: "Admin fleet" });
    });
    const link = r.link(fleetId, r.admin, 1, ["welcome-caps-v1", "room-ask-v1", "agent-catalog-v1", "agent-pictures-v1"]);
    const expId = randomUUID();
    await r.http.receive(r.frame("exposure.snapshot", {
      revision: 1,
      exposures: [{ id: expId, fleetId, owner: r.admin, displayName: "Notes", revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "a".repeat(64) }],
    }, link) as never, link);
    const created = await r.call(admin, "POST", "/hub/v1/rooms", { name: "Pictures", agents: [expId] });
    expect(created.status).toBe(200);
    const roomId = created.json.room.id as string;

    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
    const hash = createHash("sha256").update(png).digest("hex");
    await r.http.receive(r.frame("agent.pictures", {
      revision: "b".repeat(64),
      agents: [{ exposureId: expId, disc: { sha256: hash, mime: "image/png", size: png.length }, portrait: null }],
    }, link) as never, link);
    await r.http.receive(r.frame("agent.picture", {
      sha256: hash, mime: "image/png", size: png.length, index: 0, count: 1, data: png.toString("base64"),
    }, link) as never, link);

    const picPath = `/hub/v1/rooms/${roomId}/agents/${expId}/picture/disc?v=${hash}`;
    const first = await r.call(admin, "GET", picPath);
    expect(first.status).toBe(200);
    const etag = first.headers.get("etag");
    expect(etag).toBe(`"${hash}"`);

    const notModified = await r.call(admin, "GET", picPath, undefined, { "If-None-Match": etag! });
    expect(notModified.status).toBe(304);
    expect(notModified.text).toBe("");

    const differentEtag = await r.call(admin, "GET", picPath, undefined, { "If-None-Match": '"other"' });
    expect(differentEtag.status).toBe(200);

    // Auth gate still runs before 304.
    const unauth = await r.call(null, "GET", picPath, undefined, { "If-None-Match": etag! });
    expect(unauth.status).toBe(401);
  });

  it("client stale-tab handling: LazyRoomPart and RoomOffice render StaleTabPrompt on SyntaxError instead of blank/retry loop", async () => {
    const pg = page({ storage: { agend_tour_done: "1" } });
    try {
      const htm = await import("/assets/app-html.js");
      const panelHub = await import("/ui/js/panel-hub.js");
      const officeMod = await import("/ui/js/hub-room-office.js");

      // 1. Non-optional LazyRoomPart shows StaleTabPrompt on SyntaxError.
      await pg.mount(htm.html`<${panelHub.LazyRoomPart}
        load=${() => Promise.reject(new SyntaxError("AgEnD was updated"))}
        name="HubTeamsPage"
      />`);
      await settle(20);
      expect(pg.root.querySelector('[data-stale-tab="1"]')).toBeTruthy();

      // 2. Optional chrome slot stays quiet on SyntaxError or network failure.
      await pg.unmount();
      await pg.mount(htm.html`<${panelHub.LazyRoomPart}
        load=${() => Promise.reject(new SyntaxError("AgEnD was updated"))}
        name="HubMyTeamsEntry"
        optional=${true}
      />`);
      await settle(20);
      expect(pg.root.querySelector('[data-stale-tab="1"]')).toBeNull();
      expect(pg.root.querySelector(".error-state")).toBeNull();

      // 2b. Non-optional LazyRoomPart renders ErrorState with working Retry on transient network failure (W2-9 review).
      await pg.unmount();
      let tries = 0;
      const flakyLoad = () => ++tries === 1
        ? Promise.reject(new TypeError("Failed to fetch dynamically imported module"))
        : Promise.resolve({ HubAdminPage: () => htm.html`<div data-recovered="1">OK</div>` });
      await pg.mount(htm.html`<${panelHub.LazyRoomPart} load=${flakyLoad} name="HubAdminPage" />`);
      await settle(20);
      expect(pg.root.querySelector(".error-state")).toBeTruthy();
      expect(pg.root.querySelector('[data-stale-tab="1"]')).toBeNull();
      (pg.root.querySelector(".error-state button") as any).click();
      await settle(20);
      expect(pg.root.querySelector('[data-recovered="1"]')).toBeTruthy();
      expect(tries).toBe(2);

      // 3. RoomOffice renders StaleTabPrompt (not Retry ErrorState) when load() rejects with SyntaxError.
      await pg.unmount();
      const fakeClient = { roomOfficeState: async () => ({ ok: true, org: {}, instances: [], offices: { offices: [] } }) };
      await pg.mount(htm.html`<${officeMod.RoomOffice}
        client=${fakeClient}
        roomId="room-1"
        members=${[]}
        pollMs=${60_000}
        load=${() => Promise.reject(new SyntaxError("AgEnD was updated"))}
      />`);
      await settle(20);
      expect(pg.root.querySelector('[data-stale-tab="1"]')).toBeTruthy();
      expect(pg.root.querySelector("button")?.textContent).toMatch(/Reload|重新載入/);

      // 4. Room stale-tab toast carries a working Reload action button (for Settings / Add agents / Leave).
      await pg.unmount();
      const toastMod = await import("/assets/ui-toast.js");
      const threadMod = await import("/ui/js/hub-room-thread.js");
      await pg.mount(htm.html`<${toastMod.Toasts} />`);
      await settle(10);
      const reloaded = vi.fn();
      expect(threadMod.notifyStaleTab(new TypeError("network"), reloaded)).toBe(false);
      expect(threadMod.notifyStaleTab(new SyntaxError("AgEnD was updated"), reloaded)).toBe(true);
      await settle(10);
      const actionBtn = pg.root.querySelector("button.toast-action") as any;
      expect(actionBtn).toBeTruthy();
      expect(actionBtn.textContent).toMatch(/Reload|重新載入/);
      actionBtn.click();
      expect(reloaded).toHaveBeenCalledTimes(1);
    } finally {
      await pg.unmount();
      pg.restore();
    }
  });
});
