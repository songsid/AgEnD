/**
 * S-363 on Settings → Hub: each join failure the Fleet now tells apart has its own words — never 「目前無法確認結果」.
 * A held member-certificate / hub-unavailable attempt offers Cancel (start again), its -recover form Recover; a lookup
 * answered by a redirect says so; a Start refused before anything was sent names the reason and the typed address.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let fleet: any, reach: any, refusal: any, i18n: any;
const mounted: AppPage[] = [], id = "0f1e2d3c-4b5a-4968-8776-655443322110";
beforeAll(async () => {
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: "en" } });
  fleet = await import("/ui/js/settings-hub-company-join.js"); reach = await import("/ui/js/settings-hub-join-reach.js");
  refusal = await import("/ui/js/settings-hub-join-refusal.js"); i18n = await import("/assets/app-i18n.js"); p.restore();
});
afterEach(async () => { for (const p of mounted.splice(0)) { await p.unmount(); p.restore(); } i18n.setLang("en"); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const held = (reason: string) => ({ operationId: id, handoffId: id, state: "held", reason, issued: false, outcomeKnown: true,
  hubOrigin: "https://hub.example.test", memberOrigin: "https://hub.example.test:9443", expiresAt: Date.now() + 600_000 });
const response = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
async function mount(lang: string, fetcher: (path: string, init: any) => unknown) {
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (path: string, init: any = {}) => { calls.push(`${init.method ?? "GET"} ${path}`); return fetcher(path, init); }));
  const p = page({ url: "http://127.0.0.1:19290/settings/hub", storage: { agend_lang: lang } }); mounted.push(p); i18n.setLang(lang);
  await p.mount(h(fleet.CompanyJoinSettings, {})); await settle(12); return { p, calls };
}
const buttons = (p: AppPage) => [...p.root.querySelectorAll("button")].map((b: any) => b.textContent);
const EN = { recover: "Recover this connection", cancel: "Cancel connection" }, ZH = { recover: "恢復這次連接", cancel: "取消連接" };

describe("a held attempt that never reached the Hub as itself", () => {
  it.each([
    ["en", "member-certificate", "hub.example.test:9443, the address the Hub uses to connect Fleets, answered with a certificate that is not the Hub's. Something on the network between the AgEnD computer and the Hub, such as TLS inspection, may be answering in its place. Ask your network administrator to let that computer reach hub.example.test:9443 directly, then press Cancel connection and start again.", EN],
    ["zh-TW", "member-certificate", "hub.example.test:9443 是 Hub 用來連接 Fleet 的位址，但它回應的憑證不是 Hub 的。AgEnD 電腦和 Hub 之間的網路設備（例如 TLS 檢查）可能代替 Hub 回應。請網路管理員讓那台電腦能直接連到 hub.example.test:9443，再按「取消連接」並重新開始。", ZH],
    ["en", "hub-unavailable", "The Hub is restarting or updating and can't take this connection right now. Wait a minute, then press Cancel connection and start again.", EN],
    ["zh-TW", "hub-unavailable", "Hub 正在重新啟動或更新，暫時無法接受這次連接。請等一分鐘，再按「取消連接」並重新開始。", ZH],
  ])("%s %s: its own words; Cancel is offered, Recover is not", async (lang, reason, text, b) => {
    const { p } = await mount(lang, () => response({ ok: true, operation: held(reason) }));
    expect(p.root.textContent).toContain(text);
    expect(p.root.textContent).not.toContain(lang === "en" ? "could not be verified" : "無法確認");
    expect(buttons(p)).not.toContain(b.recover); expect(buttons(p)).toContain(b.cancel);
  });
  it.each([
    ["en", "member-certificate-recover", "The Hub may already have this request. Once that computer can reach hub.example.test:9443 directly, press Recover this connection.", EN],
    ["zh-TW", "member-certificate-recover", "Hub 可能已經收到這次請求。等那台電腦能直接連到 hub.example.test:9443 後，請按「恢復這次連接」。", ZH],
    ["en", "hub-unavailable-recover", "The Hub is restarting or updating. The Hub may already have this request. Wait a minute, then press Recover this connection.", EN],
    ["zh-TW", "hub-unavailable-recover", "Hub 正在重新啟動或更新。Hub 可能已經收到這次請求。請等一分鐘，再按「恢復這次連接」。", ZH],
  ])("%s %s: once the Hub may have the request, Recover is offered", async (lang, reason, text, b) => {
    const { p } = await mount(lang, () => response({ ok: true, operation: held(reason) }));
    expect(p.root.textContent).toContain(text); expect(buttons(p)).toContain(b.recover);
  });
});

describe("the address lookup and Start", () => {
  it("a lookup answered by a redirect says so, naming the typed address", async () => {
    const { p } = await mount("en", path => path.endsWith("/probe") ? response({ ok: false, reason: "redirect" }) : response({ ok: true, operation: null }));
    const el = p.root.querySelector("#hubCompanyAddress"); el.value = "https://hub.example.test"; fire(el, "input"); await settle(4); fire(el, "blur"); await settle(10);
    expect(p.root.textContent).toContain("hub.example.test answered with a redirect instead of the Hub. A network sign-in page or a proxy may be in the way. Open hub.example.test in a browser on the AgEnD computer, finish any network sign-in, then try again.");
    expect(p.root.textContent).not.toContain("is not an AgEnD Hub");
  });
  it("a Start refused before anything was sent: the words for each code, with the typed address", () => {
    const at = { address: "https://hub.example.test:8443" };
    expect(refusal.refusalMessage("reach-redirect", at)).toBe("hub.example.test:8443 answered with a redirect instead of the Hub. A network sign-in page or a proxy may be in the way. Open hub.example.test:8443 in a browser on the AgEnD computer, finish any network sign-in, then try again.");
    expect(refusal.refusalMessage("reach-unreachable", at)).toBe("hub.example.test:8443 cannot be reached. Check the address and that this computer is on your organization's network.");
    expect(refusal.refusalMessage("reach-not-hub", at)).toBe("hub.example.test:8443 is not an AgEnD Hub.");
    expect(refusal.refusalMessage("reach-certificate", at)).toContain("hub.example.test:8443");
    expect(refusal.refusalMessage("local-write", at)).toBe("This Fleet couldn't save this connection attempt on the AgEnD computer. Check that the disk has free space and that AgEnD can write to its folder, then start again.");
    i18n.setLang("zh-TW");
    expect(refusal.refusalMessage("local-write", at)).toBe("這個 Fleet 無法在 AgEnD 電腦上儲存這次連接的資料。請確認磁碟還有空間，且 AgEnD 能寫入它的資料夾，然後再重新開始。");
    expect(refusal.refusalMessage("reach-redirect", at)).toBe("hub.example.test:8443 回應的是轉址，而不是 Hub。可能有網路登入頁或 Proxy 擋在中間。請在 AgEnD 電腦的瀏覽器開啟 hub.example.test:8443，完成網路登入後再試一次。");
  });
  it("a held reason names the member address; a Start code the typed one; anything else is not said here", () => {
    const view = { memberOrigin: "https://hub.example.test:9443", webOrigin: "https://hub.example.test" };
    expect(refusal.refusalMessage("member-certificate", view)).toContain("hub.example.test:9443, the address the Hub uses");
    expect(refusal.refusalMessage("reach-redirect", view)).toMatch(/^hub\.example\.test answered with a redirect/);
    for (const other of ["unavailable", "stale", "reach-", "member-certificates", "hub-unavailable-later", null]) expect(reach.reachMessage(other, "x")).toBeNull();
    expect(reach.REACH_START_AGAIN).toEqual(["member-certificate", "hub-unavailable"]);
  });
});
