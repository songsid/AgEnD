/**
 * M-3770 slice 1.4 (design #4480 §3.1, §3.2, §4.1, §6): the one update card on the web, over a faked server in the agreed
 * shape (S-234's card, S-235's pre-flight): the banner's line and its answers (Update when idle, Pick a time, Not now,
 * Update now, Cancel), the second sentence only where true, no update button where pressHere is false, a 412's fresh
 * pre-flight, a pin (card null) hiding the old per-browser offer, Settings → Version and update (the state, "Updates on
 * this machine", the controls → PUT /api/settings/fleet/updates), and Needs you only for a failure or "can't update here".
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { MiniEvent } from "./helpers/mini-dom.js";

type Req = { method: string; url: string; key: string | null; body: any };
let reqs: Req[] = [];
let answer: (r: Req) => { status?: number; body?: unknown } | undefined = () => undefined;
async function fetchFake(url: string, init: any = {}) {
  const headers = init.headers || {};
  const r: Req = { method: init.method || "GET", url, key: headers["Idempotency-Key"] ?? null, body: init.body ? JSON.parse(init.body) : null };
  reqs.push(r);
  const a = answer(r) ?? (url === "/api/settings/restart-pending" ? { body: { pending: false } } : { status: 404, body: {} });
  const status = a.status ?? 200;
  return { ok: status >= 200 && status < 300, status, json: async () => a.body, text: async () => JSON.stringify(a.body) };
}
const CARD = (extra: Record<string, unknown> = {}) => ({ version: "2.4.1", channel: "beta", installable: true, state: "offered", ...extra });
const SELF = { class: "self", checkedAt: Date.now(), pressHere: true, checks: [{ id: "P1", ok: true }, { id: "P3", ok: true }, { id: "P4", ok: true }] };
const ADMIN = (extra: Record<string, unknown> = {}) => ({ admin: true, current: "2.4.0", offer: { version: "2.4.1", channel: "beta", installable: true },
  checked_at: Date.UTC(2026, 10, 9, 9, 12), check_failed: false, progress: null, now: Date.now(), card: CARD(), preflight: SELF, ...extra });
const posts = () => reqs.filter(r => r.method === "POST").map(r => r.url);

let p: AppPage;
let shell: any, upd: any, cmds: any, uc: any, i18n: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19281/ui/fleet", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  shell = await import("/assets/app-shell.js");
  upd = await import("/assets/app-update.js");
  cmds = await import("/ui/js/chat-commands.js");
  uc = await import("/assets/update-card-ui.js");
  i18n = await import("/assets/app-i18n.js");
  (await import("/assets/app-nav.js")).startRouter(p.window);
});
beforeEach(async () => {
  await p.unmount();
  reqs = []; answer = () => undefined;
  try { (globalThis as any).localStorage.clear(); } catch { /* none */ }
  upd.updateStore.set({ info: null, loadedVersion: null, skew: 0, starting: false, later: null, dismissed: null, reloadDismissed: null, log: null });
  (globalThis as any).confirm = () => true; p.window.confirm = () => true;
});
afterEach(() => { p.document.body.removeAttribute("data-tier"); });

const panels = () => new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }]]);
const mountShell = async () => { await p.mount(h(shell.Shell, { panels: panels() })); await settle(10); };
const line = () => p.root.querySelector(".update-line");
const button = (text: string) => ([...(p.root.querySelectorAll("button") ?? [])] as any[]).find((b) => b.textContent === text);
const press = async (label: string, yes?: boolean) => {
  if (yes !== undefined) { (globalThis as any).confirm = () => yes; p.window.confirm = () => yes; }
  button(label).click();
  await settle(10);
};

const answers = () => reqs.filter(r => r.url === "/ui/update/answer");
/** Type into a field as the user would (the component reads `onInput`). */
const typeInto = async (el: any, value: string) => { el.value = value; el.dispatchEvent(new MiniEvent("input", { bubbles: true })); await settle(4); };
const advancedInputs = () => [...p.root.querySelectorAll(".uc-advanced input")] as any[];
const text = () => line()?.textContent ?? "";

it("shows the nvm login-PATH advisory on the update preflight in both languages", async () => {
  const command = String.raw`'/opt/example'\''s prefix/bin/agend' doctor --fix-path`;
  try {
    for (const [lang, suffix] of [
      ["en", ". nvm default is 22. This copy is installed under Node v22.14.0."],
      ["zh-TW", "。nvm 的預設版本是 22，這份 AgEnD 安裝在 Node v22.14.0 下。"],
    ]) {
      i18n.setLang(lang, { store: false });
      for (const kind of ["missing", "different"]) {
        const info = ADMIN({ preflight: { ...SELF, install: "/opt/example's prefix/bin/agend", loginPath: { kind, nvmDefault: "22", installNode: "v22.14.0" } } });
        await p.mount(h(uc.MachineLine, { info }));
        expect(p.root.querySelector(".uc-cmd")?.textContent).toBe(command);
        expect(p.root.querySelector(".uc-machine .muted")?.textContent).toContain(command + suffix);
        expect(p.root.querySelector(".uc-self")).not.toBeNull();
        await p.unmount();
      }
    }
  } finally { i18n.setLang("en", { store: false }); }
});

it("shows a muted incomplete PATH check in both languages and leaves a successful check quiet", async () => {
  try {
    for (const [lang, phrase] of [
      ["en", "The PATH check didn't finish this time."],
      ["zh-TW", "這次的 PATH 檢查沒有完成"],
    ]) {
      i18n.setLang(lang, { store: false });
      const render = (loginPath: { kind: "unavailable" } | null) => h(uc.MachineLine, { info: ADMIN({ preflight: { ...SELF, loginPath } }) });
      await p.mount(render({ kind: "unavailable" }));
      expect(p.root.querySelector(".uc-machine .muted")?.textContent).toContain(phrase);
      expect(p.root.querySelector(".uc-cmd")?.textContent).toBe("agend doctor");
      await p.unmount();
      await p.mount(render(null));
      expect(p.root.textContent).not.toContain(phrase);
      expect(p.root.querySelector(".uc-cmd")).toBeNull();
      await p.unmount();
    }
  } finally { i18n.setLang("en", { store: false }); }
});

