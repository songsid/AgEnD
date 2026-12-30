/**
 * M-5891 (the M-5874 walk, finding 10): Settings on a phone. What only works at the computer (the clock's command, the setup for an
 * app on the computer) is folded under a line that says where to do it, and stays open on a computer; Runtime says why "Connect a
 * computer" is off right under it; a name has no note that contradicts its Save button; a delete button says what it deletes; and a
 * ClassicBot room is a room in every Settings text. Updates' Save only with a change: update-card-ui-s237.test.ts.
 */
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { Toasts } from "/assets/ui-toast.js";
import { setLang, t } from "/assets/app-i18n.js";
// @ts-expect-error product UI
import { HostClockSettings } from "../src/ui/settings-host-clock.js";
// @ts-expect-error product UI
import { SettingsConnector } from "../src/ui/settings-connector.js";
// @ts-expect-error product UI
import { RuntimesPanel } from "../src/ui/panel-runtimes.js";
// @ts-expect-error product UI
import { forgetRuntimeCatalog } from "../src/ui/runtime-catalog.js";
import "../src/ui/settings-strings.js";
import "../src/ui/chat-copy-keep.js";

const pages: AppPage[] = [], had = globalThis.fetch;
const close = async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } };
afterEach(async () => { await close(); forgetRuntimeCatalog(); setLang("en"); globalThis.fetch = had; });
function serve(bodies: Record<string, unknown>, sync?: { status: number; body: unknown }) {
  globalThis.fetch = (async (url: string, o: any = {}) => {
    const a = o.method === "POST" && sync ? sync : { status: 200, body: bodies[url.split("?")[0]!] ?? {} };
    return { ok: a.status < 300, status: a.status, json: async () => a.body };
  }) as any;
}
async function mount(node: unknown, phone: boolean) {
  await close();   // one page at a time
  const p = page({ matchNarrow: phone }); pages.push(p);
  await p.mount(node); await settle(10); return p;
}
const isOpen = (d: any) => d.open === true || d.hasAttribute("open");

describe("M-5891: what only works at the computer is folded on a phone", () => {
  const clock = (over: object = {}) => ({ "/api/settings/host-clock": { platform: "linux", autoSync: null, method: "hwclock", canSet: false, command: "sudo hwclock -s", syncing: false, ...over } });
  const Clock = () => h(HostClockSettings, { ctx: { schema: { host_clock: true } } });
  it("the clock's command: folded under where to do it on a phone, in both languages; as it was on a computer", async () => {
    serve(clock());
    for (const [lang, words] of [["en", "Set the time at the AgEnD computer"], ["zh-TW", "在 AgEnD 電腦上校正時間"]] as const) {
      setLang(lang); const p = await mount(Clock(), true), fold = p.root.querySelector("details.s-at-computer");
      expect([fold.querySelector("summary").textContent, isOpen(fold), fold.querySelector("[data-clock-manual] code").textContent]).toEqual([words, false, "sudo hwclock -s"]);
    }
    setLang("en"); const desk = await mount(Clock(), false);
    expect([desk.root.querySelector("details"), desk.root.querySelector("[data-clock-manual] code").textContent]).toEqual([null, "sudo hwclock -s"]);
  });
  it("when setting the time from a phone fails, the command it points to is open", async () => {
    serve(clock({ canSet: true }), { status: 409, body: { ok: false, error: "failed", stepMs: 0, before: {}, after: {} } });
    const p = await mount(Clock(), true); expect(p.root.querySelector("details")).toBeNull();
    fire(p.root.querySelector("[data-clock-sync]"), "click"); await settle(12);
    expect(p.root.querySelector("[data-clock-failed]").textContent).toContain("Run the command below on the AgEnD computer.");
    expect(isOpen(p.root.querySelector("details.s-at-computer"))).toBe(true);
  });
  // Prism on #6173: these refusals carry no stepMs, and the page still points at the command.
  it.each(["not_permitted", "changed"])("a sync refused as %s: the command to run now is there and open, on a phone and on a computer", async error => {
    for (const phone of [true, false]) {
      const status: Record<string, unknown> = clock({ canSet: true })["/api/settings/host-clock"], now = "sudo chronyc makestep";
      serve({ "/api/settings/host-clock": status }, { status: 409, body: { ok: false, error, command: now } });
      const p = await mount(Clock(), phone); Object.assign(status, { command: now, canSet: error === "changed" });   // what the next read answers
      fire(p.root.querySelector("[data-clock-sync]"), "click"); await settle(12);
      expect(p.root.querySelector("[data-clock-failed]").textContent).toBe(t("hostClock.failed"));
      expect(p.root.querySelector("[data-clock-manual] code").textContent).toBe(now);
      const fold = p.root.querySelector("details.s-at-computer"); expect(fold && isOpen(fold)).toBe(phone ? true : null);
    }
  });
  it("a sync while another one runs says to try again, and points at no command", async () => {
    serve(clock({ canSet: true }), { status: 409, body: { ok: false, error: "busy" } });
    for (const [lang, words] of [["en", "The time is already being set. Try again in a moment."], ["zh-TW", "正在校正時間，請稍後再試。"]] as const) {
      setLang(lang); const p = await mount(h("div", null, Clock(), h(Toasts)), true);
      fire(p.root.querySelector("[data-clock-sync]"), "click"); await settle(12);
      expect(p.root.querySelector(".toasts").textContent).toContain(words);
      expect([p.root.querySelector("[data-clock-failed]"), p.root.querySelector("details.s-at-computer")]).toEqual([null, null]);
    }
  });
  it("Connect your app: what it is for stays; the setup is folded on a phone and open on a computer", async () => {
    serve({ "/api/settings/connector": { supported: true, wsl: false, wslDistro: null, local: { command: "agend", args: ["connect"] }, windows: null } });
    for (const [lang, words] of [["en", "Do this on the computer where the app runs. Open this page there."], ["zh-TW", "請在執行該 App 的電腦上設定，並在那台電腦開啟這個頁面。"]] as const) {
      setLang(lang); const p = await mount(h(SettingsConnector), true), fold = p.root.querySelector("details.s-at-computer");
      expect([fold.querySelector("summary").textContent, isOpen(fold)]).toEqual([words, false]);
      expect(fold.querySelector("select")).toBeTruthy(); expect(p.root.querySelector("h3").textContent).toBe(t("connector.title"));
    }
    setLang("en"); const desk = await mount(h(SettingsConnector), false);
    expect([desk.root.querySelector(".s-at-computer"), !!desk.root.querySelector("select"), desk.root.querySelector(".s-connector-action").disabled]).toEqual([null, true, false]);
  });
});

