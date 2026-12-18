// S-329: the update line after a web Go back's restart — went back (everyone; Reload only on a tab still on the version
// it left), rolled back and the fallback (an admin's, with the log), dismissed per Go back. The server is faked.
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
vi.mock("../src/update-readiness.js", async importOriginal => {
  const real = await importOriginal<typeof import("../src/update-readiness.js")>();
  return { ...real, runUpdatePreflight: vi.fn(async () => real.summarize([{ id: "P1", ok: true }], Date.now())) };
});

let answer: (url: string) => { status?: number; body?: unknown } | undefined = () => undefined;
async function fetchFake(url: string) {
  const a = answer(url) ?? (url === "/api/settings/restart-pending" ? { body: { pending: false } } : { status: 404, body: {} });
  const status = a.status ?? 200;
  return { ok: status >= 200 && status < 300, status, json: async () => a.body, text: async () => JSON.stringify(a.body) };
}
const STARTED = 1_796_000_000_000;
const view = (admin: boolean, current: string, goBackResult: unknown, extra: Record<string, unknown> = {}) => (admin
  ? { admin: true, current, offer: null, checked_at: null, check_failed: false, progress: null, now: Date.now(), goBack: null, goBackResult, ...extra }
  : { admin: false, current, ...(goBackResult ? { goBackResult } : {}) });

let p: AppPage, shell: any, upd: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19281/ui/fleet", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  shell = await import("/assets/app-shell.js");
  upd = await import("/assets/app-update.js");
  (await import("/assets/app-nav.js")).startRouter(p.window);
});
beforeEach(async () => {
  await p.unmount();
  answer = () => undefined;
  try { (globalThis as any).localStorage.clear(); } catch { /* none */ }
  upd.updateStore.set({ info: null, loadedVersion: null, skew: 0, starting: false, later: null, dismissed: null, reloadDismissed: null, log: null });
});
const panels = () => new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }]]);
const mount = async (body: unknown, loadedVersion?: string) => {
  answer = url => (url === "/ui/update" ? { body } : url === "/ui/update/log" ? { body: { text: "log\n", error: "" } } : undefined);
  if (loadedVersion) upd.updateStore.set({ loadedVersion });
  await p.mount(h(shell.Shell, { panels: panels() })); await settle(10);
};
const line = () => p.root.querySelector(".update-line");
const buttons = () => [...(line()?.querySelectorAll(".update-actions button") ?? [])].map((b: any) => b.textContent || b.getAttribute("aria-label"));

describe("S-329: went back", () => {
  it("a tab still on the version it left: went back, the data, Reload — never 'updated'", async () => {
    await mount(view(true, "2.5.0", { startedAt: STARTED, outcome: "went-back", version: "2.5.0", installed: "2.5.1" }), "2.5.1");
    const text = line()?.textContent ?? "";
    expect(text).toContain("AgEnD went back to v2.5.0.");
    expect(text).toContain("Its data is as it was just before v2.5.1 was installed.");
    expect(text).toContain("Reload this tab to use v2.5.0.");
    expect(text).not.toContain("updated");
    expect(line()?.className).toContain("ok");
    expect(buttons()).toEqual(["Reload", "Dismiss"]);
  });

  it("a tab already on it: no Reload; × hides it for this Go back only", async () => {
    await mount(view(true, "2.5.0", { startedAt: STARTED, outcome: "went-back", version: "2.5.0", installed: "2.5.1" }), "2.5.0");
    expect(line()?.textContent).not.toContain("Reload this tab");
    expect(buttons()).toEqual(["Dismiss"]);
    (line()!.querySelector(".update-x") as any).click(); await settle(6);
    expect(line()).toBeNull();
    upd.updateStore.set({ info: view(true, "2.5.0", { startedAt: STARTED + 1, outcome: "went-back", version: "2.5.0", installed: "2.5.1" }) }); await settle(6);
    expect(line()?.textContent).toContain("AgEnD went back to v2.5.0.");
  });

  it("someone who isn't an admin reads it too (the server sends them went back only), in zh", async () => {
    const i18n: any = await import("/assets/app-i18n.js");
    i18n.setLang("zh-TW", { store: false });
    try {
      await mount(view(false, "2.5.0", { startedAt: STARTED, outcome: "went-back", version: "2.5.0" }), "2.5.1");
      const text = line()?.textContent ?? "";
      expect(text).toContain("AgEnD 已退回 v2.5.0。");
      expect(text).toContain("重新載入這個分頁即可使用 v2.5.0。");
    } finally { i18n.setLang("en", { store: false }); }
  });
});