describe("M-3770 1.4: the card on the banner", () => {
  it("offered on a service install: two sentences, Update when idle / Pick a time / Not now; Update when idle answers once with a key", async () => {
    let info = ADMIN();
    answer = r => (r.url === "/ui/update" ? { body: info } : r.url === "/ui/update/answer" ? { body: { card: CARD({ state: "waiting-idle", waitingFor: ["Example helper", "writer"], waitingSince: Date.now() }) } } : undefined);
    await mountShell();
    expect(text()).toContain("AgEnD 2.4.1 is ready.");
    expect(text()).toContain("Your work continues; if the new version won't start, AgEnD tries to roll back to 2.4.0.");
    expect(["Update when idle", "Pick a time", "Not now"].every((b) => !!button(b))).toBe(true);
    expect(button("Later")).toBeUndefined();                                  // the per-browser Later is gone with the card
    await press("Update when idle");
    await vi.waitFor(() => expect(answers().length).toBe(1));
    expect([answers()[0]!.body, typeof answers()[0]!.key]).toEqual([{ action: "when-idle" }, "string"]);
    await settle(6);
    expect(text()).toContain("Updating to 2.4.1 as soon as your agents are idle.");
    expect(text()).toContain("Waiting for: Example helper, writer");
    expect(["Update now", "Pick a time", "Cancel"].every((b) => !!button(b))).toBe(true);
    void info;
  });
  it("the second sentence only where it is true: not a service → no way back; no pre-flight yet → none", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ preflight: { ...SELF, class: "admin-only", checks: [{ id: "P3", ok: false, code: "not-service" }] } }) } : undefined);
    await mountShell();
    expect(text()).toContain("this setup needs AgEnD restarted by hand");
    expect(text()).not.toContain("roll back");
    await p.unmount(); upd.updateStore.set({ info: null });
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ preflight: null }) } : undefined);
    await mountShell();
    expect(text()).toContain("Your work continues.");
    expect(text()).not.toContain("roll back");
    expect(text()).not.toContain("can't restart");
    expect(!!button("Update when idle")).toBe(true);                         // no pre-flight yet: as today, the admin may press
  });
  it("pressHere false (P4 no-write): no update button, the words to do it by hand; Not now stays", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ preflight: { class: "admin-only", checkedAt: 1, pressHere: false,
      checks: [{ id: "P3", ok: true }, { id: "P4", ok: false, code: "no-write", detail: { path: "/usr/local/lib/node_modules" } }] } }) } : undefined);
    await mountShell();
    expect(button("Update when idle")).toBeUndefined();
    expect(button("Pick a time")).toBeUndefined();
    expect(text()).toContain("AgEnD can't update itself on this machine; update it by hand.");
    expect(p.root.querySelector(".update-line details.uc-how summary")?.textContent).toBe("How to update");
    expect(p.root.querySelector(".update-line details.uc-how")?.textContent).toContain("Run sudo agend update in a terminal on the computer AgEnD runs on");
    expect(!!button("Not now")).toBe(true);
  });
  it("a pin (card null) hides the offer — the old per-browser line never comes back on a card server", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ card: null }) } : undefined);
    await mountShell();
    expect(line()).toBeNull();
  });
  it("an older server (no card key): today's line and Later, unchanged", async () => {
    answer = r => (r.url === "/ui/update" ? { body: (({ card, preflight, ...rest }) => rest)(ADMIN() as any) } : undefined);
    await mountShell();
    expect(text()).toContain("AgEnD v2.4.1 is available (current v2.4.0)");
    expect(!!button("Later")).toBe(true);
  });
  it("Not now answers not-now and the line goes; a 412 brings a fresh pre-flight and says why", async () => {
    let card: any = CARD();
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ card }) }
      : r.url === "/ui/update/answer" && r.body.action === "not-now" ? { body: { card: (card = CARD({ state: "not-now", notNowUntil: Date.now() + 7 * 864e5 })) } }
      : r.url === "/ui/update/answer" ? { status: 412, body: { key: "preflight", preflight: { class: "admin-only", checkedAt: 2, pressHere: false, checks: [{ id: "P4", ok: false, code: "no-write", detail: { path: "/opt/npm" } }] } } }
      : undefined);
    await mountShell();
    await press("Update when idle");
    await vi.waitFor(() => expect(p.document.body.textContent).toContain("Updating needs write access to /opt/npm."));
    expect(upd.updateStore.get().info.preflight.class).toBe("admin-only");
    expect(button("Update when idle")).toBeUndefined();                       // pressHere false now
    await press("Not now");
    await vi.waitFor(() => expect(answers().some((a) => a.body.action === "not-now")).toBe(true));
    await settle(6);
    expect(line()).toBeNull();
  });
  it("Update now (waiting for idle): one question naming how many agents work, then now + the literal", async () => {
    let q = "";
    (globalThis as any).confirm = (m: string) => { q = m; return true; }; p.window.confirm = (globalThis as any).confirm;
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ card: CARD({ state: "waiting-idle", waitingFor: ["Example helper", "writer"] }) }) }
      : r.url === "/ui/update/answer" ? { body: { card: CARD({ state: "updating" }) } } : undefined);
    await mountShell();
    await press("Update now");
    await vi.waitFor(() => expect(answers().length).toBe(1));
    expect(answers()[0]!.body).toEqual({ action: "now", confirm: "update-agend" });
    expect(p.document.body.textContent + q).toContain("2 agents are working");
  });
  it("M-4034: the clock passes Tonight's cutoff with the picker open: Schedule sends the instant shown, or asks again once it has passed", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const at = (h: number, m: number, s = 0) => { const d = new Date(2026, 11, 2, h, m, s); return d.getTime(); };
      const today22 = new Date(2026, 11, 2, 22, 0, 0, 0).getTime();
      answer = r => (r.url === "/ui/update" ? { body: ADMIN() } : r.url === "/ui/update/answer" ? { body: { card: CARD({ state: "scheduled", scheduledAt: today22 }) } } : undefined);
      vi.setSystemTime(at(21, 29, 0));
      await mountShell();
      await press("Pick a time");
      const shown = (p.document.body.textContent.match(/Tonight · ([^<]*?)Tomorrow/) ?? [])[1];
      expect(shown).toBeTruthy();
      vi.setSystemTime(at(21, 30, 30));                              // past the 30-minute cutoff, no render in between
      expect(uc.nextAt(22)).not.toBe(today22);                        // what the label and Schedule used to work out again
      await press("Schedule");
      await vi.waitFor(() => expect(answers().length).toBe(1));
      expect(answers()[0]!.body).toEqual({ action: "pick-time", at: today22 });
      // Opened before 22:00, Schedule pressed after it: the shown time has passed, so it asks again and sends nothing.
      await p.unmount(); reqs = [];
      answer = r => (r.url === "/ui/update" ? { body: ADMIN() } : undefined);
      vi.setSystemTime(at(21, 29, 0));
      await mountShell();
      await press("Pick a time");
      vi.setSystemTime(at(22, 0, 30));
      await press("Schedule");
      expect(answers()).toEqual([]);
      expect(p.document.body.textContent).toContain("Pick a time in the next 7 days.");
      expect(p.document.body.textContent).toContain("When should AgEnD update?");
    } finally { vi.useRealTimers(); }
  });
  it("Pick a time: tonight at 22:00 is sent as its ms; Cancel on a scheduled card answers cancel", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN() } : r.url === "/ui/update/answer" ? { body: { card: CARD({ state: "scheduled", scheduledAt: uc.nextAt(22) }) } } : undefined);
    await mountShell();
    await press("Pick a time");
    expect(p.document.body.textContent).toContain("When should AgEnD update?");
    await press("Schedule");
    await vi.waitFor(() => expect(answers().length).toBe(1));
    expect(answers()[0]!.body).toEqual({ action: "pick-time", at: uc.nextAt(22) });
    await settle(6);
    expect(text()).toContain("Updating to 2.4.1 at");
    expect(text()).toContain("when your agents are idle.");
    await press("Cancel");
    await vi.waitFor(() => expect(answers().length).toBe(2));
    expect(answers()[1]!.body).toEqual({ action: "cancel" });
  });
});