it("M-5891: Runtime says why \"Connect a computer\" is off right under it, and the button names that reason", async () => {
  const off = { on: false, configured: false, environment: null };
  serve({ "/ui/runtimes": { enabled: false, machines: [] }, "/api/settings/runtimes": { switches: { windows_cli: off, remote_runtime: off }, max_agents_per_machine: { value: 4, min: 1, max: 16, default: 4 }, local_origin: "http://127.0.0.1:19555" } });
  const p = await mount(h(RuntimesPanel, { navKey: "runtime" }), true), head = p.root.querySelector(".runtime-heading"), why = p.root.querySelector("#runtimeConnectWhy");
  const connect = head.querySelector(".btn-primary");
  expect([connect.disabled, connect.getAttribute("aria-describedby")]).toEqual([true, "runtimeConnectWhy"]);
  expect(why.textContent).toContain("Other Windows PCs can connect once"); expect(why.querySelector(".runtime-open-policy")).toBeTruthy();
  const at = head.parentNode.children; expect([...at].indexOf(why) - [...at].indexOf(head)).toBe(1);
});

it("M-5891: the wsl command in the distribution hint is one piece, in both languages", async () => {
  serve({ "/api/settings/connector": { supported: true, wsl: true, wslDistro: null, local: { command: "agend", args: ["connect"] }, windows: null } });
  for (const lang of ["en", "zh-TW"]) {
    setLang(lang); const p = await mount(h(SettingsConnector), true), hint = p.root.querySelector("small");
    expect([hint.querySelector("code").textContent, hint.textContent]).toEqual(["wsl --list", t("connector.distroHint")]);
  }
  expect(readFileSync(new URL("../src/ui/shared/settings-connector.css", import.meta.url), "utf8")).toMatch(/\.s-connector small code \{ white-space: nowrap; \}/);
});

describe("M-5891: words", () => {
  const src = (f: string) => readFileSync(new URL(`../src/ui/${f}`, import.meta.url), "utf8");
  it("no note says a name saves at once beside its Save button", () => { expect(src("panel-settings.js")).not.toContain("prefsNameImmediate"); });
  it("the delete button says what it deletes", () => {
    const said = []; for (const lang of ["en", "zh-TW"]) { setLang(lang); said.push(t("chatCopy.drop")); }
    expect(said).toEqual(["Delete saved chats", "刪除保留的聊天"]);
  });
  it("a ClassicBot room is a room, and the fleet's scope and defaults have one name each", () => {
    for (const f of ["settings-strings.js", "settings-filter-strings.js", "settings-quota-notice.js", "panel-runtimes.js", "fleet-org.js", "agent-page-strings.js"])
      expect(src(f).match(/"[^"]*(?:ClassicBot [Cc]hannel|ClassicBot 頻道|ClassicBot 聊天室|Entire fleet|全隊預設)[^"]*"/g), f).toBeNull();
  });
});