describe("S-329: Go back did not finish", () => {
  it("rolled back: back on the version it was on, nothing changed; the full log, no Try again", async () => {
    await mount(view(true, "2.5.1", { startedAt: STARTED, outcome: "rolled-back", version: "2.5.0", installed: "2.5.1" }), "2.5.1");
    const text = line()?.textContent ?? "";
    expect(text).toContain("Going back did not finish.");
    expect(text).toContain("AgEnD is back on v2.5.1, as it was before you chose Go back. Nothing was changed.");
    expect(line()?.getAttribute("role")).toBe("alert");
    expect(buttons()).toEqual(["See the full log", "Dismiss"]);
  });

  it("the fallback (no outcome in the journal): the title and the log, no claim about what changed", async () => {
    await mount(view(true, "2.5.1", { startedAt: STARTED, outcome: "unknown", version: "2.5.0", installed: null }), "2.5.1");
    expect(line()?.querySelector(".update-title")?.textContent).toBe("Going back did not finish.");
    expect(line()?.querySelectorAll(".update-sub").length).toBe(0);
    expect(buttons()).toEqual(["See the full log", "Dismiss"]);
  });

  it("while a new update runs, its progress shows instead", async () => {
    await mount(view(true, "2.5.1", { startedAt: STARTED, outcome: "rolled-back", version: "2.5.0", installed: "2.5.1" },
      { progress: { stage: "downloading", started_at: Date.now() - 5_000, version: "2.5.2", web: true } }), "2.5.1");
    expect(line()?.textContent).toContain("Downloading and installing v2.5.2…");
  });
});

describe("S-329: Prism #4897 P2-2 — a fleet back on an older version that kept no record (a 2.4.3-beta.2 boot clears the receipt)", () => {
  it("the reload line says went back, never 'updated', for admins and everyone else", async () => {
    for (const admin of [true, false]) {
      await p.unmount();
      upd.updateStore.set({ info: null, loadedVersion: null, reloadDismissed: null });
      await mount(view(admin, "2.4.3-beta.2", null), "2.4.3-beta.3");
      const text = line()?.textContent ?? "";
      expect(text, String(admin)).toContain("AgEnD went back to v2.4.3-beta.2.");
      expect(text).toContain("Reload this tab to use v2.4.3-beta.2.");
      expect(text).not.toMatch(/updated/i);
      expect(buttons()).toEqual(["Reload", "Dismiss"]);
    }
  });

  it("a newer fleet still says updated", async () => {
    await mount(view(true, "2.4.3-beta.3", null), "2.4.3-beta.2");
    expect(line()?.textContent).toContain("updated");
    expect(line()?.textContent).not.toContain("went back");
  });

  it("isOlderVersion orders releases and prereleases as semver does", () => {
    const older: [string, string][] = [["2.4.3-beta.2", "2.4.3-beta.3"], ["2.4.3-beta.9", "2.4.3-beta.10"], ["2.4.3-beta.3", "2.4.3"], ["2.4.2", "2.4.3-beta.1"],
      ["2.3.9", "2.4.0"], ["1.9.9", "2.0.0"], ["2.4.3-alpha.1", "2.4.3-beta.1"], ["2.4.3-beta", "2.4.3-beta.1"], ["2.4.3-1", "2.4.3-beta"]];
    for (const [a, b] of older) { expect(upd.isOlderVersion(a, b), `${a} < ${b}`).toBe(true); expect(upd.isOlderVersion(b, a), `${b} !< ${a}`).toBe(false); }
    for (const [a, b] of [["2.4.3", "2.4.3"], ["2.4.3-beta.2", "2.4.3-beta.2"], ["", "2.4.3"], ["x", "2.4.3"], ["2.4.3", null]]) expect(upd.isOlderVersion(a, b), `${a} ${b}`).toBe(false);
  });
});