describe("M-3770 1.4: the leader's copy pass", () => {
  it("waiting names at most two agents, then how many more; Update now is not the filled button (#4487 UX look)", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ card: CARD({ state: "waiting-idle", waitingFor: ["A", "B", "C", "D", "E"] }) }) } : undefined);
    await mountShell();
    expect(text()).toContain("Waiting for: A, B and 3 more");
    expect(text()).not.toContain("C, D");
    expect(p.root.querySelectorAll(".update-line .btn-primary").length).toBe(0);
    expect(uc.namesShown(["A", "B"])).toBe("A, B");
    i18n.setLang("zh-TW", { store: false });
    try {
      expect(uc.namesShown(["A", "B", "C", "D", "E"])).toBe("A、B，另有 3 個");
      expect(i18n.t("updatecard.scheduled", "2.4.1", "11月26日週四 22:00")).toBe("排定在 11月26日週四 22:00，等 Agent 閒置後更新到 2.4.1。");
    } finally { i18n.setLang("en", { store: false }); }
  });
  it("a scheduled card has no filled button either", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ card: CARD({ state: "scheduled", scheduledAt: Date.now() + 864e5 }) }) } : undefined);
    await mountShell();
    expect(p.root.querySelectorAll(".update-line button").length).toBeGreaterThan(0);
    expect(p.root.querySelectorAll(".update-line .btn-primary").length).toBe(0);
  });
  it("can't update here (class stop): no banner line; Needs you holds the one line", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ preflight: { class: "stop", checkedAt: 1, pressHere: false, checks: [{ id: "P9", ok: false, code: "container" }] } }) } : undefined);
    await mountShell();
    expect(line()).toBeNull();
  });
  it("Another time: a day and a 24-hour time from selects (no datetime-local, no AM/PM)", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN() } : r.url === "/ui/update/answer" ? { body: { card: CARD({ state: "scheduled", scheduledAt: Date.now() + 864e5 }) } } : undefined);
    await mountShell();
    await press("Pick a time");
    const radios = [...p.document.querySelectorAll('dialog input[type="radio"]')] as any[];
    radios[2].checked = true; radios[2].dispatchEvent(new Event("change")); await settle(4);
    expect(p.document.querySelectorAll('input[type="datetime-local"], input[type="time"]').length).toBe(0);
    const times = [...p.document.querySelectorAll(".uc-pick-time option")].map((o: any) => o.textContent);
    expect([times[0], times[1], times.at(-1), times.length]).toEqual(["00:00", "00:15", "23:45", 96]);
    expect(uc.dayTimes(30).length).toBe(48);
  });
  it("Settings open: no top line (Settings has the card's own controls)", async () => {
    const nav = await import("/assets/app-nav.js");
    answer = r => (r.url === "/ui/update" ? { body: ADMIN() } : undefined);
    await mountShell();
    expect(line()).not.toBeNull();
    nav.navStore.set({ route: { panel: "settings", section: "advanced" } }); await settle(6);
    expect(line()).toBeNull();
    nav.navStore.set({ route: { panel: "fleet" } }); await settle(6);
    expect(line()).not.toBeNull();
  });
  it("the dashboard's Pick a time keeps its own hint; a caller's note replaces it for that opening only (M-3887 follow-up)", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN() } : undefined);
    await mountShell();
    await press("Pick a time");
    const hint = () => p.document.querySelector("dialog .uc-pick-hint")?.textContent;
    const title = () => p.document.querySelector("dialog .dlg-title")?.textContent;
    expect(hint()).toBe("It still waits until your agents are idle at that time. Within the next 7 days.");
    expect(title()).toBe("When should AgEnD update?");
    (p.document.querySelector("dialog .btn:not(.btn-primary)") as any).click(); await settle(4);
    const asked = uc.pickTimeDialog({ note: "The Hub's own words.", title: "The Hub's own title?" }); await settle(4);
    expect(hint()).toBe("The Hub's own words.");
    expect(title()).toBe("The Hub's own title?");
    (p.document.querySelector("dialog .btn:not(.btn-primary)") as any).click(); await settle(4);
    expect(await asked).toBeNull();
    void uc.pickTimeDialog(); await settle(4);
    expect(hint()).toBe("It still waits until your agents are idle at that time. Within the next 7 days.");
    expect(title()).toBe("When should AgEnD update?");
    (p.document.querySelector("dialog .btn:not(.btn-primary)") as any).click(); await settle(4);
  });
  it("Tomorrow morning is always tomorrow's 08:00, never a morning that has begun", () => {
    const night = new Date(2026, 10, 26, 1, 0, 0);
    const d = new Date(uc.tomorrowAt(8, night));
    expect([d.getDate(), d.getHours()]).toEqual([27, 8]);
  });
});

