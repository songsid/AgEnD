/**
 * M-4267: Settings' "The AgEnD computer's clock" card. It says whether automatic time sync is on and how far this computer's
 * clock is from the Hub and from Windows; Sync time now only where this process may set the clock (else the command to
 * run with sudo, to copy); the offsets before and after a sync. Over the public link only for a verified administrator on the fixed one (#6243), and only where the server says
 * the row exists (Linux).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
import { setLang } from "/assets/app-i18n.js";
// @ts-expect-error product UI
import { HostClockSettings, clockOffsetText, clockStepText } from "../src/ui/settings-host-clock.js";
// @ts-expect-error product UI
import { searchSettings } from "../src/ui/settings-registry.js";

const pages: AppPage[] = [], originalFetch = globalThis.fetch;
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } setLang("en"); globalThis.fetch = originalFetch; });
const view = (over: Record<string, unknown> = {}) => ({ platform: "wsl", autoSync: { on: true, synchronized: true }, method: "hwclock", canSet: true, command: "sudo hwclock -s", syncing: false, hubMs: -3_200, windowsMs: 61_000, ...over });
function serve(status: Record<string, unknown>, sync?: { status: number; body: unknown }) {
  const calls: Array<{ url: string; method: string; body?: string }> = [];
  globalThis.fetch = vi.fn(async (url: string, init: any = {}) => {
    calls.push({ url, method: init.method ?? "GET", ...(init.body ? { body: init.body } : {}) });
    const answer = url === "/api/settings/host-clock/sync" ? sync! : { status: 200, body: status };
    return { ok: answer.status < 300, status: answer.status, json: async () => answer.body };
  }) as any;
  return calls;
}
async function mount(schema: Record<string, unknown> = { host_clock: true }, publicLink = false) {
  const p = page(); pages.push(p);
  if (publicLink) p.document.body.dataset.publicLink = "1";
  await p.mount(h(HostClockSettings, { ctx: { schema } })); await settle(8);
  return p;
}
const text = (p: AppPage) => p.root.textContent ?? "";

describe("The AgEnD computer's clock", () => {
  it("auto sync and the offsets from the Hub and Windows, with Sync time now where this process may set the clock", async () => {
    const calls = serve(view());
    const p = await mount();
    expect(calls).toEqual([{ url: "/api/settings/host-clock?windows=1", method: "GET" }]);
    expect(p.root.querySelector("h3")?.textContent).toBe("The AgEnD computer's clock");
    expect(p.root.querySelector("[data-clock-auto]")?.textContent).toBe("Automatic time sync: on");
    expect(p.root.querySelector("[data-clock-offsets]")?.textContent).toBe("3 s ahead of the Hub · 61 s behind Windows");
    expect(p.root.querySelector("[data-clock-sync]")?.textContent).toBe("Sync time now");
    expect(p.root.querySelector("[data-clock-manual]")).toBeNull();
  });
  it("where this process may not set the clock: the command to run, to copy, and no button", async () => {
    serve(view({ canSet: false, autoSync: { on: false, synchronized: false }, hubMs: undefined, windowsMs: undefined }));
    const p = await mount();
    expect(p.root.querySelector("[data-clock-sync]")).toBeNull();
    expect(p.root.querySelector("[data-clock-auto]")?.textContent).toBe("Automatic time sync: off");
    expect(p.root.querySelector("[data-clock-offsets]")).toBeNull();
    expect(p.root.querySelector("[data-clock-manual] code")?.textContent).toBe("sudo hwclock -s");
    expect(text(p)).toContain("To set the time, run this on the AgEnD computer:");
  });
  it("nothing over the temporary public link, nor where the server has no row (native Windows, macOS)", async () => {
    const calls = serve(view());
    const link = await mount({ host_clock: true }, true);
    expect(link.root.querySelector("[data-host-clock]")).toBeNull();
    await link.unmount(); link.restore(); pages.splice(pages.indexOf(link), 1);
    expect((await mount({})).root.querySelector("[data-host-clock]")).toBeNull();
    expect(calls).toEqual([]);
  });
  it("over the fixed link: for a verified administrator the row; for one who isn't, why, and Authorize this browser (#6243)", async () => {
    const calls = serve(view()), base = globalThis.fetch; let fixedLink = "verified";
    globalThis.fetch = vi.fn(async (url: string, init: any) => url === "/ui/authorization"
      ? { ok: true, status: 200, json: async () => fixedLink === "verified" ? { state: "verified", until: Date.now() + 60_000, fixedLink } : { state: "none", reason: "not_authorized", fixedLink } } : base(url, init)) as any;
    const { resetWebAuthorization } = await import("/assets/web-authorize.js" as string);
    const open = async () => { resetWebAuthorization(); const p = page(); pages.push(p); p.document.body.dataset.publicLink = "1"; p.document.body.dataset.fixedLink = fixedLink;
      await p.mount(h(HostClockSettings, { ctx: { schema: { host_clock: true } } })); await settle(10); return p; };
    const yes = await open(); expect(yes.root.querySelector("[data-clock-sync]")).not.toBeNull(); expect(searchSettings("clock", { host_clock: true }).some((e: any) => e.id === "host.clock")).toBe(true);
    await yes.unmount(); yes.restore(); pages.splice(pages.indexOf(yes), 1); calls.length = 0; fixedLink = "admin";
    const no = await open(); expect(no.root.querySelector("[data-host-clock]")).toBeNull(); expect(calls).toEqual([]);
    expect(text(no)).toContain("The AgEnD computer's clock"); expect(text(no)).toContain("only a verified administrator can use this"); expect(text(no)).toContain("Authorize this browser");
  });
  it("Sync time now: the confirmed write, then the step and the offsets before and after", async () => {
    const calls = serve(view({ hubMs: 61_400 }), { status: 200, body: { ok: true, method: "hwclock", stepMs: 61_000, before: { hubMs: 61_400, windowsMs: 61_000 }, after: { hubMs: 400, windowsMs: 0 } } });
    const p = await mount();
    fire(p.root.querySelector("[data-clock-sync]"), "click"); await settle(12);
    const post = calls.find(c => c.method === "POST")!;
    expect(post).toMatchObject({ url: "/api/settings/host-clock/sync", body: JSON.stringify({ method: "hwclock" }) });
    const result = p.root.querySelector("[data-clock-result]")!;
    expect(result.textContent).toContain("Synced: the clock moved forward 61 s.");
    expect(result.textContent).toContain("Before: 61 s behind the Hub · 61 s behind Windows");
    expect(result.textContent).toContain("After: Within 1 s of the Hub · Within 1 s of Windows");
  });
  it("a failed sync says so and shows the command to run", async () => {
    serve(view(), { status: 409, body: { ok: false, error: "failed", method: "hwclock", stepMs: 0, before: {}, after: {} } });
    const p = await mount();
    fire(p.root.querySelector("[data-clock-sync]"), "click"); await settle(12);
    expect(p.root.querySelector("[data-clock-failed]")?.textContent).toBe("The time could not be set. Run the command below on the AgEnD computer.");
    expect(p.root.querySelector("[data-clock-manual] code")?.textContent).toBe("sudo hwclock -s");
  });
  it("Traditional Chinese", async () => {
    setLang("zh-TW"); serve(view());
    const p = await mount();
    expect(p.root.querySelector("h3")?.textContent).toBe("AgEnD 電腦的時鐘");
    expect(p.root.querySelector("[data-clock-auto]")?.textContent).toBe("自動校時：開啟");
    expect(p.root.querySelector("[data-clock-offsets]")?.textContent).toBe("比 Hub 快 3 秒 · 比 Windows 慢 61 秒");
    expect(p.root.querySelector("[data-clock-sync]")?.textContent).toBe("立即校時");
    expect(clockStepText(-2_000)).toBe("已校時：時鐘調慢了 2 秒。");
    expect(clockOffsetText("hub", 400)).toBe("與 Hub 相差不到 1 秒");
  });
});

it("Settings search finds the row where the server has it (時鐘, clock)", () => {
  expect(searchSettings("clock", { host_clock: true }).some((e: any) => e.id === "host.clock")).toBe(true);
  expect(searchSettings("校時", { host_clock: true }).some((e: any) => e.id === "host.clock")).toBe(true);
  expect(searchSettings("clock", {}).some((e: any) => e.id === "host.clock")).toBe(false);
});
