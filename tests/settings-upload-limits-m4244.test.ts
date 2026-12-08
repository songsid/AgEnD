/**
 * M-4244 (user 12-08): Settings → Web dashboard's "Chat uploads" card (settings-upload-limits.js) — the web chat's upload
 * limits, web.upload_max_file_mb / web.upload_max_total_mb (whole MB 1–500; defaults 50 / 100). The fields start from what
 * applies, Save sends both numbers through the Web settings write, a file above the whole message's limit or a value out of
 * range is refused on the page, "Use the defaults" (shown only when something is set) sends null for both, and the card
 * says the public link keeps one file at 95 MB. The fetch is a stub of the write.
 */
import { afterEach, describe, expect, it } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const mounted: AppPage[] = [];
afterEach(async () => { for (const pg of mounted.splice(0)) { await pg.unmount(); pg.restore(); } });
const until = async (test: () => unknown) => { for (let i = 0; i < 120 && !test(); i++) await settle(3); };

async function fixture(language: string, web: Record<string, unknown> | undefined, opts: { refuse?: boolean } = {}) {
  const pg = page({ url: "http://127.0.0.1:19280/settings/web-dashboard", storage: { agend_tour_done: "1" } }); mounted.push(pg);
  const puts: any[] = [];
  let saves = 0;
  (globalThis as any).fetch = async (path: string, options: any = {}) => {
    const method = options.method || "GET", answer = (status: number, json: unknown) => ({ ok: status < 300, status, json: async () => json });
    if (method === "PUT" && path === "/api/settings/fleet/web") { puts.push(JSON.parse(options.body)); return opts.refuse ? answer(400, { error: "invalid" }) : answer(200, { ok: true }); }
    return answer(404, { error: "not_found" });
  };
  const i18n = await import("/assets/app-i18n.js"); i18n.setLang(language, { store: false });
  const module = await import("/ui/js/settings-upload-limits.js");
  await pg.mount(h(module.UploadLimitsSetting, { web, onSaved: () => { saves++; } })); await until(() => pg.root.querySelector("#webUploadFileMb"));
  const file = pg.root.querySelector("#webUploadFileMb") as any, total = pg.root.querySelector("#webUploadTotalMb") as any;
  const type = async (input: any, v: string) => { input.value = v; fire(input, "input"); await settle(); };
  const submit = pg.root.querySelector("button[type=submit]") as any;
  const button = (label: string) => [...pg.root.querySelectorAll("button")].find((b: any) => b.textContent.trim() === label) as any;
  return { pg, puts, file, total, type, submit, button, saves: () => saves };
}

describe("the web chat's upload limits (Settings → Web dashboard)", () => {
  it.each([
    ["en", "Chat uploads", "Defaults: 50 MB for one file, 100 MB for one message.", "Over the public link, one file stays at 95 MB or less, whatever is set here.", "Saved. Reload an open chat page to use the new limits there."],
    ["zh-TW", "聊天上傳", "預設：單一檔案 50 MB，一則訊息 100 MB。", "透過公開連結時，不論這裡怎麼設定，單一檔案最多 95 MB。", "已儲存。已開著的聊天頁面重新整理後才會套用。"],
  ])("%s: starts from the defaults; Save sends both numbers and says an open chat page uses them after a reload", async (language, title, defaults, publicLink, saved) => {
    const f = await fixture(language, undefined);
    expect([f.file.value, f.total.value, f.submit.disabled]).toEqual(["50", "100", true]);
    const text = f.pg.root.textContent;
    for (const s of [title, defaults, publicLink]) expect(text).toContain(s);
    expect(text).not.toContain("uploadLimits.");
    await f.type(f.file, "200"); await f.type(f.total, "300");
    expect(f.submit.disabled).toBe(false);
    fire(f.pg.root.querySelector("form")!, "submit");
    await until(() => f.pg.root.textContent.includes(saved));
    expect([f.puts, f.saves()]).toEqual([[{ upload_max_file_mb: 200, upload_max_total_mb: 300 }], 1]);
  });

  it("starts from what fleet.yaml sets; an unusable value shows the default that applies", async () => {
    const f = await fixture("en", { upload_max_file_mb: 20, upload_max_total_mb: 9999 });
    expect([f.file.value, f.total.value]).toEqual(["20", "100"]);
  });

  it("a file above the whole message's limit, or a value not a whole 1–500, is refused on the page (nothing sent)", async () => {
    const f = await fixture("en", undefined);
    await f.type(f.file, "150");
    expect([f.submit.disabled, f.pg.root.textContent.includes("One file's limit can't be above the limit for one message.")]).toEqual([true, true]);
    for (const bad of ["0", "501", "2.5", ""]) {
      await f.type(f.file, bad);
      expect([bad, f.submit.disabled, f.pg.root.textContent.includes("Must be a whole number from 1 to 500")]).toEqual([bad, true, true]);
    }
    fire(f.pg.root.querySelector("form")!, "submit"); await settle(6);
    expect(f.puts).toEqual([]);
  });

  it("\"Use the defaults\" is not shown when nothing is set", async () => {
    const plain = await fixture("en", {});
    expect(plain.button("Use the defaults")).toBeUndefined();
  });

  it("\"Use the defaults\" sends null for both", async () => {
    const f = await fixture("en", { upload_max_file_mb: 500, upload_max_total_mb: 500 });
    fire(f.button("Use the defaults"), "click");
    await until(() => f.puts.length === 1);
    expect(f.puts).toEqual([{ upload_max_file_mb: null, upload_max_total_mb: null }]);
  });

  it("after a save the page reads the Fleet again: the fields follow what it now says", async () => {
    const f = await fixture("en", { upload_max_file_mb: 500, upload_max_total_mb: 500 });
    const module = await import("/ui/js/settings-upload-limits.js");
    await f.pg.mount(h(module.UploadLimitsSetting, { web: {}, onSaved: () => {} })); await settle(6);
    expect([f.file.value, f.total.value, f.submit.disabled]).toEqual(["50", "100", true]);
  });

  it("a refused write says so", async () => {
    const f = await fixture("en", undefined, { refuse: true });
    await f.type(f.file, "80");
    fire(f.pg.root.querySelector("form")!, "submit");
    await until(() => f.pg.root.textContent.includes("The limits could not be saved. Reload and try again."));
    expect(f.saves()).toBe(0);
  });
});