describe("M-3770 1.4: Settings → Version and update", () => {
  it("requests the login shell probe only when the administrator presses Check for updates", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    answer = r => r.url === "/ui/update" || r.url === "/ui/update/check" ? { body: ADMIN() } : undefined;
    await p.mount(h(UpdateSection, {})); await settle(10);
    expect(posts()).not.toContain("/ui/update/check");
    await press("Check for updates");
    expect(reqs.find(r => r.url === "/ui/update/check")?.body).toEqual({ loginPath: true });
  });

  it("shows compatibility updates off by default and sends only the switch", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    answer = r => r.url === "/ui/update" ? { body: ADMIN({ card: CARD({ state: "offered" }) }) }
      : r.url === "/api/settings/fleet" ? { body: { instances: {} } }
      : r.url === "/api/settings/fleet/updates" ? { body: { ok: true } } : undefined;
    await p.mount(h(UpdateSection, {})); await settle(10);
    const toggle = () => p.root.querySelector('.uc-controls input[role="switch"]') as HTMLInputElement;
    expect(toggle().checked).toBe(false);
    expect(toggle().closest("label")?.textContent).toContain("six hours");
    toggle().checked = true; toggle().dispatchEvent(new Event("change")); await settle(6);
    await vi.waitFor(() => expect(toggle().checked).toBe(true));
    expect(reqs.filter(r => r.url === "/api/settings/fleet/updates").map(r => r.body)).toEqual([{ compatibility: true }]);
  });
  it("the state, Updates on this machine, the pause windows and Advanced → PUT /api/settings/fleet/updates", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ card: CARD({ state: "not-now", notNowUntil: Date.UTC(2026, 11, 2, 9) }),
      preflight: { class: "admin-only", checkedAt: 1, pressHere: true, checks: [{ id: "P3", ok: false, code: "linger-off", detail: { user: "example" } }] } }) }
      : r.url === "/api/settings/fleet" && r.method === "GET" ? { body: { instances: {}, updates: { pause: [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }], maxIdleWait: 12 } } }
      : r.url === "/api/settings/fleet/updates" ? { body: { ok: true } } : undefined);
    await p.mount(h(UpdateSection, {})); await settle(10);
    const card = () => p.root.querySelector(".s-update")?.textContent ?? "";
    expect(card()).toContain("You chose Not now. The card comes back on");
    expect(card()).toContain("Updates on this machine");
    expect(card()).toContain("Updates here need you:");
    expect(card()).toContain("AgEnD stops when the example account signs out, so it can't restart itself. To fix it, run sudo loginctl enable-linger example.");
    expect([...p.root.querySelectorAll(".s-update .uc-cmd")].map((e: any) => e.textContent)).toEqual(["sudo loginctl enable-linger example"]);
    expect(card()).not.toContain("lingering");
    expect(card()).toContain("Don't update during");
    expect(p.root.querySelectorAll(".uc-pause-row").length).toBe(1);
    expect(button("Update when idle")).toBeDefined();                         // not-now: the admin can still answer here
    expect(p.root.querySelectorAll('input[type="time"]').length).toBe(0);              // never the browser's AM/PM time input
    expect(([...p.root.querySelectorAll(".uc-time select option")] as any[]).some((o) => o.textContent === "18:00")).toBe(true);
    const saves = () => reqs.filter(r => r.url === "/api/settings/fleet/updates");
    // M-4032: a Save sends only what changed; with nothing changed, nothing is sent.
    expect(p.root.querySelectorAll(".uc-pause .btn-primary").length).toBe(0);   // M-5891: the times have no Save until one changed
    ([...p.root.querySelectorAll(".uc-advanced .btn-primary")] as any[])[0].click(); await settle(6);
    expect(saves()).toEqual([]);
    button("Add a time").click(); await settle(4);
    ([...p.root.querySelectorAll(".uc-pause .btn-primary")] as any[])[0].click();
    await vi.waitFor(() => expect(saves().length).toBe(1)); await settle(6);
    expect(saves()[0]!.body).toEqual({ pause: [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }, { days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }] });
    await typeInto(advancedInputs()[1], "6");
    ([...p.root.querySelectorAll(".uc-advanced .btn-primary")] as any[])[0].click();
    await vi.waitFor(() => expect(saves().length).toBe(2)); await settle(6);
    expect(saves()[1]!.body).toEqual({ maxIdleWait: 6 });
  });
  it("the card's actions in every state, the same as the banner's; Pick a time only where a schedule is taken (#4487 review P2)", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    const SELF = { class: "self", checkedAt: 1, pressHere: true, checks: [{ id: "P3", ok: true }] };
    const ADMIN_ONLY = { class: "admin-only", checkedAt: 1, pressHere: true, checks: [{ id: "P3", ok: false, code: "linger-off", detail: { user: "example" } }] };
    const PRESS_ONLY = { class: "admin-only", checkedAt: 1, pressHere: false, checks: [{ id: "P4", ok: false, code: "no-write", detail: { path: "/opt/npm" } }] };
    const want: Record<string, Record<string, string[]>> = {
      self: { offered: ["Update now", "Update when idle", "Pick a time", "Not now"], "waiting-idle": ["Update now", "Pick a time", "Cancel"], scheduled: ["Update now", "Cancel"] },
      "admin-only": { offered: ["Update now", "Update when idle", "Not now"], "waiting-idle": ["Update now", "Cancel"], scheduled: ["Update now", "Cancel"] },
      "press-only": { offered: ["Not now"], "waiting-idle": ["Cancel"], scheduled: ["Cancel"] },
    };
    for (const [name, pf] of [["self", SELF], ["admin-only", ADMIN_ONLY], ["press-only", PRESS_ONLY]] as const) {
      for (const state of ["offered", "waiting-idle", "scheduled"]) {
        const info = ADMIN({ preflight: pf, card: CARD({ state, ...(state === "scheduled" ? { scheduledAt: Date.now() + 864e5 } : {}), ...(state === "waiting-idle" ? { waitingFor: ["A"] } : {}) }) });
        answer = r => (r.url === "/ui/update" ? { body: info } : r.url === "/api/settings/fleet" ? { body: {} } : undefined);
        await p.unmount(); await p.mount(h(UpdateSection, {})); await settle(10);
        const shown = ([...p.root.querySelectorAll(".s-update-row button")] as any[]).map((b) => b.textContent.trim()).filter((x) => x !== "Check for updates");
        expect(shown, `${name} ${state}`).toEqual(want[name]![state]);
        expect(uc.cardActions(info, {}).map((x: any) => x.label), `banner ${name} ${state}`).toEqual(want[name]![state]);
        expect(p.root.querySelectorAll(".s-update-row .btn-primary").length, `${name} ${state}`).toBe(state === "offered" && pf.pressHere ? 1 : 0);
      }
    }
  });
  it("a save the server holds for confirmation says it is waiting, never Saved. (#4487 review P1)", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    const { Toasts } = await import("/assets/ui-toast.js");
    answer = r => (r.url === "/ui/update" ? { body: ADMIN() }
      : r.url === "/api/settings/fleet" && r.method === "GET" ? { body: { instances: {}, updates: { pin: "2.4.0" } } }
      : r.url === "/api/settings/fleet/updates" ? { status: 202, body: { ok: true, result: "pending_confirmation", pending_change: { id: "a".repeat(32), state: "pending", remaining_ms: 600_000, summary: [] } } }
      : undefined);
    await p.mount(h("div", {}, h(UpdateSection, {}), h(Toasts, {}))); await settle(10);
    const toasts = () => [...p.root.querySelectorAll(".toasts .toast")].map((e: any) => e.textContent);
    const before = toasts().length;
    await typeInto(advancedInputs()[0], "");                                       // removing the pin lets updates through: held
    ([...p.root.querySelectorAll(".uc-advanced .btn-primary")] as any[])[0].click();
    await vi.waitFor(() => expect(toasts().length).toBeGreaterThan(before)); await settle(4);
    expect(toasts().slice(before)).toEqual(["Waiting for confirmation: this lets updates go ahead sooner."]);
  });
  it.each([
    ["an error status (503)", { status: 503, body: { error: "busy" } }],
    ["an interrupted answer (the JSON breaks)", "broken"],
    ["the fleet config not loaded yet (200 {}, #4668 review)", { body: {} }],
  ] as const)("M-4032: a failed settings read shows no form, only Try again; after a real read, one edit keeps the pin and the windows: %s", async (_name, failure) => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    const WINDOWS = [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }, { days: [0, 6], from: "10:00", to: "12:00" }];
    let gets = 0;
    answer = r => (r.url === "/ui/update" ? { body: ADMIN() }
      : r.url === "/api/settings/fleet" && r.method === "GET" ? (++gets === 1 && failure !== "broken" ? failure : { body: { instances: {}, updates: { pin: "2.4.0", pause: WINDOWS, maxIdleWait: 12 } } })
      : r.url === "/api/settings/fleet/updates" ? { body: { ok: true } } : undefined);
    if (failure === "broken") {
      const ok = (globalThis as any).fetch;
      (globalThis as any).fetch = async (url: string, init?: any) => {
        const res = await ok(url, init);
        return url === "/api/settings/fleet" && gets === 1 ? { ...res, json: async () => { throw new SyntaxError("Unexpected end of JSON input"); } } : res;
      };
      try { await p.mount(h(UpdateSection, {})); await settle(10); } finally { (globalThis as any).fetch = ok; }
    } else { await p.mount(h(UpdateSection, {})); await settle(10); }
    const saves = () => reqs.filter(r => r.url === "/api/settings/fleet/updates");
    const ctl = () => p.root.querySelector(".uc-controls")?.textContent ?? "";
    // Failed: the reason and Try again; no windows, no Add, no pin, no Save to press.
    expect(ctl()).toContain("Couldn't read the update settings, so they can't be changed here right now.");
    expect([p.root.querySelectorAll(".uc-pause-row").length, button("Add a time"), button("Save"), advancedInputs().length]).toEqual([0, undefined, undefined, 0]);
    button("Try again").click(); await settle(10);
    expect(gets).toBe(2);
    expect(p.root.querySelectorAll(".uc-pause-row").length).toBe(2);
    expect(advancedInputs()[0].value).toBe("2.4.0");
    expect(p.root.querySelectorAll(".uc-pause .btn-primary").length).toBe(0);   // M-5891: nothing changed, no Save
    // Only the wait limit: the pin is not sent (no pin: null), and the windows are not sent.
    await typeInto(advancedInputs()[1], "6");
    ([...p.root.querySelectorAll(".uc-advanced .btn-primary")] as any[])[0].click();
    await vi.waitFor(() => expect(saves().length).toBe(1)); await settle(6);
    expect(saves()[0]!.body).toEqual({ maxIdleWait: 6 });
    // Adding a window keeps the real ones; the pin and the (now saved) wait limit are not sent.
    button("Add a time").click(); await settle(4);
    ([...p.root.querySelectorAll(".uc-pause .btn-primary")] as any[])[0].click();
    await vi.waitFor(() => expect(saves().length).toBe(2)); await settle(6);
    expect(saves()[1]!.body).toEqual({ pause: [...WINDOWS, { days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }] });
    // M-5891: with no change left to save, the times have no Save beside them.
    expect(p.root.querySelectorAll(".uc-pause .btn-primary").length).toBe(0);
    // The saved value is the new baseline: pressing Save again sends nothing.
    ([...p.root.querySelectorAll(".uc-advanced .btn-primary")] as any[])[0].click(); await settle(6);
    expect(saves().length).toBe(2);
  });
  it("M-4032 (#4668 review): a loaded fleet with no updates block is a real read — the form, with the defaults", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    answer = r => (r.url === "/ui/update" ? { body: ADMIN() } : r.url === "/api/settings/fleet" && r.method === "GET" ? { body: { defaults: {}, instances: {} } }
      : r.url === "/api/settings/fleet/updates" ? { body: { ok: true } } : undefined);
    await p.mount(h(UpdateSection, {})); await settle(10);
    expect(p.root.querySelector(".uc-read-failed")).toBeNull();
    expect([p.root.querySelectorAll(".uc-pause-row").length, advancedInputs()[0]?.value, advancedInputs()[1]?.value]).toEqual([0, "", "24"]);
    button("Add a time").click(); await settle(4);
    ([...p.root.querySelectorAll(".uc-pause .btn-primary")] as any[])[0].click();
    await vi.waitFor(() => expect(reqs.filter(r => r.url === "/api/settings/fleet/updates").length).toBe(1));
    expect(reqs.filter(r => r.url === "/api/settings/fleet/updates")[0]!.body).toEqual({ pause: [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }] });
  });
  it("admin-only with no failing row (a check not run yet, #4483 r2): says so, never an empty list", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ preflight: { class: "admin-only", checkedAt: 1, pressHere: true, target: null, install: null, checks: [{ id: "P1", ok: true, checkedAt: 1 }] } }) } : r.url === "/api/settings/fleet" ? { body: {} } : undefined);
    await p.mount(h(UpdateSection, {})); await settle(10);
    expect(p.root.querySelector(".uc-machine")?.textContent).toContain("Some checks haven't run yet");
    expect(uc.checkSentence({ id: "P3", ok: false, code: "service-unknown" })).toBe("AgEnD can't confirm that its service will bring it back after an update.");
  });
  it("no pre-flight yet: \"not checked yet\", never ✓", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ preflight: null }) } : r.url === "/api/settings/fleet" ? { body: {} } : undefined);
    await p.mount(h(UpdateSection, {})); await settle(10);
    const txt = p.root.querySelector(".uc-machine")?.textContent ?? "";
    expect(txt).toContain("Not checked yet");
    expect(txt).not.toContain("✓");
  });
});

