/**
 * M-4849 W1-4 (P2a): Hub immutable asset versioning (M-3314), importmap, modulepreload
 * (11 waves -> 1 wave), in-memory /assets/* cache (0 warm readFileSync), and agent picture 304.
 */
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
  it("Hub shell is no-store, carries importmap + nonced CSP, and preloads app.js + panel-hub.js in 1 wave", async () => {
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
    expect(res.text).toContain(`src="/assets/v-${V}/app.js"`);

    // Importmap inline script carries the CSP nonce and precedes modulepreloads.
    const csp = res.headers.get("content-security-policy") ?? "";
    const nonce = /'nonce-([^']+)'/.exec(csp)?.[1];
    expect(nonce).toBeTruthy();
    expect(res.text).toContain(`<script type="importmap" nonce="${nonce}">`);
    expect(res.text.indexOf('type="importmap"')).toBeLessThan(res.text.indexOf("modulepreload"));

    // Preload links cover the full static closure of app.js + panel-hub.js -> 1 wave (down from 11 without preloads).
    const preloaded = new Set<string>();
    const prefix = new RegExp(`^/(assets|ui/js)/v-${V}/`);
    for (const m of res.text.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)) {
      preloaded.add(m[1]!.replace(prefix, "/$1/"));
    }
    const graph = appModuleGraph();
    expect(loadWaves(graph, ["/assets/app.js", "/ui/js/panel-hub.js"], new Set())).toBeGreaterThanOrEqual(5);
    expect(loadWaves(graph, ["/assets/app.js", "/ui/js/panel-hub.js"], preloaded)).toBe(1);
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
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);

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
    expect(shellV1.text).toContain(`/assets/v-${V1}/app.js`);
    expect(shellV1.text).toContain(`/ui/js/v-${V1}/panel-hub.js`);
    const v1Asset = await r.call(null, "GET", `/assets/v-${V1}/app.js`);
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
    expect(shellV2.text).toContain(`/assets/v-${V2}/app.js`);
    expect(shellV2.text).toContain(`/ui/js/v-${V2}/panel-hub.js`);
    expect(shellV2.text).not.toContain(`/assets/v-${V1}/`);

    const v2Asset = await r.call(null, "GET", `/assets/v-${V2}/app.js`);
    const v2Mod = await r.call(null, "GET", `/ui/js/v-${V2}/panel-hub.js`);
    expect(v2Asset.status).toBe(200);
    expect(v2Asset.headers.get("cache-control")).toBe(IMMUTABLE_PUBLIC);
    expect(v2Mod.status).toBe(200);
    expect(v2Mod.headers.get("cache-control")).toBe(IMMUTABLE_PRIVATE);
  });
});
