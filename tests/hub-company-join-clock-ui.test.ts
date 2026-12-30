/**
 * The clock message on Settings → Hub: a held attempt (`clock-behind-<s>` / `clock-ahead-<s>`), a refused Start's code and the
 * address lookup ({ ok: false, reason: "clock" }) say how many seconds this computer's clock is off from the Hub's, which way,
 * and what to do — never 「目前無法確認結果」. A held clock attempt offers Cancel (start again), not Recover.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let fleet: any, clock: any, refusal: any, i18n: any;
const mounted: AppPage[] = [], id = "0f1e2d3c-4b5a-4968-8776-655443322110";
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: "en" } });
  fleet = await import("/ui/js/settings-hub-company-join.js"); clock = await import("/ui/js/settings-hub-join-clock.js");
  refusal = await import("/ui/js/settings-hub-join-refusal.js"); i18n = await import("/assets/app-i18n.js"); p.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } i18n.setLang("en"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const held = { operationId: id, handoffId: id, state: "held", reason: "clock-behind-312", issued: false, outcomeKnown: true,
  hubOrigin: "https://hub.example.test", memberOrigin: "https://hub.example.test:9443", expiresAt: Date.now() + 600_000 };
const response = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
async function mount(lang: string, fetcher: (path: string, init: any) => unknown) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => { calls.push(`${init.method ?? "GET"} ${path}`); return fetcher(path, init); }));
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: lang } }); mounted.push(p); i18n.setLang(lang);
  await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12); return { p, calls };
}
const buttons = (p: AppPage) => [...p.root.querySelectorAll("button")].map((b: any) => b.textContent);
const EN_HINT = "On Linux or WSL, sudo hwclock -s sets it from the hardware clock.", ZH_HINT = "在 Linux 或 WSL 上，可執行 sudo hwclock -s 依硬體時鐘校正。";

describe("the clock message", () => {
  it.each([
    ["en", "The AgEnD computer's clock is 312 seconds behind the Hub. Correct the time, then start again. " + EN_HINT, "Recover this connection", "Cancel connection"],
    ["zh-TW", "AgEnD 電腦的時間比 Hub 慢 312 秒。請校正時間後再重新開始。 " + ZH_HINT, "恢復這次連接", "取消連接"],
  ])("a held attempt says how far behind (%s); Cancel is offered, Recover is not", async (lang, text, recover, cancel) => {
    const { p } = await mount(lang, () => response({ ok: true, operation: held }));
    expect(p.root.textContent).toContain(text);
    expect(p.root.textContent).not.toContain(lang === "en" ? "could not be confirmed" : "無法確認");
    expect(buttons(p)).not.toContain(recover); expect(buttons(p)).toContain(cancel);
  });
  it.each([
    ["en", "The AgEnD computer's clock is 360 seconds behind the Hub. The Hub may already have this request. Correct the time, then press Recover this connection. " + EN_HINT, "Recover this connection"],
    ["zh-TW", "AgEnD 電腦的時間比 Hub 慢 360 秒。Hub 可能已經收到這次請求。請校正時間後，按「恢復這次連接」。 " + ZH_HINT, "恢復這次連接"],
  ])("#4987 F1: a clock that jumped after the push went out (%s) says Recover, and Recover is offered", async (lang, text, recover) => {
    const { p } = await mount(lang, () => response({ ok: true, operation: { ...held, reason: "clock-behind-360-recover" } }));
    expect(p.root.textContent).toContain(text); expect(buttons(p)).toContain(recover);
  });
  it("ahead, and a lookup past the limit: said before any sign-in, and Start is not sent", async () => {
    vi.stubGlobal("open", vi.fn());
    const { p, calls } = await mount("en", path => path.endsWith("/probe") ? response({ ok: false, reason: "clock", clockOffsetMs: -400_400 }) : response({ ok: true, operation: null }));
    const el = p.root.querySelector("#hubCompanyAddress"); el.value = "https://hub.example.test"; fire(el, "input"); await settle(4); fire(el, "blur"); await settle(10);
    expect(p.root.textContent).toContain("The AgEnD computer's clock is 400 seconds ahead of the Hub. Correct the time, then start again. " + EN_HINT);
    fire(p.root.querySelector("form"), "submit"); await settle(10);
    expect(calls.some(c => c.includes("/start"))).toBe(false); expect(globalThis.open).not.toHaveBeenCalled();
  });
  it("the words for each form the Fleet says it in; anything else is not the clock", () => {
    expect(clock.clockMessage("clock-ahead-301")).toBe("The AgEnD computer's clock is 301 seconds ahead of the Hub. Correct the time, then start again. " + EN_HINT);
    expect(clock.clockMessage({ ok: false, reason: "clock", clockOffsetMs: 360_400 })).toContain("360 seconds behind");
    for (const other of ["stale", "clock-sideways-3", "clock-behind-", { ok: false, reason: "unreachable" }, { ok: true, clockOffsetMs: 900_000 }, null])
      expect(clock.clockMessage(other)).toBeNull();
    expect(clock.isClockReason("clock-behind-312")).toBe(true); expect(clock.isClockReason("member-unreachable")).toBe(false);
    expect(clock.isClockReason("clock-behind-312-recover")).toBe(false);
    // A held replay's outcome detail carries the code with its digits.
    expect(refusal.refusalCode({ confirmed: { outcome: { detail: "apply_rejected: clock-behind-312" } } })).toBe("clock-behind-312");
  });
});