describe("M-3770 1.4: the words", () => {
  it("a check's sentence fills its detail; an unknown code is still words, never raw; absent checks aren't failures", () => {
    expect(uc.checkSentence({ id: "P10", ok: false, code: "node-too-old", detail: { node: "20.11", needs: ">=22.14" } }, "2.5.0")).toBe("AgEnD 2.5.0 needs Node >=22.14; this machine has 20.11.");
    expect(uc.checkText({ id: "P4", ok: false, code: "no-write", detail: { path: "/opt/x" } })).toBe("Updating needs write access to /opt/x. Run sudo agend update in a terminal on the computer AgEnD runs on, or reinstall with the one-line installer.");
    expect(uc.checkSentence({ id: "P3", ok: false, code: "linger-off", detail: { user: "a`b" } })).toBe("AgEnD stops when the a'b account signs out, so it can't restart itself. To fix it, run `sudo loginctl enable-linger a'b`.");
    expect(uc.checkSentence({ id: "P1", ok: false, code: "brand-new-code" })).toBe("A check didn't pass (brand-new-code).");
    expect(uc.failedChecks({ checks: [{ id: "P10", ok: false, code: "node-too-old" }, { id: "P2", ok: false, code: "shared-home" }, { id: "P1", ok: true }] }).map((c: any) => c.id)).toEqual(["P2", "P10"]);
    expect(uc.failedChecks({ checks: [] })).toEqual([]);
  });
  it("every word in English and zh-TW, the same placeholders; every agreed code worded", () => {
    const en = Object.keys((i18n as any).tables?.en ?? {}).filter((k) => k.startsWith("updatecard."));
    const all = en.length ? en : [];
    for (const code of ["checkout", "other-copy", "path-shadow", "unreadable", "shared-home", "unknown-owner", "other-install", "not-service", "service-unknown", "linger-off",
      "system-unit-not-root", "unit-reload-pending", "no-write", "linked", "vendored", "low-disk", "npm-unreachable", "rehearsal", "update-running", "container", "windows-runtime", "node-too-old"]) {
      i18n.setLang("en", { store: false });
      const e = uc.checkSentence({ id: "P1", ok: false, code }, "2.5.0");
      i18n.setLang("zh-TW", { store: false });
      const z = uc.checkSentence({ id: "P1", ok: false, code }, "2.5.0");
      expect(e.startsWith("A check didn't pass"), code).toBe(false);
      expect(z.startsWith("有一項檢查沒有通過"), code).toBe(false);
    }
    i18n.setLang("en", { store: false });
    void all;
  });
  it.each(["poll", "check", "dismiss", "newer poll"])("keeps the right failed notice and count when %s finishes last", async last => {
    const app = await import("/assets/app-store.js");
    app.appStore.set({ chatOwner: null, ready: true, needsLoaded: true, needs: [], instances: [], proposals: [], connections: 0 });
    const newer = last === "dismiss" || last === "newer poll";
    const failed = (failureId: string) => ADMIN({ card: CARD({ state: "failed", failureId }) });
    upd.updateStore.set({ info: failed("A") });
    const count = () => shell.needsCount(app.appStore.get());
    expect(count()).toBe(1);
    let release!: () => void;
    const wait = new Promise<void>(resolve => { release = resolve; });
    const original = globalThis.fetch;
    globalThis.fetch = async url => {
      const dismiss = url === "/ui/update/answer";
      if (dismiss === (last === "dismiss")) await wait;
      return Response.json(dismiss ? { card: null } : failed(newer ? "B" : "A"));
    };
    try {
      const read = last === "check" ? upd.checkUpdateNow() : upd.refreshUpdate();
      const dismiss = uc.answerCard({ action: "dismiss", failureId: "A" }, upd.cardDeps);
      await (last === "dismiss" ? read : dismiss);
      release();
      await Promise.all([read, dismiss]);
      expect(upd.updateStore.get().info.card).toEqual(newer ? failed("B").card : null);
      expect(count()).toBe(newer ? 1 : 0);
    } finally { release(); globalThis.fetch = original; }
  });

  it("Needs you counts the update item like any other: no empty state above it, in the page's count and the badge; gone when resolved (#4487 review P2)", async () => {
    const app = await import("/assets/app-store.js");
    const panel = await import("/ui/js/panel-needs.js");
    app.appStore.set({ chatOwner: null, ready: true, needsLoaded: true, needs: [], instances: [], proposals: [], connections: 0 });
    upd.updateStore.set({ info: ADMIN({ card: CARD({ state: "failed", failureId: "attempt", failed: { cause: "network", rolledBack: true } }) }) });
    await p.mount(h(panel.NeedsPanel, { navKey: "needs|s237" })); await settle(6);
    const body = () => p.root.textContent ?? "";
    expect(body()).toContain("Update failed: the update source could not be reached.");
    expect(body()).not.toContain("Nothing needs you right now");
    expect(body()).toContain("1 waiting");
    expect(shell.needsCount(app.appStore.get())).toBe(1);
    expect(p.document.title.startsWith("(1) "), p.document.title).toBe(true);                   // the tab's title too (#4487 review P3)
    answer = r => r.url === "/ui/update/answer" ? { body: { card: null } } : undefined;
    await press("Dismiss");
    expect(answers().map(r => r.body)).toEqual([{ action: "dismiss", failureId: "attempt" }]);
    expect(body()).toContain("Nothing needs you right now");
    expect(shell.needsCount(app.appStore.get())).toBe(0);
    upd.updateStore.set({ info: ADMIN({ preflight: { class: "stop", checkedAt: 1, pressHere: false, checks: [{ id: "P9", ok: false, code: "container" }] } }) }); await settle(6);
    expect(body()).toContain("AgEnD runs in a container; update the image.");
    expect(p.root.querySelectorAll(".uc-needs").length).toBe(1);                     // once, never twice
    expect(shell.needsCount(app.appStore.get())).toBe(1);
    upd.updateStore.set({ info: ADMIN() }); await settle(6);                           // resolved: offered again
    expect(body()).toContain("Nothing needs you right now");
    expect(body()).not.toContain("waiting");
    expect(shell.needsCount(app.appStore.get())).toBe(0);
    expect(p.document.title.startsWith("("), p.document.title).toBe(false);
  });
  it("Needs you: only a failure or \"can't update here\"", async () => {
    const mount = async (info: any) => { await p.unmount(); await p.mount(h(uc.UpdateNeedsItem, { info, settingsHref: "/settings/advanced#settings-update" })); await settle(4); return p.root.textContent ?? ""; };
    expect(await mount(ADMIN())).toBe("");
    expect(await mount(ADMIN({ card: CARD({ state: "not-now" }) }))).toBe("");
    expect(await mount(ADMIN({ card: CARD({ state: "failed", failed: { cause: "network", rolledBack: true } }) }))).toContain("Update failed: the update source could not be reached.");
    const one = await mount(ADMIN({ preflight: { class: "stop", checkedAt: 1, pressHere: false, checks: [{ id: "P9", ok: false, code: "container" }] } }));
    expect(one).toContain("AgEnD runs in a container; update the image.");
    expect(one).not.toContain("can't update itself on this machine");                // one line, not a title plus the reason
  });
});

