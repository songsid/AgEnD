/** M-5947: the switch in Settings → Hub, in the real component over a stubbed Fleet: what it shows, asks and sends. */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

let m: any, words: any, confirm: any; const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); m = await import("/ui/js/settings-hub-recognition.js"); words = await import("/assets/app-i18n.js"); confirm = await import("/assets/ui-confirm.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const until = async (fn: () => unknown) => { for (let i = 0; i < 80 && !fn(); i++) await settle(5); expect(fn()).toBeTruthy(); };
const base = { ok: true, on: false, available: true, binding: "a".repeat(64), hub: { name: "Team Hub", webOrigin: "https://hub.example.com" }, account: "directory/01234567-89ab-cdef-0123-456789abcdef", accountName: "Olivia Chen" };
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });

async function mount(start: Record<string, unknown>, o: { lang?: string; get?: number; put?: number } = {}) {
  const p = page({ storage: { agend_lang: o.lang ?? "en" } }); pages.push(p); words.setLang(o.lang ?? "en"); (globalThis as any).confirm = undefined; confirm.confirmStore.set({ queue: [] });   // the test answers the page's own question
  let st: any = { ...base, ...start }; const writes: any[] = [];
  vi.stubGlobal("fetch", vi.fn(async (_url: string, init: any = {}) => {
    if (init.method !== "PUT") return answer(o.get ?? 200, st);
    writes.push(JSON.parse(init.body)); if (o.put) return answer(o.put, { error: "unavailable" });
    st = { ...st, on: writes.at(-1).enabled }; return answer(200, st);
  }));
  await p.mount(h(m.HubAccountRecognition, { pairingKey: "one" })); await settle(8);
  return { p, writes, box: () => p.root.querySelector("#hubAccountRecognition") as any, text: () => p.root.textContent as string };
}
const asked = () => confirm.confirmStore.get().queue[0];

describe("the switch", () => {
  it("off, naming the Hub and the account; on asks with the approved words, Cancel changes nothing", async () => {
    const f = await mount({}); expect(f.box().checked).toBe(false); expect(f.p.root.querySelector("#hubAccountRecognition-pairing").textContent).toBe("Hub: Team HubHub address: https://hub.example.comAccount: Olivia ChenAccount ID: directory/01234567-89ab-cdef-0123-456789abcdef");
    f.box().checked = true; fire(f.box(), "change"); await until(asked);
    expect([asked().title, asked().message, asked().confirmLabel]).toEqual(["Let agents recognize this account?",
      "The Hub says this is the account that connected this Fleet. Anyone else who can use this account or controls the Hub could also be taken for you. This doesn't grant administrator rights.\n\nHub: Team Hub\nHub address: https://hub.example.com\nAccount: Olivia Chen\nAccount ID: directory/01234567-89ab-cdef-0123-456789abcdef", "Turn on"]);
    confirm.answerConfirm(asked().id, false); await settle(8); expect([f.writes, f.box().checked]).toEqual([[], false]);
    f.box().checked = true; fire(f.box(), "change"); await until(asked); confirm.answerConfirm(asked().id, true); await until(() => f.writes.length === 1); await settle(8);
    expect([f.writes, f.box().checked]).toEqual([[{ enabled: true, binding: "a".repeat(64) }], true]);
    f.box().checked = false; fire(f.box(), "change"); await until(() => f.writes.length === 2); await settle(8); expect([f.writes[1], asked(), f.box().checked]).toEqual([{ enabled: false }, undefined, false]);
  });
  it.each([["no names", { hub: { name: "", webOrigin: "https://hub.example.com" }, accountName: "" }], ["a server that sends no account name yet", { hub: { name: "", webOrigin: "https://hub.example.com" }, accountName: undefined }]])("%s: the address and the id, and no empty line", async (_name, start) => {
    const f = await mount(start), lines = ["Hub address: https://hub.example.com", "Account ID: directory/01234567-89ab-cdef-0123-456789abcdef"];
    expect(f.p.root.querySelector("#hubAccountRecognition-pairing").textContent).toBe(lines.join(""));
    f.box().checked = true; fire(f.box(), "change"); await until(asked); expect(asked().message.split("\n\n")[1]).toBe(lines.join("\n")); confirm.answerConfirm(asked().id, false); await settle(5);
  });
  it("the approved zh-TW words", async () => {
    const f = await mount({}, { lang: "zh-TW" }); expect(f.p.root.querySelector("#hubAccountRecognition-pairing").textContent).toBe("Hub：Team HubHub 位址：https://hub.example.com帳號：Olivia Chen帳號 ID：directory/01234567-89ab-cdef-0123-456789abcdef"); f.box().checked = true; fire(f.box(), "change"); await until(asked);
    expect(asked().message).toBe("Hub 表示這是連接這個 Fleet 的帳號。能使用這個帳號或控制 Hub 的其他人，也可能被當成你。開啟這個選項不會給予管理員權限。\n\nHub：Team Hub\nHub 位址：https://hub.example.com\n帳號：Olivia Chen\n帳號 ID：directory/01234567-89ab-cdef-0123-456789abcdef"); confirm.answerConfirm(asked().id, false); await settle(5);
  });
  it.each([["an older Hub", { available: false, reason: "hub-older" }, {}], ["not connected", { available: false, reason: "offline" }, {}], ["an older Fleet", {}, { get: 404 }], ["over a public link", {}, { get: 403 }]] as const)("off with %s: not drawn", async (_name, start, o) => {
    expect((await mount(start, o)).box()).toBeNull();
  });
  it.each([["offline", "This Fleet isn't connected to the Hub now"], ["hub-older", "This Hub's version doesn't support this"]])("on but not in use (%s): says why, and can be turned off", async (reason, words_) => {
    const f = await mount({ on: true, available: false, reason }); expect(f.text()).toContain(words_); expect([f.box().checked, f.box().disabled]).toEqual([true, false]);
    f.box().checked = false; fire(f.box(), "change"); await until(() => f.writes.length === 1); await settle(8); expect([f.writes, f.box()]).toEqual([[{ enabled: false }], null]);
  });
  it("a refused change says so, and the switch shows what is saved", async () => {
    const f = await mount({ on: true }, { put: 409 }); f.box().checked = false; fire(f.box(), "change"); await until(() => f.p.root.querySelector(".err")); await settle(8);
    expect([f.p.root.querySelector(".err").textContent, f.box().checked]).toEqual(["It wasn't changed. Try again.", true]);
  });
});
