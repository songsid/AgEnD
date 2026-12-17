/**
 * M-4664 (2.5.0-alpha.1 Mac testing, M-4663): Go back follows a trial update only. A Fleet started by hand, a macOS service
 * install and a Fleet with request-based contact approvals on update the previous way (selectUpdatePhase), so Go back is
 * never offered there. GET /ui/update names which (`goBack.previousPath`), and Settings → Version and update says it in one
 * plain line where Go back would be, for an admin, only while no step back is offered.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { previousUpdatePath } from "../src/web-update.js";
import { selectUpdatePhase } from "../src/update-phase.js";

describe("M-4664 which setup keeps the previous update path", () => {
  it("in selectUpdatePhase's order: no service (by hand), then macOS, then approvals on; else none", () => {
    expect(previousUpdatePath({ servicePath: null, platform: "linux", requestContext: "on" })).toBe("manual");
    expect(previousUpdatePath({ servicePath: null, platform: "macos", requestContext: "off" })).toBe("manual");
    expect(previousUpdatePath({ servicePath: "/x.plist", platform: "macos", requestContext: "on" })).toBe("mac");
    expect(previousUpdatePath({ servicePath: "/x.service", platform: "linux", requestContext: "on" })).toBe("approvals");
    expect(previousUpdatePath({ servicePath: "/x.service", platform: "linux", requestContext: "off" })).toBeNull();
    expect(previousUpdatePath({ servicePath: "/x.service", platform: "linux", requestContext: "unknown" })).toBeNull();
  });
  it("each of the three is one selectUpdatePhase keeps on the previous path (phase 1); none of them is phase 2", () => {
    const base = { switchedOn: true, preflightClass: "self", runningTx: 99, targetTx: 99, systemUnit: false, root: false, journal: "none" } as const;
    const phase = (service: "systemd" | "launchd" | null, requestContext: "off" | "on") => (selectUpdatePhase({ ...base, service, requestContext } as never) as { phase?: number }).phase;
    expect([phase(null, "off"), phase("launchd", "off"), phase("systemd", "on"), phase("systemd", "off")]).toEqual([1, 1, 1, 2]);
  });
});

describe("M-4664 GET /ui/update's Go back view carries the reason only with no step back offered", () => {
  const dirs: string[] = [];
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
  it("a previous-path setup: previousPath named (the page decides when to show it); a trial setup: none", () => {
    const home = mkdtempSync(join(tmpdir(), "agend-m4664-")); dirs.push(home);
    vi.stubEnv("AGEND_UPDATE_TX", "1");
    vi.stubEnv("AGEND_HOME", home);
    writeFileSync(join(home, "fleet.yaml"), `instances:\n  dev:\n    working_directory: ${home}\n`);
    const fm = new FleetManager(home) as any;
    fm.loadConfig(join(home, "fleet.yaml"));
    const path = vi.spyOn(fm, "previousUpdatePathNow").mockReturnValue("mac");
    expect(fm.cachedGoBackView()).toMatchObject({ eligible: null, previousPath: "mac" });
    fm.goBackOfferCache = null; path.mockReturnValue(null);
    expect(fm.cachedGoBackView().previousPath).toBeUndefined();
  });
});

let p: AppPage, upd: any;
async function fetchFake(url: string) {
  const body = url === "/ui/update" ? info : url === "/api/settings/restart-pending" ? { pending: false } : {};
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
}
let info: unknown = null;
const INFO = (goBack: unknown, admin = true) => ({ admin, current: "2.5.0", offer: null, checked_at: 1, check_failed: false, progress: null, now: Date.now(), goBack });
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19283/ui/settings", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  upd = await import("/assets/app-update.js");
});
beforeEach(async () => { await p.unmount(); upd.updateStore.set({ info: null, loadedVersion: null, skew: 0, starting: false, later: null, dismissed: null, reloadDismissed: null, log: null }); });
const mount = async (i: unknown, lang: "en" | "zh-TW" = "en") => {
  info = i;
  (await import("/assets/app-i18n.js") as any).setLang(lang, { store: false });
  const { UpdateSection } = await import("/ui/js/settings-update.js");
  await p.mount(h("div", {}, h(UpdateSection, {}))); await settle(10);
};
const note = () => p.root.querySelector("[data-goback-previous]") as any;

describe("M-4664 Settings says why Go back isn't offered", () => {
  it.each([
    ["default", "The default updater doesn't offer Go back."],
    ["manual", "Go back isn't offered here: this Fleet was started by hand, so it updates the previous way."],
    ["mac", "Go back isn't offered here: a macOS service install updates the previous way."],
    ["approvals", "Go back isn't offered here: with request-based contact approvals on, this Fleet updates the previous way."],
  ])("%s: one plain line, no Go back button", async (path, words) => {
    await mount(INFO({ eligible: null, unavailable: null, previousPath: path }));
    expect([note()?.getAttribute("data-goback-previous"), note()?.textContent]).toEqual([path, words]);
    expect([...p.root.querySelectorAll("#settings-update button")].some((b: any) => /Go back/.test(b.textContent))).toBe(false);
  });
  it("zh-TW words, with no 「；」", async () => {
    await mount(INFO({ eligible: null, unavailable: null, previousPath: "approvals" }), "zh-TW");
    expect(note()?.textContent).toBe("這裡不提供退回：這個 Fleet 已開啟「依請求核准聯絡」，會用原本的方式更新。");
    for (const k of ["manual", "mac", "approvals"]) expect((await import("/assets/app-i18n.js") as any).t(`goback.prev_${k}`)).not.toContain("；");
    (await import("/assets/app-i18n.js") as any).setLang("en", { store: false });
  });
  it("GoBackRow itself names nothing for a member (the section hides from members too)", async () => {
    (await import("/assets/app-i18n.js") as any).setLang("en", { store: false });
    const { GoBackRow } = await import("/ui/js/settings-goback.js");
    await p.mount(h(GoBackRow, { info: INFO({ eligible: null, unavailable: null, previousPath: "mac" }, false), deps: { busy: false, refresh() {}, setStarting() {} } })); await settle();
    expect(note()).toBeNull();
    await p.mount(h(GoBackRow, { info: INFO({ eligible: null, unavailable: null, previousPath: "mac" }), deps: { busy: false, refresh() {}, setStarting() {} } })); await settle();
    expect(note()?.getAttribute("data-goback-previous")).toBe("mac");
  });
  it("none for a member, for a Fleet that updates by trial, or while a step back is offered", async () => {
    await mount(INFO({ eligible: null, unavailable: null, previousPath: "mac" }, false));
    expect(note()).toBeNull();
    await mount(INFO({ eligible: null, unavailable: null }));
    expect(note()).toBeNull();
    const COMMITTED = Date.parse("2026-12-10T00:00:00Z");
    await mount(INFO({ eligible: { attemptId: "a", from: "2.4.9", version: "2.5.0", committedAt: COMMITTED, expiresAt: COMMITTED + 7 * 86_400_000 }, unavailable: null, previousPath: "mac" }));
    expect(note()).toBeNull();
  });
});