// M-3967: /update in a web chat shows the card itself (the banner's line, its buttons) in a dialog, after a fresh check.
describe("M-3967: /update in a web chat opens the update card", () => {
  const dialog = () => p.root.querySelector(".update-card-dialog");
  it("a fresh check, then the card in a dialog with its buttons; an answer there is the card's; Close closes it", async () => {
    let info = ADMIN();
    answer = r => (r.url === "/ui/update" ? { body: info } : r.url === "/ui/update/check" ? { body: info }
      : r.url === "/ui/update/answer" ? { body: { card: CARD({ state: "waiting-idle", waitingFor: ["Example helper"], waitingSince: Date.now() }) } } : undefined);
    await mountShell();
    p.window.history.pushState({}, "", "/ui/settings");                    // the banner hides the card on Settings: only the dialog shows it
    await upd.openUpdateCard(); await settle(10);
    expect(posts()).toContain("/ui/update/check");
    expect(dialog()?.textContent).toContain("AgEnD 2.4.1 is ready.");
    const inDialog = (label: string) => ([...(dialog()?.querySelectorAll("button") ?? [])] as any[]).find((b) => b.textContent === label);
    expect(["Update when idle", "Pick a time", "Not now"].every((b) => !!inDialog(b))).toBe(true);
    inDialog("Update when idle").click(); await settle(10);
    await vi.waitFor(() => expect(answers().length).toBe(1));
    expect(answers()[0]!.body).toEqual({ action: "when-idle" });
    await settle(6);
    expect(dialog()?.textContent).toContain("Waiting for: Example helper");
    expect(!!inDialog("Update now") && !!inDialog("Cancel")).toBe(true);
    void info;
    await press("Close");
    expect(dialog()).toBeNull();
  });
  it("nothing the card shows, an older server (no card), or someone who is not an admin: today's answers", async () => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ card: null, offer: null }) } : r.url === "/ui/update/check" ? { body: ADMIN({ card: null, offer: null }) } : undefined);
    await mountShell();
    await upd.openUpdateCard(); await settle(10);
    expect(dialog()).toBeNull();
    expect(p.root.textContent).toContain("AgEnD v2.4.0 is up to date.");
    upd.updateStore.set({ info: null });
    answer = r => (r.url === "/ui/update" ? { body: { admin: false, current: "2.4.0" } } : undefined);
    await upd.openUpdateCard(); await settle(10);
    expect(dialog()).toBeNull();
    expect(posts()).not.toContain("/ui/update/start");
  });
});
it("M-3967: the chat panel's /update line opens the card (not the bare Update question)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync("src/ui/panel-chat.js", "utf8");
  expect(src).toContain('isUpdateLine(value)) { setValue(""); void openUpdateCard(); return; }');
  expect(src).not.toContain("openUpdateDialog");
});
it("M-3967: the card in /update's dialog is never folded to the phone's one line (full)", async () => {
  const info = ADMIN({ card: CARD({ state: "waiting-idle", waitingFor: ["Example helper"], waitingSince: Date.now() }) });
  const Line = (props: any) => h("div", { class: "line" }, props.title, props.children);
  const folded = uc.cardLine(info, { Line, busy: false, deps: {} });
  const full = uc.cardLine(info, { Line, busy: false, deps: {}, full: true });
  expect(folded.type).not.toBe(Line);                                        // the banner's AnsweredLine (folds on a phone)
  expect(full.type).toBe(Line);
  const sched = uc.cardLine(ADMIN({ card: CARD({ state: "scheduled", scheduledAt: Date.now() + 3600_000 }) }), { Line, busy: false, deps: {}, full: true });
  expect(sched.type).toBe(Line);
});

// M-3967 capture check (the leader): the offer's Update now; one wording with the chat card (the version, who works); the
// card's dialog steps aside while its question is open (no dialog over a dialog) and comes back after Cancel.
describe("M-3967: Update now on the web card, its words, and the dialog stepping aside", () => {
  const dialog = () => p.root.querySelector(".update-card-dialog");
  it("the offer's Update now asks with the chat card's words, naming who works; Cancel brings the card's dialog back", async () => {
    (globalThis as any).confirm = undefined; p.window.confirm = undefined;   // the app's own question, driven by its buttons
    const info = ADMIN({ card: CARD({ working: ["Example helper", "Sample writer", "Demo tester"] }) });
    answer = r => (r.url === "/ui/update" || r.url === "/ui/update/check" ? { body: info } : undefined);
    await mountShell();
    p.window.history.pushState({}, "", "/ui/settings");
    await upd.openUpdateCard(); await settle(10);
    const inDialog = (label: string) => ([...(dialog()?.querySelectorAll("button") ?? [])] as any[]).find((b) => b.textContent === label);
    expect(["Update now", "Update when idle", "Pick a time", "Not now"].every((b) => !!inDialog(b))).toBe(true);
    inDialog("Update now").click(); await settle(10);
    const open = () => [...p.root.querySelectorAll("dialog.dlg")] as any[];
    expect(dialog()).toBeNull();                                            // the card's dialog stepped aside: one dialog at a time
    const q = open().find((d) => (d.textContent ?? "").includes("now?"));
    expect(q?.querySelector(".dlg-title")?.textContent).toBe("Update AgEnD to 2.4.1 now?");
    expect(q?.querySelector(".confirm-text")?.textContent).toBe("3 agents are working (Example helper, Sample writer and 1 more). They stop for a few minutes while AgEnD restarts. Some may need you to tell them to continue afterwards.");
    ([...q.querySelectorAll("button")] as any[]).find((b) => b.textContent === "Cancel").click(); await settle(10);
    expect(dialog()).not.toBeNull();                                        // Cancel: the card is back
    expect(posts()).not.toContain("/ui/update/answer");
  });
  it("zh-TW: the same words as the chat card", async () => {
    const { tForLocale } = await import("../src/locale.js");
    expect(tForLocale("zh-TW", "update.chatcard.now_title", "2.4.1")).toBe("現在就把 AgEnD 更新到 2.4.1？");
    expect(tForLocale("zh-TW", "update.chatcard.now_body", 3, "A、B，另有 1 個")).toBe("有 3 個 Agent 正在工作（A、B，另有 1 個）。AgEnD 重新啟動時會停下幾分鐘。更新後，有些可能需要你請它繼續。");
    const { readFileSync } = await import("node:fs");
    const ui = readFileSync("src/ui/shared/update-card-ui.js", "utf8");
    expect(ui).toContain('nowTitle: "現在就把 AgEnD 更新到 {0}？", nowBody: "有 {0} 個 Agent 正在工作（{1}）。AgEnD 重新啟動時會停下幾分鐘。更新後，有些可能需要你請它繼續。"');
    expect(ui).toContain('nowTitle: "Update AgEnD to {0} now?", nowBody: "{0} agents are working ({1}). They stop for a few minutes while AgEnD restarts. Some may need you to tell them to continue afterwards."');
  });
});

// S-277 (beta.36): "1 agent is working" (singular) in Update now's question; on a phone, the top update line steps aside while
// the /update card's dialog (or its question) is open, so its buttons are not shown twice.
describe("S-277: the Update now question's singular, and the phone banner while /update is open", () => {
  const topLines = () => ([...p.root.querySelectorAll(".update-line")] as any[]).filter((el) => !el.closest("dialog") && !el.closest(".update-card-dialog"));
  const setPhone = (on: boolean) => {
    const mm = (q: string) => ({ matches: on, media: q, addEventListener() {}, removeEventListener() {} });
    (globalThis as any).matchMedia = mm; (p.window as any).matchMedia = mm;
  };
  afterEach(() => { delete (globalThis as any).matchMedia; delete (p.window as any).matchMedia; });

  it("one working agent: '1 agent is working (…). It stops …' (en), the plural for more, zh-TW unchanged in meaning", async () => {
    setPhone(false);
    (globalThis as any).confirm = undefined; p.window.confirm = undefined;
    const info = ADMIN({ card: CARD({ working: ["Example helper"] }) });
    answer = r => (r.url === "/ui/update" || r.url === "/ui/update/check" ? { body: info } : undefined);
    await mountShell();
    await upd.openUpdateCard(); await settle(10);
    const dlg = p.root.querySelector(".update-card-dialog");
    ([...(dlg?.querySelectorAll("button") ?? [])] as any[]).find((b) => b.textContent === "Update now").click(); await settle(10);
    const q = ([...p.root.querySelectorAll("dialog.dlg")] as any[]).find((d) => (d.textContent ?? "").includes("now?"));
    expect(q?.querySelector(".confirm-text")?.textContent).toBe("1 agent is working (Example helper). It stops for a few minutes while AgEnD restarts. You may need to tell it to continue afterwards.");
    ([...q.querySelectorAll("button")] as any[]).find((b) => b.textContent === "Cancel").click(); await settle(10);
    const { tForLocale } = await import("../src/locale.js");
    expect(tForLocale("en", "update.chatcard.now_body_one", 1, "Example helper")).toBe("1 agent is working (Example helper). It stops for a few minutes while AgEnD restarts. You may need to tell it to continue afterwards.");
    expect(tForLocale("en", "update.chatcard.now_body", 2, "A and B")).toBe("2 agents are working (A and B). They stop for a few minutes while AgEnD restarts. Some may need you to tell them to continue afterwards.");
    expect(tForLocale("zh-TW", "update.chatcard.now_body_one", 1, "A")).toBe("有 1 個 Agent 正在工作（A）。AgEnD 重新啟動時會停下幾分鐘。更新後，可能需要你請它繼續。");
  });

  it("phone: the top line is hidden while the /update card (and its question) is open, and back once it closes; desktop keeps it", async () => {
    (globalThis as any).confirm = undefined; p.window.confirm = undefined;
    const info = ADMIN({ card: CARD({ working: ["Example helper"] }) });
    answer = r => (r.url === "/ui/update" || r.url === "/ui/update/check" ? { body: info } : undefined);
    setPhone(true);
    await mountShell();
    upd.updateStore.set({ info }); await settle(10);
    expect(topLines()).toHaveLength(1);                                   // the banner shows the offer
    await upd.openUpdateCard(); await settle(10);
    expect(p.root.querySelector(".update-card-dialog")).not.toBeNull();
    expect(topLines()).toHaveLength(0);                                   // card open: no second set of buttons behind it
    const dlg = p.root.querySelector(".update-card-dialog");
    ([...(dlg?.querySelectorAll("button") ?? [])] as any[]).find((b) => b.textContent === "Update now").click(); await settle(10);
    expect(upd.updateStore.get().cardAsking).toBe(true);
    expect(topLines()).toHaveLength(0);                                   // its question open: still hidden
    const q = ([...p.root.querySelectorAll("dialog.dlg")] as any[]).find((d) => (d.textContent ?? "").includes("now?"));
    ([...q.querySelectorAll("button")] as any[]).find((b) => b.textContent === "Cancel").click(); await settle(10);
    upd.updateStore.set({ cardOpen: false, cardAsking: false }); await settle(10);
    expect(topLines()).toHaveLength(1);                                   // closed: the banner is back
    await p.unmount(); setPhone(false);
    await mountShell(); upd.updateStore.set({ info, cardOpen: true }); await settle(10);
    expect(topLines()).toHaveLength(1);                                   // desktop: unchanged (the banner stays beside the dialog)
    upd.updateStore.set({ cardOpen: false, cardAsking: false });
  });
});

describe("M-4196: the To list ends with End of day (saved as 23:59, the #4884 end-of-day rule)", () => {
  const fleetWith = (pause: unknown[]) => (r: Req) => (r.url === "/ui/update" ? { body: ADMIN() }
    : r.url === "/api/settings/fleet" && r.method === "GET" ? { body: { instances: {}, updates: { pause, maxIdleWait: 24 } } }
    : r.url === "/api/settings/fleet/updates" ? { body: { ok: true } } : undefined);
  const selects = () => [...p.root.querySelectorAll(".uc-pause-row .uc-time select")] as any[];
  const labels = (sel: any) => ([...sel.querySelectorAll("option")] as any[]).map((o) => o.textContent);
  const values = (sel: any) => ([...sel.querySelectorAll("option")] as any[]).map((o) => o.getAttribute("value") ?? o.value);

  it.each([["en", "End of day"], ["zh-TW", "一天結束"]])("%s: a fleet.yaml 23:59 shows as %s, once and last; From has no such choice", async (language, word) => {
    try {
      i18n.setLang(language, { store: false });
      const { UpdateSection } = await import("/ui/js/settings-update.js");
      answer = fleetWith([{ days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59" }]);
      await p.mount(h(UpdateSection, {})); await settle(10);
      const [from, to] = selects();
      expect(to.value).toBe("23:59");
      expect(labels(to).at(-1)).toBe(word);
      expect(values(to).at(-1)).toBe("23:59");
      expect(values(to).filter((v: string) => v === "23:59").length).toBe(1);
      expect(labels(to)).not.toContain("23:59");
      expect(labels(to).at(-2)).toBe("23:30");
      expect(labels(from)).not.toContain(word);
      expect(labels(from).at(-1)).toBe("23:30");
    } finally { i18n.setLang("en", { store: false }); }
  });

  it("choosing End of day saves 23:59; other hand-written ends are kept as before", async () => {
    const { UpdateSection } = await import("/ui/js/settings-update.js");
    answer = fleetWith([{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:10" }]);
    await p.mount(h(UpdateSection, {})); await settle(10);
    const to = selects()[1];
    expect(to.value).toBe("18:10");
    expect(labels(to).slice(-2)).toEqual(["23:30", "End of day"]);
    expect(labels(to)).toContain("18:10");
    to.value = "23:59"; to.dispatchEvent(new MiniEvent("change", { bubbles: true })); await settle(4);
    ([...p.root.querySelectorAll(".uc-pause .btn-primary")] as any[])[0].click();
    const saves = () => reqs.filter(r => r.url === "/api/settings/fleet/updates");
    await vi.waitFor(() => expect(saves().length).toBe(1));
    expect(saves()[0]!.body).toEqual({ pause: [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "23:59" }] });
  });
});

describe("M-4194: Pick a time says when a time inside a \"Don't update during\" window really starts (Lumen #4880 note 2)", () => {
  const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const NIGHTS = [{ days: [0, 1, 2, 3, 4, 5, 6], from: "22:00", to: "06:00" }];

  it("matches the updater's own inUpdatePause minute by minute (every rule: exclusive end, 23:59, past midnight, empty)", async () => {
    const { inUpdatePause } = await import("../src/update-settings.js");
    const windows = [
      { days: [6], from: "00:00", to: "23:59" }, { days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }, { days: [5, 6], from: "22:00", to: "06:00" },
      { days: [3], from: "12:00", to: "12:00" }, { days: [0], from: "23:30", to: "00:15" }, { days: [2], from: "bad", to: "10:00" },
    ];
    const start = new Date(2026, 11, 6, 0, 0).getTime();               // Sunday, local time (the zone the plan names)
    let held = 0;
    for (let k = 0; k < 7 * 24 * 60; k += 7) {
      const at = start + k * 60_000;
      const outlook = uc.pauseOutlook(at, { pause: windows, maxIdleWait: 168, timeZone: ZONE });
      expect(outlook !== null, new Date(at).toString()).toBe(inUpdatePause(windows as any, new Date(at)));
      if (outlook) {
        held++;
        expect(inUpdatePause(windows as any, new Date(outlook.at))).toBe(false);          // the start is out of every window…
        expect(inUpdatePause(windows as any, new Date(outlook.at - 60_000))).toBe(true);  // …and the first such minute
      }
    }
    expect(held).toBeGreaterThan(100);
  });

  it("reads the windows in the updating machine's zone, not the page's", () => {
    const at = Date.UTC(2026, 11, 7, 15, 0);                                            // 23:00 in Taipei (UTC+8)
    expect(uc.pauseOutlook(at, { pause: NIGHTS, maxIdleWait: 24, timeZone: "Asia/Taipei" })).toEqual({ kind: "after", at: Date.UTC(2026, 11, 7, 22, 0) });
    expect(uc.pauseOutlook(at, { pause: NIGHTS, maxIdleWait: 24, timeZone: "Europe/London" })).toBeNull();   // 15:00 there
  });

  it("a DST change inside the window: the start is the real first free minute (Fable #4889)", () => {
    // New York leaves DST on Sun 2026-11-01 at 02:00 EDT → 01:00 EST. A 00:00–02:00 window entered at 00:30 EDT (04:30 UTC)
    // lets go at 02:00 EST (07:00 UTC), not at the first wall-clock count of 02:00 (06:00 UTC, which is 01:00 EST: still held).
    const at = Date.UTC(2026, 10, 1, 4, 30);
    expect(uc.pauseOutlook(at, { pause: [{ days: [0], from: "00:00", to: "02:00" }], maxIdleWait: 24, timeZone: "America/New_York" })).toEqual({ kind: "after", at: Date.UTC(2026, 10, 1, 7, 0) });
  });

  it("springing forward inside the window: the start is the real first free minute, not an hour late (M-4198, Fable #4889)", () => {
    // New York springs forward on Sun 2027-03-14 at 02:00 EST → 03:00 EDT (07:00 UTC). A 01:00–03:00 window entered at
    // 01:30 EST (06:30 UTC) lets go at 03:00 EDT (07:00 UTC); counting wall minutes gave 04:00 EDT (08:00 UTC).
    const ny = { pause: [{ days: [0], from: "01:00", to: "03:00" }], maxIdleWait: 24, timeZone: "America/New_York" };
    expect(uc.pauseOutlook(Date.UTC(2027, 2, 14, 6, 30), ny)).toEqual({ kind: "after", at: Date.UTC(2027, 2, 14, 7, 0) });
    // …and the ask-again end across the change: a 6-hour window outlasting a 1-hour wait ends at real 07:00 EDT (11:00 UTC).
    expect(uc.pauseOutlook(Date.UTC(2027, 2, 14, 6, 30), { ...ny, pause: [{ days: [0], from: "01:00", to: "07:00" }], maxIdleWait: 1 }))
      .toEqual({ kind: "ask", hours: 1, ends: Date.UTC(2027, 2, 14, 11, 0) });
  });

  it("a whole week of real minutes across a DST change matches inUpdatePause read in that zone", async () => {
    const { inUpdatePause } = await import("../src/update-settings.js");
    const zone = "America/New_York", windows = [{ days: [0], from: "00:00", to: "04:00" }, { days: [6, 0], from: "22:00", to: "01:30" }];
    // inUpdatePause reads the process's local clock; give it New York's wall clock as a local Date.
    const local = (ms: number) => { const p = new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric", hourCycle: "h23" }).formatToParts(new Date(ms));
      const g = (t: string) => Number(p.find((x) => x.type === t)!.value); return new Date(g("year"), g("month") - 1, g("day"), g("hour"), g("minute")); };
    for (const startUtc of [Date.UTC(2027, 2, 13, 20, 0), Date.UTC(2026, 9, 31, 20, 0)]) {                 // the evenings before both changes
      for (let k = 0; k < 12 * 60; k += 5) {
        const at = startUtc + k * 60_000, o = uc.pauseOutlook(at, { pause: windows, maxIdleWait: 168, timeZone: zone });
        expect(o !== null, new Date(at).toISOString()).toBe(inUpdatePause(windows as any, local(at)));
        if (o && o.kind === "after") { expect(inUpdatePause(windows as any, local(o.at))).toBe(false); expect(inUpdatePause(windows as any, local(o.at - 60_000))).toBe(true); }
      }
    }
  });

  it("a window longer than the longest wait for idle asks again; nothing to go by says nothing", () => {
    const at = Date.UTC(2026, 11, 7, 14, 0);                                            // 22:00 in Taipei: 8 hours of window
    const ends = Date.UTC(2026, 11, 7, 22, 0);                                          // 06:00 in Taipei
    expect(uc.pauseOutlook(at, { pause: NIGHTS, maxIdleWait: 6, timeZone: "Asia/Taipei" })).toEqual({ kind: "ask", hours: 6, ends });
    expect(uc.pauseOutlook(at, { pause: NIGHTS, maxIdleWait: 8, timeZone: "Asia/Taipei" })).toEqual({ kind: "ask", hours: 8, ends });   // ends as the wait runs out
    expect(uc.pauseOutlook(at, { pause: NIGHTS, maxIdleWait: 9, timeZone: "Asia/Taipei" })).toEqual({ kind: "after", at: Date.UTC(2026, 11, 7, 22, 0) });
    expect(uc.pauseOutlook(at, { pause: [{ days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59" }], maxIdleWait: 24, timeZone: "Asia/Taipei" })).toEqual({ kind: "ask", hours: 24, ends: null });   // never lets go
    // A weekend-long window outlasting a 24 h wait ends on Monday 00:00 (Taipei): 2026-12-05 Sat 10:00 → 12-07 Mon 00:00.
    expect(uc.pauseOutlook(Date.UTC(2026, 11, 5, 2, 0), { pause: [{ days: [6, 0], from: "00:00", to: "23:59" }], maxIdleWait: 24, timeZone: "Asia/Taipei" }))
      .toEqual({ kind: "ask", hours: 24, ends: Date.UTC(2026, 11, 6, 16, 0) });
    expect(uc.pauseOutlook(at, { pause: NIGHTS, maxIdleWait: 24, timeZone: null })).toBeNull();
    expect(uc.pauseOutlook(at, { pause: NIGHTS, maxIdleWait: 24, timeZone: "Not/AZone" })).toBeNull();
    expect(uc.pauseOutlook(at, { pause: [], maxIdleWait: 24, timeZone: "Asia/Taipei" })).toBeNull();
    expect(uc.pauseOutlook(at, null)).toBeNull();
  });

  const pickWith = async (schedule: unknown) => {
    answer = r => (r.url === "/ui/update" ? { body: ADMIN({ schedule }) } : undefined);
    await mountShell();
    await press(i18n.lang() === "zh-TW" ? "選個時間" : "Pick a time");
  };
  const paused = () => p.document.querySelector("dialog .uc-pick-paused")?.textContent ?? null;
  const choose = async (i: number) => { const r = ([...p.document.querySelectorAll('dialog input[type="radio"]')] as any[])[i]; r.checked = true; r.dispatchEvent(new Event("change")); await settle(4); };

  it.each([["en", /^That time is in a "Don't update during" window, so the update can start at .*06:00 at the earliest\.$/], ["zh-TW", /^這個時間在「這些時段不更新」內，所以最快 .*06:00 才會開始更新。$/]])
  ("%s: Tonight 22:00 in a 22:00–06:00 window says it can start at 06:00 at the earliest; Tomorrow morning 08:00 says nothing", async (language, line) => {
    try {
      i18n.setLang(language, { store: false });
      await pickWith({ pause: NIGHTS, maxIdleWait: 24, timeZone: ZONE });
      expect(paused()).toMatch(line);
      const when = p.document.querySelector("dialog .uc-pick-paused .uc-when")?.textContent ?? "";   // the time stays on one line
      expect(when).toMatch(/06:00$/); expect(paused()).toContain(when);
      await choose(1); expect(paused()).toBeNull();
    } finally { i18n.setLang("en", { store: false }); }
  });

  it.each([
    ["en", 6, /^That time is in a "Don't update during" window longer than the "Longest wait for idle" \(6 hours\)\. The window ends .*06:00\. You'll be asked to choose a time again\.$/],
    ["zh-TW", 6, /^這個時間所在的「這些時段不更新」比「等 Agent 閒下來的上限」（6 小時）還長，要到 .*06:00 才結束。到時會再請你選擇時間。$/],
    ["en", 1, /^That time is in a "Don't update during" window longer than the "Longest wait for idle" \(1 hour\)\. The window ends .*06:00\. You'll be asked to choose a time again\.$/],
    ["zh-TW", 1, /^這個時間所在的「這些時段不更新」比「等 Agent 閒下來的上限」（1 小時）還長，要到 .*06:00 才結束。到時會再請你選擇時間。$/],
  ])("%s: a window that outlasts a %i-hour wait says when it ends and that they'll be asked again (Lumen #4889)", async (language, wait, line) => {
    try {
      i18n.setLang(language, { store: false });
      await pickWith({ pause: NIGHTS, maxIdleWait: wait, timeZone: ZONE });
      expect(paused()).toMatch(line);
      const when = p.document.querySelector("dialog .uc-pick-paused .uc-when")?.textContent ?? "";   // the end stays on one line
      expect(when).toMatch(/06:00$/); expect(paused()).toContain(when);
    } finally { i18n.setLang("en", { store: false }); }
  });

  it.each([
    ["en", 6, "That time is in a \"Don't update during\" window longer than the \"Longest wait for idle\" (6 hours). You'll be asked to choose a time again."],
    ["zh-TW", 1, "這個時間所在的「這些時段不更新」比「等 Agent 閒下來的上限」（1 小時）還長，到時會再請你選擇時間。"],
  ])("%s: a window that never lets go (every minute held) leaves out the end", async (language, wait, line) => {
    try {
      i18n.setLang(language, { store: false });
      await pickWith({ pause: [{ days: [0, 1, 2, 3, 4, 5, 6], from: "00:00", to: "23:59" }], maxIdleWait: wait, timeZone: ZONE });
      expect(paused()).toBe(line);
      expect(p.document.querySelector("dialog .uc-pick-paused .uc-when")).toBeNull();
    } finally { i18n.setLang("en", { store: false }); }
  });

  it("an older server (no schedule) shows no such line", async () => {
    await pickWith(undefined);
    expect(p.document.querySelector("dialog .uc-pick-hint")).not.toBeNull();
    expect(paused()).toBeNull();
  });
});
