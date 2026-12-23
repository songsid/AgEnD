/**
 * #1408 step 3: Settings in the app shell — the contracts of design §5.
 * - Apply belongs to the app before the first write: leaving while a write is in flight or accepted, or while the
 *   POST is in flight or accepted, still makes one job with the one key; progress goes on; nothing lands in a panel
 *   that is gone; coming back finds the operation, Apply stays off, and no second POST is made.
 * - A lost POST answer is retried with the same key.
 * - Staged changes: a section change keeps them and asks nothing; leaving the panel asks "Discard N pending changes?"
 *   (Cancel stays, Discard leaves and nothing staged is ever sent).
 * - #1374: mounting reads the configuration once; nothing recurring while it is open; 50 mounts leave nothing.
 * - #1423: a write an admin must confirm waits in the operation (passive polls, stopped once decided); confirmed → the
 *   operation goes on; refused → it stops and what did not land is staged again; the shell shows the request in any
 *   panel; a request from before a reload is followed again.
 * No server, no fleet: a fake fetch answers like settings-api.ts does.
 */
import { USAGE_KEYS_GENERATION } from "../src/usage/key-generation.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire, MiniEvent } from "./helpers/mini-dom.js";

type Req = { method: string; url: string; key: string | null; body: any };
type Answer = { status?: number; body?: unknown } | Promise<{ status?: number; body?: unknown }>;
let reqs: Req[] = [];
let routes: Array<(r: Req) => Answer | undefined> = [];
const FLEET = {
  defaults: { backend: "claude-code" },
  channels: [{ id: "main", type: "discord", bot_token_env: "AGEND_DISCORD_TOKEN", group_id: "1", access: { mode: "locked", allowed_users: ["7"] } }],
  instances: { alpha: { working_directory: "/w/a", description: "A" }, beta: { working_directory: "/w/b", description: "B" } },
};
const SCHEMA = { impacts: { "instance.description": "now", "fleet.channels": "fleet" }, order: ["now", "instance", "fleet"] };
const JOB_RUNNING = { id: "job1", status: "running", targets: [{ target: "alpha", kind: "hot", status: "running" }] };
const JOB_DONE = { id: "job1", status: "done", targets: [{ target: "alpha", kind: "hot", status: "done" }] };
function base(r: Req): Answer | undefined {
  const { method: m, url } = r;
  if (m === "GET" && url === "/api/settings/schema") return { body: SCHEMA };
  if (m === "GET" && url === "/api/settings/fleet/raw") return { body: structuredClone(FLEET) };
  if (m === "GET" && url === "/api/settings/classic") return { body: { defaults: {}, channels: {} } };
  if (m === "GET" && url === "/api/settings/connections") return { body: [{ id: "main", token_present: true }] };
  if (m === "GET" && url === "/api/settings/provider-secrets") return { status: 404, body: { error: "not found" } };
  if (m === "GET" && url === "/api/fleet") return { body: { version: "2.2.0", instances: [{ name: "alpha", status: "running" }, { name: "beta", status: "stopped" }] } };
  if (m === "GET" && url === "/api/profiles") return { body: [] };
  if (m === "GET" && url === "/api/settings/pending") return { body: [] };
  if (m === "POST" && url === "/api/settings/apply") return { body: JOB_RUNNING };
  if (m === "GET" && url === "/api/settings/apply/job1") return { body: JOB_DONE };
  if (m !== "GET") return { body: { ok: true } };
  return { status: 404, body: {} };
}
async function fetchFake(url: string, init: any = {}) {
  const headers = init.headers || {};
  const key = typeof headers.get === "function" ? headers.get("Idempotency-Key") : headers["Idempotency-Key"] ?? null;
  const r: Req = { method: init.method || "GET", url, key, body: init.body ? JSON.parse(init.body) : null };
  reqs.push(r);
  let a: Answer | undefined;
  for (const route of routes) { a = route(r); if (a) break; }
  const ans = await (a ?? base(r))!;
  if (ans instanceof Error) throw ans;
  const status = ans.status ?? 200;
  return { ok: status >= 200 && status < 300, status, json: async () => { if (ans.body === UNREADABLE) throw new SyntaxError("Unexpected end of JSON input"); return ans.body; },
    text: async () => JSON.stringify(ans.body) };
}
const UNREADABLE = Symbol("unreadable body");
const gate = <T,>() => { let open!: (v: T) => void; const p = new Promise<T>(r => { open = r; }); return { p, open }; };
const writes = () => reqs.filter(r => r.method !== "GET");
const reads = () => reqs.filter(r => r.method === "GET").map(r => r.url);

let p: AppPage;
let S: any, apply: any, confirmMod: any, app: any, nav: any, ctx: any, shell: any;
let answers: boolean[] = [];
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19280/settings", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  S = await import("/ui/js/panel-settings.js");
  apply = await import("/ui/js/settings-apply.js");
  confirmMod = await import("/ui/js/settings-confirm.js");
  app = await import("/assets/app-store.js");
  nav = await import("/assets/app-nav.js");
  ctx = await import("/assets/app-ctx.js");
  shell = await import("/assets/app-shell.js");
  nav.startRouter(p.window);
});
beforeEach(async () => {
  vi.useRealTimers();
  await p.unmount();
  apply.resetOperation(); confirmMod.resetConfirmations();
  reqs = []; routes = []; answers = [];
  (globalThis as any).confirm = () => (answers.length ? answers.shift()! : true);
  nav.navigate("/settings");
});
afterEach(() => { vi.useRealTimers(); });

const mount = (section = "agents", key = `settings:${section}|1|en`) =>
  p.mount(h(S.SettingsPanel, { route: { panel: "settings", section }, navKey: key }));
const btn = (scope: any, text: string) => scope.querySelectorAll("button").find((b: any) => b.textContent.includes(text));
async function stageDescription(name: string, text: string) {
  const row = p.root.querySelectorAll(".s-row").find((r: any) => r.querySelector(".s-name")?.textContent === name);
  btn(row, "Settings").click(); await settle(4);
  const input = p.root.querySelector("#ag-desc");
  input.value = text; fire(input, "input"); await settle(2);
  btn(p.root.querySelector("dialog"), "Done").click(); await settle(4);
}
const op = () => app.appStore.get().settingsOp;
/** An event on the window itself (beforeunload, popstate): mini-dom's window is a bare event target. */
function winEvent(type: string) { const e = new MiniEvent(type, { cancelable: true }); e.eventPhase = 2; e.target = p.window; p.window._fire(e, false); return e; }

describe("Apply belongs to the app before the first write (§5)", () => {
  for (const hold of ["the first write in flight", "the first write accepted", "the POST in flight", "the POST accepted (job running)"] as const) {
    it(`leaving with ${hold}: one job, one key, progress goes on, nothing lands in the gone panel; back again finds it`, async () => {
      const g = gate<{ body: unknown }>();
      let held = false;
      routes.push(r => {
        if (hold === "the first write in flight" && r.method === "PATCH" && !held) { held = true; return g.p; }
        if (hold === "the POST in flight" && r.method === "POST" && r.url === "/api/settings/apply" && !held) { held = true; return g.p.then(() => ({ body: JOB_RUNNING })); }
        if (hold === "the POST accepted (job running)" && r.url === "/api/settings/apply/job1" && !held) { held = true; return g.p.then(() => ({ body: JOB_RUNNING })); }
        return undefined;
      });
      await mount(); await settle(6);
      await stageDescription("alpha", "A2");
      await stageDescription("beta", "B2");
      expect(p.root.querySelector(".s-pending")?.textContent).toContain("2");
      if (hold === "the first write accepted") routes.push(r => (r.method === "PATCH" && r.url.endsWith("/alpha") ? (async () => { await p.unmount(); return { body: { ok: true } }; })() : undefined));
      btn(p.root.querySelector(".s-pending"), "Save").click();
      await settle(2);
      expect(op()).not.toBeNull();                              // handed over: the operation exists before any answer
      if (hold !== "the first write accepted") {
        if (hold === "the POST in flight" || hold === "the POST accepted (job running)") await vi.waitFor(() => expect(held).toBe(true), { timeout: 4000 });
        await p.unmount();                                      // the person leaves Settings
      }
      expect(p.root.childNodes.length).toBe(0);
      g.open({ body: { ok: true } });
      await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 8000 });
      const w = writes();
      expect(w.filter(r => r.method === "PATCH").map(r => r.url)).toEqual(["/api/settings/fleet/instances/alpha", "/api/settings/fleet/instances/beta"]);
      expect(w.filter(r => r.method === "PATCH").map(r => r.body)).toEqual([{ description: "A2" }, { description: "B2" }]);
      const posts = w.filter(r => r.url === "/api/settings/apply");
      expect(posts).toHaveLength(1);
      expect(posts[0]!.key).toBeTruthy();
      expect(posts[0]!.body).toEqual({ idempotency_key: posts[0]!.key });
      expect(p.root.childNodes.length).toBe(0);                // nothing was drawn into a panel that is gone
      // Back to Settings: the operation is found, not started again.
      await mount(); await settle(6);
      expect(p.root.querySelector(".s-op")?.textContent).toContain("Changes applied");
      expect(writes().filter(r => r.url === "/api/settings/apply")).toHaveLength(1);
    }, 20_000);
  }

  it("coming back while the job runs: attached, Apply off, no second POST", async () => {
    const g = gate<{ body: unknown }>();
    routes.push(r => (r.url === "/api/settings/apply/job1" ? g.p : undefined));
    await mount(); await settle(6);
    await stageDescription("alpha", "A2");
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("watching"));
    await p.unmount();
    await mount(); await settle(6);
    expect(p.root.querySelector(".s-op")?.textContent).toContain("Applying");
    await stageDescription("beta", "B2");
    const applyBtn = btn(p.root.querySelector(".s-pending"), "Save");
    expect(applyBtn.disabled).toBe(true);
    applyBtn.click(); await settle(4);
    expect(apply.startOperation([{ label: "x", impact: "now", request: { method: "PATCH", url: "/x", body: {} } }])).toBe(false);
    expect(writes().filter(r => r.url === "/api/settings/apply")).toHaveLength(1);
    expect(writes().filter(r => r.url === "/x")).toHaveLength(0);
    g.open({ body: JOB_DONE });
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
  }, 15_000);

  it("a POST whose answer is lost is sent again with the same key, never as a second job", async () => {
    let n = 0;
    routes.push(r => (r.url === "/api/settings/apply" && r.method === "POST" && n++ < 2 ? Promise.reject(new Error("offline")) as never : undefined));
    expect(apply.startOperation([])).toBe(true);
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 9000 });
    const posts = writes().filter(r => r.url === "/api/settings/apply");
    expect(posts).toHaveLength(3);
    expect(new Set(posts.map(r => r.key)).size).toBe(1);
  }, 15_000);

  it("leaving while writes or the POST are still to come makes the browser ask; once the job exists it does not", async () => {
    const g = gate<{ body: unknown }>();
    routes.push(r => (r.method === "PATCH" ? g.p : undefined));
    apply.startOperation([{ label: "x", impact: "now", request: { method: "PATCH", url: "/api/settings/fleet/instances/alpha", body: { description: "z" } } }]);
    await settle(2);
    const before = winEvent("beforeunload");
    expect(before.defaultPrevented).toBe(true);
    g.open({ body: { ok: true } });
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    expect(winEvent("beforeunload").defaultPrevented).toBe(false);
  }, 10_000);
});

describe("#2346: a dialog's footer says what its changes cost — only the fields that changed", () => {
  const foot = () => p.root.querySelector("dialog .dlg-impact")?.textContent ?? null;
  it("the agent dialog: nothing until a change; a description applies now", async () => {
    await mount(); await settle(6);
    const row = p.root.querySelectorAll(".s-row").find((r: any) => r.querySelector(".s-name")?.textContent === "alpha");
    btn(row, "Settings").click(); await settle(4);
    const before = foot();
    const input = p.root.querySelector("#ag-desc");
    input.value = "Docs and reviews"; fire(input, "input"); await settle(2);
    expect([before, foot()]).toEqual([null, "Immediately"]);
  });
  it("the bot dialog: nothing until a change; an allowed user costs what the access does", async () => {
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root.querySelector(".s-row"), "Settings").click(); await settle(4);
    const before = foot();
    const input = p.root.querySelector("dialog .chips-box input");
    input.value = "9"; fire(input, "input"); await settle(2); fire(input, "keydown", { key: "Enter" }); await settle(2);
    expect([before, foot()]).toEqual([null, "Restart AgEnD"]);
  });
});

describe("#2347: one save model — an edit is unsaved at once, the bar's Save writes it", () => {
  const bar = () => p.root.querySelector(".s-pending");
  const save = () => (bar() ? btn(bar(), "Save") : null);
  const pick = async (sel: string, value: string) => { const el = p.root.querySelector(sel); el.value = value; fire(el, "change"); await settle(4); };
  const type = async (sel: string, value: string) => { const el = p.root.querySelector(sel); el.value = value; fire(el, "input"); await settle(4); };
  /** The class of the nearest row (`.field` or `label.check`) holding `sel`. */
  const rowClass = (sel: string) => { let n = p.root.querySelector(sel); while (n && !/\b(field|check)\b/.test(n.getAttribute?.("class") || "")) n = n.parentElement; return n ? n.getAttribute("class") : null; };
  const general = async () => { await mount("general", "settings:general|1|en"); await settle(6); };
  it("General: no Review step — a change is staged as it is made, its row carries the straight bar, the bar's Save sends it", async () => {
    await general();
    const before = [!!bar(), btn(p.root, "Review changes"), rowClass("#g-ll")];
    await pick("#g-ll", "warn");
    expect([before, bar()?.textContent.includes("1 unsaved change(s)"), rowClass("#g-ll"), rowClass("#g-am"), writes()])
      .toEqual([[false, undefined, "field"], true, "field s-dirty", "field", []]);
    save().click(); await settle(10);
    expect(writes().filter((r) => r.url === "/api/settings/fleet/defaults").map((r) => r.body)).toEqual([{ log_level: "warn" }]);
  });
  it("an invalid value keeps the change unsaved with Save waiting (\"Fix 1 field(s) to save\"); fixing it lets Save go", async () => {
    await general();
    await type("#g-auto", "-3");
    const bad = [!!bar(), save()?.disabled, bar()?.querySelector(".s-fix")?.textContent];
    save()?.click(); await settle(6);
    const none = writes().length;
    await type("#g-auto", "15");
    expect([bad, none, save()?.disabled, !!bar()?.querySelector(".s-fix")]).toEqual([[true, true, "Fix 1 field(s) to save"], 0, false, false]);
  });
  it("a draft survives going to another section and back (still staged, still shown); Discard drops it and the bar", async () => {
    await general();
    await pick("#g-ll", "warn");
    await mount("web", "settings:web|1|en"); await settle(6);
    const away = !!bar();
    await mount("general", "settings:general|2|en"); await settle(6);
    const back = [p.root.querySelector("#g-ll").value, rowClass("#g-ll"), !!bar()];
    btn(bar(), "Discard").click(); await settle(8);
    expect([away, back, p.root.querySelector("#g-ll").value, rowClass("#g-ll"), !!bar(), writes()])
      .toEqual([true, ["warn", "field s-dirty", true], "info", "field", false, []]);
  });
  it("#2495 review: a dashboard draft keeps only the feature edited — another admin's change to the others is not undone", async () => {
    // A Save that fails keeps the drafts and reads the configuration again, remounting the sections: meanwhile another
    // admin turned web_settings off. The draft must put back only appearance (edited), over what is saved now.
    let remote = false, failOnce = true;
    const fleet = (webSettings: boolean) => ({ ...structuredClone(FLEET), defaults: { backend: "claude-code", dashboard: { appearance: true, task_board: false, web_settings: webSettings } } });
    routes.push((r) => (r.method === "GET" && r.url === "/api/settings/fleet/raw" ? { body: fleet(!remote) } : undefined));
    routes.push((r) => {
      if (r.method !== "PUT" || r.url !== "/api/settings/fleet/defaults") return undefined;
      if (failOnce) { failOnce = false; remote = true; return { status: 500, body: { error: "busy" } }; }
      return { body: { ok: true } };
    });
    await general();
    const boxes = () => p.root.querySelectorAll(".dash-perms input[type=checkbox]");
    const before = boxes().map((b: any) => b.checked);
    fire(Object.assign(boxes()[0], { checked: false }), "change"); await settle(4);     // appearance off
    save().click(); await settle(2);
    await vi.waitFor(() => expect(op()?.phase === "running").toBe(false), { timeout: 6000 });
    await settle(20);
    const back = boxes().map((b: any) => b.checked);
    const puts = () => writes().filter((r) => r.url === "/api/settings/fleet/defaults").map((r) => r.body);
    const first = puts().length;
    save().click(); await settle(2);
    await vi.waitFor(() => expect(puts().length).toBe(first + 1), { timeout: 6000 });
    // All of them go (the defaults write replaces `dashboard` whole): the edited one as edited, the others as now saved
    // Office and Office skin packs (#2692) remain off and untouched; their separate office_access / office_pack_access fields are not rewritten.
    expect([before, back, puts().at(-1)]).toEqual([[true, false, true, false, false, false], [false, false, false, false, false, false], { dashboard: { appearance: false, task_board: false, web_settings: false } }]);
  });
  it("after a Save that went through, the drafts go: the form shows what is saved, unmarked", async () => {
    let saved = false;
    routes.push((r) => (r.method === "PUT" && r.url === "/api/settings/fleet/defaults" ? (saved = true, { body: { ok: true } }) : undefined));
    routes.push((r) => (saved && r.method === "GET" && r.url === "/api/settings/fleet/raw" ? { body: { ...structuredClone(FLEET), defaults: { backend: "claude-code", log_level: "warn" } } } : undefined));
    await general();
    await pick("#g-ll", "warn");
    save().click(); await settle(2);
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 6000 });
    await settle(10);
    expect([saved, p.root.querySelector("#g-ll").value, rowClass("#g-ll"), !!bar()]).toEqual([true, "warn", "field", false]);
  });
  it("#2367 review: edits made while a Save runs (this section's and another's) outlive it — it writes what it had", async () => {
    const g = gate<{ body: unknown }>();
    let sent: any = null;
    routes.push((r) => (r.method === "PUT" && r.url === "/api/settings/fleet/defaults" && !sent ? (sent = r.body, g.p) : undefined));
    routes.push((r) => (sent && r.method === "GET" && r.url === "/api/settings/fleet/raw" ? { body: { ...structuredClone(FLEET), defaults: { backend: "claude-code", auto_pause_after: 1, model: "other-admins-model" } } } : undefined));
    await general();
    await type("#g-auto", "1");
    save().click(); await settle(4);
    await type("#g-auto", "2");                                   // the form stays editable while the write is held
    await mount("web-dashboard", "settings:web-dashboard|1|en"); await settle(6);
    const log = p.root.querySelector("#webLogTab"); const logWas = log.checked; log.checked = !logWas; fire(log, "change"); await settle(4);
    await mount("general", "settings:general|2|en"); await settle(6);
    g.open({ body: { ok: true } });
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 6000 });
    await settle(12);
    const after = [sent, p.root.querySelector("#g-auto").value, rowClass("#g-auto"), bar()?.textContent.includes("2 unsaved change(s)")];
    await mount("web-dashboard", "settings:web-dashboard|2|en"); await settle(6);
    expect([...after, p.root.querySelector("#webLogTab").checked === !logWas]).toEqual([{ auto_pause_after: 1 }, "2", "field s-dirty", true, true]);
    // A kept draft is only its edits: a field never touched shows what is saved now (here another admin's model), and
    // the next Save sends only the edit.
    await mount("general", "settings:general|3|en"); await settle(6);
    const model = p.root.querySelector("#g-model").value;
    save().click(); await settle(4);
    await vi.waitFor(() => expect(writes().filter((r) => r.url === "/api/settings/fleet/defaults")).toHaveLength(2), { timeout: 6000 });
    expect([model, writes().filter((r) => r.url === "/api/settings/fleet/defaults")[1].body]).toEqual(["other-admins-model", { auto_pause_after: 2 }]);
  });
  it("#2367 r2: an edit made while a Save runs that puts a field back to its old value is an edit too", async () => {
    const g = gate<{ body: unknown }>(), slow = gate<void>();
    let sent: any = null;
    const after_ = { body: { ...structuredClone(FLEET), defaults: { backend: "claude-code", auto_pause_after: 1 } } };
    routes.push((r) => (r.method === "PUT" && r.url === "/api/settings/fleet/defaults" && !sent ? (sent = r.body, g.p) : undefined));
    // The configuration is read back slowly (a slow link): nothing may be decided on the old one meanwhile.
    routes.push((r) => (sent && r.method === "GET" && r.url === "/api/settings/fleet/raw" ? slow.p.then(() => after_) as any : undefined));
    await general();
    const was = p.root.querySelector("#g-auto").value;
    await type("#g-auto", "1");
    save().click(); await settle(4);
    await type("#g-auto", was);                                   // back to what was saved before
    g.open({ body: { ok: true } });
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 6000 });
    await settle(12);
    slow.open();
    await settle(12);
    const after = [was, sent, p.root.querySelector("#g-auto").value, rowClass("#g-auto"), bar()?.textContent.includes("1 unsaved change(s)")];
    save().click(); await settle(4);
    await vi.waitFor(() => expect(writes().filter((r) => r.url === "/api/settings/fleet/defaults")).toHaveLength(2), { timeout: 6000 });
    expect([...after, writes().filter((r) => r.url === "/api/settings/fleet/defaults")[1].body])
      .toEqual(["0", { auto_pause_after: 1 }, "0", "field s-dirty", true, { auto_pause_after: 0 }]);
  });
  // The user's decision (2026-10-22): an admin signed in over the temporary public link may change the fleet's settings
  // — the page keeps no policy of its own there; the server judges each write (it refuses Web, Guests and Web authority).
  it("over the public link the page refuses no write itself: New agent, Fleet's config, a delete, a fleet write all reach the server", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    try {
      for (const [url, method] of [["/ui/instances", "POST"], ["/ui/config", "POST"], ["/ui/instances/alpha/delete", "POST"], ["/api/settings/fleet/channels", "PUT"]] as const) {
        await confirmMod.api(url, { method, body: "{}" });
      }
      expect(writes().map((r) => r.url)).toEqual(["/ui/instances", "/ui/config", "/ui/instances/alpha/delete", "/api/settings/fleet/channels"]);
    } finally { p.document.body.removeAttribute("data-public-link"); }
  });
  it("over the public link Advanced offers the JSON edit, and a fleet change made there is handed to the runner", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    try {
      await mount("advanced", "settings:advanced|1|en"); await settle(6);
      const handed = apply.startOperation([{ label: "x", impact: "fleet", request: { method: "PUT", url: "/api/settings/fleet/defaults", body: { model: "m" } } }]);
      await vi.waitFor(() => expect(writes().some((r) => r.url === "/api/settings/fleet/defaults")).toBe(true));
      expect([!!btn(p.root, "Edit"), handed, !!p.root.querySelector(".s-readonly")]).toEqual([true, true, false]);
    } finally { p.document.body.removeAttribute("data-public-link"); }
  });
  it("#2367 review control: on the dashboard itself Advanced's JSON edit is there and saves", async () => {
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    expect(!!btn(p.root, "Edit")).toBe(true);
  });
  it("over the temporary public link an admin changes Agent defaults as anywhere: the bar offers Save, and Save writes it", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    try {
      await general();
      await pick("#g-ll", "warn");
      const shown = [!!bar(), !!p.root.querySelector(".s-readonly"), writes()];
      save().click(); await settle(10);
      expect([shown, writes().filter((r) => r.url === "/api/settings/fleet/defaults").map((r) => r.body)]).toEqual([[true, false, []], [{ log_level: "warn" }]]);
    } finally { p.document.body.removeAttribute("data-public-link"); }
  });
  it("over the public link an agent's dialog Done stages its change and the bar offers Save", async () => {
    p.document.body.setAttribute("data-public-link", "1");
    try {
      await mount(); await settle(6);
      await stageDescription("alpha", "A2");
      expect([!!bar(), !!p.root.querySelector(".s-readonly"), writes()]).toEqual([true, false, []]);
    } finally { p.document.body.removeAttribute("data-public-link"); }
  });
  it("the edited-field marker is the shared straight bar (.lbar's rule), never a border", async () => {
    const { readFileSync } = await import("node:fs");
    const css = readFileSync("src/ui/shared/app.css", "utf8");
    const rule = css.match(/\n([^{}]*\.s-dirty::before[^{}]*)\{([^}]*)\}/);
    expect([!!rule, /width: 3px/.test(rule?.[2] ?? ""), /\.lbar::before/.test(rule?.[1] ?? ""), /\.s-dirty\s*\{[^}]*border-left/.test(css),
      // its tint is square too: no rounded coloured left edge behind the bar
      /\.s-dirty\s*\{[^}]*border-radius: 0;/.test(css)]).toEqual([true, true, true, false, true]);
  });
});

describe("staged changes and leaving", () => {
  it("a section change is the same panel: no reload, nothing asked, the staged change stays", async () => {
    await mount("agents", "settings:agents|1|en"); await settle(6);
    await stageDescription("alpha", "A2");
    const loads = reads().filter(u => u === "/api/settings/fleet/raw").length;
    let asked = 0;
    (globalThis as any).confirm = () => { asked++; return false; };
    nav.navigate("/settings/general");
    await mount("general", "settings:general|2|en"); await settle(6);
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "agent-defaults" });
    expect(asked).toBe(0);
    expect(reads().filter(u => u === "/api/settings/fleet/raw").length).toBe(loads);
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("1");
  });

  it("leaving the panel with staged changes asks first: Cancel stays; Discard leaves, and nothing staged is ever sent", async () => {
    await mount(); await settle(6);
    await stageDescription("alpha", "A2");
    const messages: string[] = [];
    (globalThis as any).confirm = (m: string) => { messages.push(m); return false; };
    nav.navigate("/ui/fleet");
    // Asked in the app's dialog (#1408 step 5): the navigation waits for the answer.
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "agents" });
    await settle(4);
    expect(messages).toEqual(["Discard 1 unsaved change(s)?"]);
    expect(nav.navStore.get().route).toEqual({ panel: "settings", section: "agents" });
    expect(p.window.location.pathname).toBe("/settings");
    // Back/Forward too: the address is put back.
    p.window.history.pushState(null, "", "/ui/fleet");
    winEvent("popstate");
    await settle(4);
    expect(messages).toHaveLength(2);
    expect(p.window.location.pathname).toBe("/settings");
    expect(nav.navStore.get().route.panel).toBe("settings");
    (globalThis as any).confirm = () => true;
    nav.navigate("/ui/fleet");
    await settle(4);
    expect(nav.navStore.get().route).toEqual({ panel: "fleet", tab: "tasks" });
    expect(p.window.location.pathname).toBe("/ui/fleet");
    await p.unmount();
    await new Promise(r => setTimeout(r, 50));
    expect(writes()).toEqual([]);
    // Nothing staged and nothing asked after it went.
    (globalThis as any).confirm = () => { throw new Error("asked after the panel went"); };
    nav.navigate("/ui");
    expect(nav.navStore.get().route.panel).toBe("chat");
  });

  it("a staged token is held by the staged change only, and Discard drops it unsent", async () => {
    // #1519 P1: Replace opens the field; Verify names the bot (the one request the token goes to) before it can be staged.
    routes.push(r => (r.url === "/api/settings/quickstart/probe" && r.body?.action === "verify" ? { body: { identity: { valid: true, username: "main_bot" } } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root.querySelector(".s-row"), "Settings").click(); await settle(4);
    btn(p.root.querySelector("dialog"), "Replace").click(); await settle(2);
    const token = p.root.querySelector("#bot-token");
    token.value = "fake-token-value"; fire(token, "input"); await settle(2);
    expect(btn(p.root.querySelector("dialog"), "Stage the new token").disabled, "not before the bot is named").toBe(true);
    btn(p.root.querySelector("dialog .token-field"), "Verify").click(); await settle(4);
    expect(p.root.querySelector("dialog .token-field .feedback")?.textContent).toBe("This is @main_bot.");
    btn(p.root.querySelector("dialog"), "Stage the new token").click(); await settle(2);
    expect(p.root.querySelector("#bot-token"), "the field closes, its value gone").toBeNull();
    p.root.querySelector("dialog .dlg-x").click(); await settle(4);
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("1");
    btn(p.root.querySelector(".s-pending"), "Discard").click(); await settle(6);
    expect(p.root.querySelector(".s-pending")).toBeNull();
    expect(reqs.filter(r => JSON.stringify(r).includes("fake-token-value")).map(r => r.url), "only the verify probe saw it").toEqual(["/api/settings/quickstart/probe"]);
  });
});

describe("#1374 and leaks", () => {
  it("mounting reads the configuration once; while it stays open nothing is read again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "performance"] });
    const m = mount("accounts");   // AGEND-288: the accounts and sign-in reads belong to the AI accounts page now (Agents no longer makes them)
    await vi.advanceTimersByTimeAsync(50); await m;
    // #2599: both sign-in controllers are read once; the stream says when to read again.
    expect(reads().sort()).toEqual(["/api/fleet", "/api/profiles", "/api/settings/classic", "/api/settings/connections", "/api/settings/fleet/raw",
      "/api/settings/pending", "/api/settings/provider-secrets", "/api/settings/schema", `/ui/accounts?keys=${USAGE_KEYS_GENERATION}`, "/ui/backend-login", "/ui/browser-backend-signins", "/ui/host-install"]);   // AGEND-133: the install's run, read once
    reqs = [];
    await vi.advanceTimersByTimeAsync(120_000);
    expect(reqs).toEqual([]);
  });

  it("alpha.2 sweep: one connection is '1 connection'", async () => {
    await mount("bots"); await settle(6);
    expect(p.root.querySelector(".list-head span").textContent).toBe("1 connection");
  });

  const keepsListMetadataAndActions = (rows: any[], kind: "agent" | "classic") => {
    for (const r of rows) {
      // Grid rows keep the model beside its CLI, and the effort/context with the name.
      // A forced line-break between model and tags is no longer part of the layout.
      expect(r.querySelector(`.s-${kind}-cli .s-meta`)?.textContent).toBeTruthy();
      expect(r.querySelector(`.s-${kind}-cli strong`)?.textContent).toBe("Claude Code");
      expect(r.querySelector(".s-agent-context")?.textContent).toContain("effort:");
      expect(r.querySelector(`.s-${kind}-status`)?.textContent).toBeTruthy();
      expect(btn(r.querySelector(".s-actions"), "Settings")).toBeTruthy();
    }
  };
  it("agent list rows retain configured and inherited models, effort and actions in the compact layout", async () => {
    routes = [r => r.method === "GET" && r.url === "/api/settings/fleet/raw" ? { body: {
      ...structuredClone(FLEET), defaults: { backend: "claude-code", model: "fleet-model", effort: "medium" },
      instances: { alpha: { ...FLEET.instances.alpha, model: "alpha-model", effort: "high" }, beta: FLEET.instances.beta },
    } } : undefined];
    await mount("agents"); await settle(6);
    const rows = [...p.root.querySelectorAll(".s-row")].filter(r => r.querySelector(".s-meta"));
    expect(rows.map(r => r.querySelector(".s-name").textContent).sort()).toEqual(["alpha", "beta"]);
    keepsListMetadataAndActions(rows, "agent");
    for (const r of rows) {
      const alpha = r.querySelector(".s-name").textContent === "alpha";
      expect(r.querySelector(".s-meta").textContent).toBe(alpha ? "alpha-model" : "fleet-model");
      expect(r.querySelector(".s-agent-context").textContent).toContain(alpha ? "effort: high" : "effort: medium");
      expect(r.querySelector(".s-agent-runtime").textContent).toBe("WSL / Linux");
    }
  });
  it("ClassicBot rows retain each room's model, effort, execution state and settings action", async () => {
    routes = [(r) => (r.method === "GET" && r.url === "/api/settings/classic"
      ? { body: { defaults: { model: "classic-model" }, channels: {
        "discord:1": { name: "lobby", instanceName: "classic-lobby", model: "lobby-model", effort: "high" },
        "discord:2": { name: "ops", instanceName: "classic-ops", effort: "low" },
      } } } : undefined)];
    await mount("classic"); await settle(6);
    const rows = [...p.root.querySelectorAll(".s-row")].filter(r => r.querySelector(".s-meta"));
    expect(rows.map(r => r.querySelector(".s-name").textContent).sort(), "the two room rows").toEqual(["lobby", "ops"]);
    keepsListMetadataAndActions(rows, "classic");
    for (const r of rows) {
      const lobby = r.querySelector(".s-name").textContent === "lobby";
      expect(r.querySelector(".s-meta").textContent).toBe(lobby ? "lobby-model" : "classic-model");
      expect(r.querySelector(".s-agent-context").textContent).toContain(lobby ? "effort: high" : "effort: low");
    }
  });

  it("alpha.2 sweep: a fleet without provider secrets (the schema says so) is not asked for them — no 404 on every load", async () => {
    routes = [(r) => (r.method === "GET" && r.url === "/api/settings/schema" ? { body: { ...SCHEMA, provider_secrets: false } } : undefined)];
    await mount(); await settle(6);
    expect(reads()).not.toContain("/api/settings/provider-secrets");
    await p.unmount(); reqs = [];
    routes = [(r) => (r.method === "GET" && r.url === "/api/settings/schema" ? { body: { ...SCHEMA, provider_secrets: true } } : undefined)];
    await mount(); await settle(6);
    expect(reads()).toContain("/api/settings/provider-secrets");
    routes = [];
  });

  it("50 mounts leave nothing: no lease, no listener, no leave guard", async () => {
    await settle();
    const baseLeases = ctx.leaseCount(), doc = p.document.listenerCount(), win = p.window.listenerCount();
    for (let i = 0; i < 50; i++) { await mount(i % 2 ? "general" : "agents", `s:${i}`); await p.unmount(); }
    await settle(4);
    expect(ctx.leaseCount()).toBe(baseLeases);
    expect(p.document.listenerCount()).toBe(doc);
    expect(p.window.listenerCount()).toBe(win);
    (globalThis as any).confirm = () => { throw new Error("a guard is left"); };
    nav.navigate("/ui/fleet");
    expect(nav.navStore.get().route.panel).toBe("fleet");
  }, 30_000);

  it("a load that answers after the panel went is dropped", async () => {
    const g = gate<{ body: unknown }>();
    routes.push(r => (r.url === "/api/settings/fleet/raw" ? g.p : undefined));
    await mount(); await settle(2);
    await p.unmount();
    const asked = [...reads()];
    g.open({ body: structuredClone(FLEET) });
    await settle(6);
    expect(p.root.childNodes.length).toBe(0);
    expect(asked).toContain("/api/settings/fleet/raw");
    expect(reads()).toEqual(asked);                              // it stopped at the lease: the second round (M-5374) never starts
    expect(asked).not.toContain("/api/settings/provider-secrets");
  });
});

describe("#1423: a change an admin must confirm", () => {
  const VIEW = (state: string, extra: Record<string, unknown> = {}) => ({ id: "d".repeat(32), state, section: "access", requested_at: 1, requested_by: "Chrome",
    expires_at: 2, remaining_ms: 290_000, source: "web_session", summary: ["fleet access: add 9"], confirmation: { kind: "chat" }, can_withdraw: state === "pending", outcome: null, ...extra });
  const pendingAnswer = { status: 202, body: { ok: true, result: "pending_confirmation", pending_change: VIEW("pending") } };
  async function stageAccess() {
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root.querySelector(".s-row"), "Settings").click(); await settle(4);
    const input = p.root.querySelector("dialog .chips-box input");
    input.value = "9"; fire(input, "input"); await settle(2); fire(input, "keydown", { key: "Enter" }); await settle(2);
    btn(p.root.querySelector("dialog"), "Done").click(); await settle(4);
    if (!p.root.querySelector(".s-pending")) throw new Error("not staged: " + (p.root.querySelector("dialog")?.textContent ?? p.root.textContent).slice(0, 400));
  }

  it("waits in the operation with passive polls every 2 s; confirmed, the operation goes on to its one apply; the polls stop", async () => {
    let decided = false;
    routes.push(r => (r.method === "PUT" && r.url === "/api/settings/fleet/channels" ? pendingAnswer : undefined));
    routes.push(r => (r.url === `/api/settings/pending/${"d".repeat(32)}` ? { body: decided ? VIEW("applied", { outcome: { state: "applied", result: { ok: true } } }) : VIEW("pending") } : undefined));
    await stageAccess();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "performance"] });
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.advanceTimersByTimeAsync(50);
    expect(op().steps[0].status).toBe("waiting");
    expect(app.appStore.get().pendingChanges.map((x: any) => x.state)).toEqual(["pending"]);
    reqs = [];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(reqs.map(r => `${r.method} ${r.url}`)).toEqual(Array(5).fill(`GET /api/settings/pending/${"d".repeat(32)}`));
    expect(writes()).toEqual([]);                                // no apply while it waits
    decided = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(op().phase).toBe("done");
    expect(writes().filter(r => r.url === "/api/settings/apply")).toHaveLength(1);
    reqs = [];
    await vi.advanceTimersByTimeAsync(20_000);
    expect(reqs.filter(r => r.url.startsWith("/api/settings/pending"))).toEqual([]);
    expect(vi.getTimerCount(), "nothing left ticking once it is decided").toBe(0);
  }, 20_000);

  it("#2170 confirmed by its own web-verified account: applying at once (never 'waiting in chat'), the card says who, then the one apply", async () => {
    let decided = false;
    const self = VIEW("applying", { confirmation: { kind: "web" } });
    routes.push(r => (r.method === "PUT" && r.url === "/api/settings/fleet/channels" ? { status: 202, body: { ok: true, result: "pending_confirmation", pending_change: self } } : undefined));
    routes.push(r => (r.url === `/api/settings/pending/${"d".repeat(32)}` ? { body: decided ? VIEW("applied", { confirmation: { kind: "web" }, outcome: { state: "applied", result: { ok: true } } }) : self } : undefined));
    await stageAccess();
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "performance"] });
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.advanceTimersByTimeAsync(50);
    expect(op().steps[0].status).toBe("running");
    await vi.advanceTimersByTimeAsync(50);
    const card = p.root.querySelector(".pending-card");
    expect([card?.textContent.includes("Confirmed by your account as a signed-in admin"), card?.textContent.includes("confirms this in chat")]).toEqual([true, false]);
    expect(p.root.querySelector(".s-op")?.textContent).not.toContain("Waiting for confirmation");
    decided = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect([op().phase, writes().filter(r => r.url === "/api/settings/apply").length]).toEqual(["done", 1]);
  }, 20_000);

  it("refused: the operation stops, the apply is never posted, and the change is staged again", async () => {
    routes.push(r => (r.method === "PUT" && r.url === "/api/settings/fleet/channels" ? pendingAnswer : undefined));
    routes.push(r => (r.url.startsWith("/api/settings/pending/") ? { body: VIEW("rejected", { outcome: { state: "rejected", reason_code: "rejected", message: "Rejected in chat." } }) } : undefined));
    await stageAccess();
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("failed"), { timeout: 6000 });
    expect(writes().filter(r => r.url === "/api/settings/apply")).toEqual([]);
    await settle(6);
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("1");
    expect(p.root.querySelector(".s-op")?.textContent).toContain("Rejected in chat.");
  }, 10_000);

  it("Withdraw sends DELETE for the request, and its answer is what the card then says", async () => {
    routes.push(r => (r.method === "PUT" && r.url === "/api/settings/fleet/channels" ? pendingAnswer : undefined));
    routes.push(r => (r.method === "DELETE" ? { body: VIEW("rejected", { outcome: { state: "rejected", reason_code: "withdrawn", message: "Change withdrawn." } }) } : undefined));
    await stageAccess();
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(app.appStore.get().pendingChanges).toHaveLength(1));
    const card = app.appStore.get().pendingChanges[0];
    expect(typeof card.withdraw).toBe("function");
    await card.withdraw();
    expect(writes().filter(r => r.method === "DELETE").map(r => r.url)).toEqual([`/api/settings/pending/${"d".repeat(32)}`]);
    await vi.waitFor(() => expect(op().phase).toBe("failed"));
    expect(app.appStore.get().pendingChanges[0].state).toBe("rejected");
    expect(app.appStore.get().pendingChanges[0].withdraw).toBeNull();
  }, 10_000);

  it("a request still open from before a reload is followed again when Settings mounts", async () => {
    routes.push(r => (r.url === "/api/settings/pending" ? { body: [VIEW("pending")] } : undefined));
    await mount(); await settle(6);
    expect(app.appStore.get().pendingChanges.map((x: any) => x.id)).toEqual(["d".repeat(32)]);
  });

  it("M-4437 (Prism on #5169, the leader's review): with the real runner, a failed Apply's line closed with its × outside Settings leaves the unrun edit for Settings to stage again", async () => {
    // The first write is answered (refused) only after the person has left Settings: the failure lands outside it.
    const g = gate<{ status: number; body: unknown }>();
    routes.push(r => (r.method === "PATCH" && r.url.endsWith("/alpha") ? g.p : undefined));
    await mount(); await settle(6);
    await stageDescription("alpha", "A2");
    await stageDescription("beta", "B2");
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await settle(2);
    await p.unmount();
    g.open({ status: 500, body: { error: "boom" } });
    await vi.waitFor(() => expect(op()?.phase).toBe("failed"), { timeout: 8000 });
    expect(op().leftover.length).toBeGreaterThan(0);                           // alpha's failed edit and beta's unrun one
    nav.navigate("/ui/fleet");
    await p.mount(h(shell.Shell, { panels: new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }]]) }));
    await settle(6);
    const line = () => p.root.querySelector(".op-line") as any;
    expect(line()?.textContent).toContain("Settings were not applied");
    fire(line().querySelector(".op-close"), "click"); await settle(4);
    expect(line()).toBeNull();
    expect(op()?.phase).toBe("failed");                                        // the operation itself is untouched
    await p.unmount();
    nav.navigate("/settings");
    await mount(); await settle(8);
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("2 unsaved");   // Settings stages both edits again
    app.appStore.set({ opLineHidden: 0 });
  }, 15_000);

  it("M-4437 (Prism on #5169): closing a finished line hides that run only — Restart now on the same operation shows its progress (no ×) and its new result", async () => {
    const RESTART_NEEDED = { id: "job1", status: "done", targets: [{ target: "fleet", kind: "restart", status: "restart-required" }] };
    const RESTARTED = { id: "job1", status: "done", targets: [{ target: "fleet", kind: "restart", status: "done" }] };
    let restarted = false;
    const g = gate<{ body: unknown }>();
    routes.push(r => {
      if (r.method === "GET" && r.url === "/api/settings/apply/job1") return { body: restarted ? RESTARTED : RESTART_NEEDED };
      if (r.method === "POST" && r.url === "/api/settings/restart-fleet") return g.p.then((v) => { restarted = true; return v; });
      return undefined;
    });
    await mount(); await settle(6);
    await stageDescription("alpha", "A2");
    btn(p.root.querySelector(".s-pending"), "Save").click(); await settle(2);
    await p.unmount();
    await vi.waitFor(() => expect(op()?.phase).toBe("done"), { timeout: 8000 });
    nav.navigate("/ui/fleet");
    await p.mount(h(shell.Shell, { panels: new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }]]) }));
    await settle(6);
    const line = () => p.root.querySelector(".op-line") as any;
    expect(line()?.textContent).toContain("needs a restart");
    const id = op().id;
    fire(line().querySelector(".op-close"), "click"); await settle(4);
    expect(line()).toBeNull();                                                 // that finished run: closed
    // Restart now (Settings' own call) on the same operation; the person is not in Settings while it runs.
    const restarting = apply.restartFleet();
    await settle(4);
    expect(op().id).toBe(id);                                                  // the same operation, a new run
    expect(line()).not.toBeNull();                                             // its progress shows again ...
    expect(line().querySelector(".op-close")).toBeNull();                      // ... busy: no ×
    g.open({ body: { ok: true } });
    await restarting;
    await vi.waitFor(() => expect(op()?.restart).toBe("idle"), { timeout: 8000 });
    await settle(4);
    expect(line()?.textContent).toContain("Settings applied");                 // and its new result renders
    await p.unmount();
    app.appStore.set({ opLineHidden: 0 });
  }, 20_000);

  it("M-4437 (Prism on #5169): the settings line outside Settings — a clean finish hides itself; one that needs a look stays with its ×; hiding never drops the operation", async () => {
    const base = { error: null, job: null, lostJob: false, restart: "idle", leftover: [] as unknown[] };
    const step = (status: string) => ({ label: "Switch account", impact: "agent", status, error: null });
    const done = (id: number, extra: Record<string, unknown> = {}) => ({ ...base, id, phase: "done", steps: [step("done")], ...extra });
    app.appStore.set({ pendingChanges: [], settingsOp: done(10), opLineHidden: 0 });
    nav.navigate("/ui/fleet");
    const panels = new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }]]);
    // The line's own 6 s timer, held and run by hand; every other timer is real.
    const held: Array<() => void> = [], heldIds: number[] = [], cleared = new Set<number>();
    let nextId = 900_000;
    const realSetTimeout = globalThis.setTimeout, realClear = globalThis.clearTimeout;
    const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) =>
      (ms === 6000 ? (held.push(fn), heldIds.push(++nextId), nextId) : realSetTimeout(fn, ms, ...rest))) as any);
    const clearSpy = vi.spyOn(globalThis, "clearTimeout").mockImplementation(((id: any) => { if (typeof id === "number" && id > 900_000) cleared.add(id); else realClear(id); }) as any);
    const line = () => p.root.querySelector(".op-line") as any;
    try {
      await p.mount(h(shell.Shell, { panels }));
      await settle(6);
      // A clean "applied": set to leave after 6 s, with a × meanwhile.
      expect(line()?.textContent).toContain("Settings applied");
      expect(line()?.querySelector(".op-close")?.getAttribute("aria-label")).toBe("Close");
      expect(held).toHaveLength(1);
      const staleId = heldIds[0]!;
      const staleTimer = held.pop()!;
      // A newer operation fails (two steps, one never run: its edit is a leftover for Settings) before the old timer runs.
      app.appStore.set({ settingsOp: { ...base, id: 11, phase: "failed", steps: [step("failed"), step("pending")], leftover: [{ label: "Second", stageKey: "x" }] } }); await settle(4);
      expect(held).toHaveLength(0);                                            // needs a look: no timer
      expect(cleared.has(staleId)).toBe(true);                                 // the old timer was cancelled on the change
      staleTimer(); await settle(4);                                           // ... and even if it ran late
      expect(line()?.textContent).toContain("Settings were not applied");      // hides nothing newer
      fire(line().querySelector(".op-close"), "click"); await settle(4);
      expect(line()).toBeNull();                                               // the × hides the line ...
      expect(app.appStore.get().settingsOp?.id).toBe(11);                      // ... and the operation stays,
      expect(app.appStore.get().settingsOp?.leftover).toHaveLength(1);         // with the edit Settings will stage again
      // A lost job, and a watch that ended while the job still said running: not known — the lost-job words, no timer.
      app.appStore.set({ settingsOp: done(12, { lostJob: true }) }); await settle(4);
      expect(line()?.textContent).toContain("Lost track of this apply");
      expect(held).toHaveLength(0);
      app.appStore.set({ settingsOp: done(13, { job: { id: "j", status: "running", targets: [] } }) }); await settle(4);
      expect(line()?.textContent).toContain("Lost track of this apply");
      expect(held).toHaveLength(0);
      // A restart in flight is still going: no ×, no timer.
      app.appStore.set({ settingsOp: done(14, { restart: "busy" }) }); await settle(4);
      expect(line()).not.toBeNull();
      expect(line().querySelector(".op-close")).toBeNull();
      expect(held).toHaveLength(0);
      // A job that failed with no failed row, and a step with a note: things to read — no timer.
      app.appStore.set({ settingsOp: done(16, { job: { id: "j", status: "failed", targets: [] } }) }); await settle(4);
      expect(line()?.textContent).toContain("Some settings were not applied");
      expect(held).toHaveLength(0);
      app.appStore.set({ settingsOp: { ...done(17), steps: [{ ...step("done"), note: "Saved; takes effect when AgEnD restarts." }] } }); await settle(4);
      expect(held).toHaveLength(0);
      // A clean one hides itself when its timer runs — not from under focus on its link or ×: then once focus leaves.
      app.appStore.set({ settingsOp: done(18) }); await settle(4);
      expect(held).toHaveLength(1);
      const close = line().querySelector(".op-close");
      close.focus?.(); p.document.activeElement = close;
      held.pop()!(); await settle(4);
      expect(line()).not.toBeNull();                                           // focused: stays
      const out = new MiniEvent("focusout", { bubbles: true }); (out as any).relatedTarget = null; close.dispatchEvent(out); await settle(4);
      expect(line()).toBeNull();                                               // focus left: gone
      expect(app.appStore.get().settingsOp?.id).toBe(18);
      // And a plain clean one when nothing has focus.
      p.document.activeElement = p.document.body;
      app.appStore.set({ settingsOp: done(19) }); await settle(4);
      expect(held).toHaveLength(1);
      held.pop()!(); await settle(4);
      expect(line()).toBeNull();
    } finally {
      spy.mockRestore(); clearSpy.mockRestore();
      await p.unmount();
      app.appStore.set({ settingsOp: null, opLineHidden: 0 });
    }
  });

  it("the shell shows the request in any panel, and the operation as one line outside Settings", async () => {
    app.appStore.set({ pendingChanges: [{ ...VIEW("pending"), label: "Update main access", deadline: performance.now() + 60_000, withdraw: () => {}, dismiss: null }],
      settingsOp: { id: 1, phase: "writing", error: null, job: null, lostJob: false, restart: "idle", leftover: [], steps: [{ label: "Update main access", impact: "fleet", status: "waiting", error: null, pendingId: "d" }] } });
    nav.navigate("/ui/fleet");
    const panels = new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }], ["settings", { load: async () => () => h("div", { class: "panel" }, "settings") }]]);
    await p.mount(h(shell.Shell, { panels }));
    await settle(6);
    expect(p.root.querySelector(".pending-card")?.textContent).toContain("Waiting for confirmation");
    expect(p.root.querySelector(".pending-card")?.textContent).toContain("fleet access: add 9");
    expect(p.root.querySelector(".op-line")?.textContent).toContain("waiting for confirmation in chat");
    expect(p.root.querySelector(".pending-stack").className).toBe("pending-stack");      // the corner card elsewhere
    nav.navigate("/settings");
    await settle(6);
    expect(p.root.querySelector(".op-line")).toBeNull();          // Settings shows the operation itself
    // …and the request too, in its own column (alpha.2 sweep): the shell's corner card is not drawn over it.
    expect(!!p.root.querySelector(".pending-stack"), "no corner card in Settings").toBe(false);
    await p.unmount();
    app.appStore.set({ pendingChanges: [], settingsOp: null });
  });

  it("#2170 the card says 'Confirmed by your account' only for a request its own verified account confirmed", async () => {
    nav.navigate("/ui/fleet");
    const panels = new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }]]);
    const says = async (confirmation: string) => {
      app.appStore.set({ pendingChanges: [{ ...VIEW("applied", { confirmation: { kind: confirmation } }), label: "Update main access", deadline: performance.now() + 60_000, withdraw: null, dismiss: null }] });
      await settle(4);
      return p.root.querySelector(".pending-card")?.textContent.includes("Confirmed by your account");
    };
    await p.mount(h(shell.Shell, { panels }));
    expect([await says("web"), await says("chat"), await says("host_cli")]).toEqual([true, false, false]);
    await p.unmount();
    app.appStore.set({ pendingChanges: [], settingsOp: null });
  });

  it("alpha.2 sweep: in Settings the request card sits in the column, right under the operation", async () => {
    app.appStore.set({ pendingChanges: [{ ...VIEW("pending"), label: "Update main access", deadline: performance.now() + 60_000, withdraw: () => {}, dismiss: null }],
      settingsOp: { id: 1, phase: "writing", error: null, job: null, lostJob: false, restart: "idle", leftover: [], steps: [{ label: "Update main access", impact: "fleet", status: "waiting", error: null, pendingId: "d" }] } });
    await mount("bots", "settings:bots|inline|en"); await settle(6);
    const stack = p.root.querySelector(".col > .pending-stack");
    expect(!!stack, "in the column").toBe(true);
    expect(stack.className).toBe("pending-stack inline");
    expect(stack.querySelector(".pending-card").textContent).toContain("Waiting for confirmation");
    const col = [...p.root.querySelector(".col").children];
    expect(col.indexOf(stack) - col.indexOf(p.root.querySelector(".col > .s-op")), "right after the operation").toBe(1);
    await p.unmount();
    app.appStore.set({ pendingChanges: [], settingsOp: null });
  });
});

describe("#2168: a request that starts waiting is brought into view in Settings", () => {
  it("once per request, in the column (a phone applied far down the list); the corner card elsewhere never scrolls the page", async () => {
    const proto = Object.getPrototypeOf(p.root.ownerDocument.createElement("section"));       // the element class's own
    const had = Object.getOwnPropertyDescriptor(proto, "scrollIntoView");
    const calls: Array<{ id: string | null; opts: unknown }> = [];
    proto.scrollIntoView = function (this: any, opts: unknown) { calls.push({ id: this.getAttribute?.("data-pending") ?? null, opts }); };
    try {
      const pending = (id: string) => ({ id, state: "pending", section: "access", requested_at: 1, requested_by: "Chrome", expires_at: 2, source: "web_session",
        summary: ["DELETE /api/settings/fleet/instances/beta", "fleet.instances.beta: deleted"], confirmation: { kind: "chat" }, outcome: null,
        label: "Delete beta", deadline: performance.now() + 60_000, withdraw: () => {}, dismiss: null });
      app.appStore.set({ pendingChanges: [pending("d".repeat(32))] });
      await mount("agents", "settings:agents|scroll|en"); await settle(6);
      expect(calls).toEqual([{ id: "d".repeat(32), opts: { block: "nearest", behavior: "smooth" } }]);
      app.appStore.set({ pendingChanges: [{ ...pending("d".repeat(32)) }] }); await settle(4);
      expect(calls.length, "the same request again: not scrolled to again").toBe(1);
      app.appStore.set({ pendingChanges: [pending("d".repeat(32)), pending("e".repeat(32))] }); await settle(4);
      expect(calls.map(c => c.id), "a new one is").toEqual(["d".repeat(32), "e".repeat(32)]);
      await p.unmount();
      // Outside Settings the card sits in the corner, over the page: nothing scrolls.
      calls.length = 0;
      app.appStore.set({ pendingChanges: [pending("f".repeat(32))] });
      nav.navigate("/ui/fleet");
      const panels = new Map([["fleet", { load: async () => () => h("div", { class: "panel" }, "fleet") }]]);
      await p.mount(h(shell.Shell, { panels })); await settle(6);
      expect(!!p.root.querySelector(".pending-card"), "the corner card is drawn").toBe(true);
      expect(calls).toEqual([]);
      await p.unmount();
    } finally {
      if (had) Object.defineProperty(proto, "scrollIntoView", had); else delete proto.scrollIntoView;
      app.appStore.set({ pendingChanges: [], settingsOp: null });
    }
  });
});

describe("the other ways in: Developer YAML and the setup wizard hand over to the same runner", () => {
  it("alpha.2 sweep: the toolbar keeps a name on its icon buttons, and the editor scrolls instead of wrapping", async () => {
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    const bar = p.root.querySelector(".s-dev-bar");
    const labelled = [...bar.querySelectorAll("button")].filter(b => b.querySelector(".lbl"));
    // Below 480px .lbl is screen-reader only: the title is what a pointer sees, the label what a reader hears.
    expect(labelled.map(b => [b.getAttribute("title"), b.querySelector(".lbl").textContent])).toEqual([["Copy", "Copy"], ["Download these settings", "Download these settings"]]);
    btn(p.root.querySelector(".s-dev"), "Edit").click(); await settle(2);
    expect(p.root.querySelector("textarea.s-yaml").getAttribute("wrap")).toBe("off");
  });

  /** Advanced → Developer: the model as JSON, edited by `change`, then the editor's Apply. */
  async function applyModel(change: (m: any) => void) {
    btn(p.root.querySelector(".s-dev"), "JSON").click(); await settle(2);
    if (!p.root.querySelector("textarea.s-yaml")) { btn(p.root.querySelector(".s-dev"), "Edit").click(); await settle(2); }
    const ta = p.root.querySelector("textarea.s-yaml");
    const model = JSON.parse(ta.value);
    change(model);
    ta.value = JSON.stringify(model); fire(ta, "input"); await settle(2);
    btn(p.root.querySelector(".s-dev"), "Apply").click(); await settle(4);
  }
  const editAgents = (m: any) => { m.instances.alpha.description = "A3"; delete m.instances.beta; m.instances.gamma = { working_directory: "/w/g" }; };

  it("M-4386 (Prism #5128): a YAML value the editor cannot read as fleet.yaml does is refused in words, and nothing is staged", async () => {
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    btn(p.root.querySelector(".s-dev"), "YAML").click(); await settle(2);
    if (!p.root.querySelector("textarea.s-yaml")) { btn(p.root.querySelector(".s-dev"), "Edit").click(); await settle(2); }
    const ta = p.root.querySelector("textarea.s-yaml");
    ta.value = ta.value.replace(/allowed_users:\n(\s+)- "?7"?/, 'allowed_users:\n$1- "\\q7"'); fire(ta, "input"); await settle(2);
    expect(ta.value).toContain('"\\q7"');
    btn(p.root.querySelector(".s-dev"), "Apply").click(); await settle(4);
    expect(p.root.querySelector(".s-dev .feedback")?.textContent).toContain(`The editor can't read "\\q7" reliably.`);
    expect(p.root.querySelector(".s-pending")).toBeNull();
    expect(writes()).toEqual([]);
  });

  it("Developer (#2347): Apply stages the edit in the Save bar — nothing written; Save writes it in order, then one apply", async () => {
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    await applyModel(editAgents);
    expect(writes()).toEqual([]);
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("3 unsaved change(s)");
    // The editor keeps the edit while it waits, and says where it went.
    expect(JSON.parse(p.root.querySelector("textarea.s-yaml").value).instances.gamma).toEqual({ working_directory: "/w/g" });
    expect(p.root.querySelector(".s-dev .feedback")?.textContent).toContain("In the Save bar: 3 change(s) to fleet.yaml");
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 6000 });
    // #1408 step 5: only what the edit changed — the untouched defaults and channels are not written again.
    expect(writes().map(r => `${r.method} ${r.url}`)).toEqual(["PATCH /api/settings/fleet/instances/alpha",
      "POST /api/settings/fleet/instances/gamma", "DELETE /api/settings/fleet/instances/beta", "POST /api/settings/apply"]);
    await settle(6);
    expect(p.root.querySelector(".s-pending")).toBeNull();
    expect(p.root.querySelector("textarea.s-yaml"), "a Save that went through leaves the editor on what is in force").toBeNull();
  }, 10_000);

  it("Developer (#2347): Apply again replaces the staged edit; an edit back to what is in force stages nothing", async () => {
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    await applyModel(editAgents);
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("3 unsaved change(s)");
    await applyModel((m) => { m.instances.gamma = undefined; delete m.instances.gamma; m.instances.beta = { working_directory: "/w/b", description: "B" }; });
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("1 unsaved change(s)");
    await applyModel((m) => { m.instances.alpha.description = "A"; });
    expect(p.root.querySelector(".s-pending")).toBeNull();
    expect(p.root.querySelector(".s-dev .feedback")?.textContent).toContain("Nothing to change.");
    expect(writes()).toEqual([]);
  });

  it("Developer (#2347): while the edit waits, the forms that write the same settings are off; Discard drops it and they are back", async () => {
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    await applyModel(editAgents);
    nav.navigate("/settings/agents");
    await mount("agents", "settings:agents|2|en"); await settle(6);
    const lock = p.root.querySelector(".s-yaml-lock");
    expect(lock.disabled).toBe(true);
    expect(lock.querySelector(".s-yaml-lock-note")?.textContent).toContain("An unsaved fleet.yaml edit (Advanced) writes these settings");
    expect(lock.querySelector(".s-yaml-lock-note a")?.getAttribute("href")).toBe("/settings/advanced");
    expect(btn(p.root.querySelector(".panel-actions"), "Setup wizard").disabled, "the wizard writes a connection and an agent").toBe(true);
    for (const [section, nk] of [["agent-defaults", "settings:agent-defaults|3|en"], ["chat", "settings:chat|4|en"]] as const) {
      nav.navigate(`/settings/${section}`);
      await mount(section, nk); await settle(6);
      expect(p.root.querySelector(".s-yaml-lock")?.disabled, section).toBe(true);
    }
    // Web settings are not in the editor's model: they stay editable beside it.
    expect(p.root.querySelectorAll(".s-yaml-lock").length).toBe(1);
    btn(p.root.querySelector(".s-pending"), "Discard").click(); await settle(6);
    expect(p.root.querySelector(".s-yaml-lock")?.disabled).toBe(false);
    expect(p.root.querySelector(".s-yaml-lock-note")).toBeNull();
    nav.navigate("/settings/advanced");
    await mount("advanced", "settings:advanced|5|en"); await settle(6);
    expect(p.root.querySelector("textarea.s-yaml"), "Discard leaves the editor on what is in force").toBeNull();
    expect(p.root.querySelector(".s-dev pre.s-yaml")?.textContent).toContain("beta");
    expect(writes()).toEqual([]);
  });

  it("Developer (#2347): \"Edit in Settings\" from Details opens no agent dialog while the edit waits — after Discard it does", async () => {
    const req = await import("/ui/js/settings-request.js");
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    await applyModel(editAgents);
    req.requestAgentSettings("alpha", "agent");
    nav.navigate("/settings/agents");
    await mount("agents", "settings:agents|2|en"); await settle(6);
    expect(p.root.querySelector("dialog")).toBeNull();
    btn(p.root.querySelector(".s-pending"), "Discard").click(); await settle(6);
    req.requestAgentSettings("alpha", "agent");
    await mount("agents", "settings:agents|3|en"); await settle(6);
    expect(p.root.querySelector("dialog #ag-desc"), "the control: the same request opens the dialog").toBeTruthy();
  });

  it("Developer (#2347, Fable r1): no setup wizard while the edit waits — not from a request elsewhere, not from Settings' own first-run card; after Discard it opens", async () => {
    const T = await import("/assets/ui-toast.js");
    const FR = await import("/ui/js/first-run.js");
    FR.resetFirstRun();
    const was = app.appStore.get();
    app.appStore.set({ ready: true, connections: 0 });                          // a web-only fleet: the card is shown
    const tree = (section: string, key: string, withCard: boolean) =>
      h("div", {}, h(S.SettingsPanel, { route: { panel: "settings", section }, navKey: key }), withCard ? h(FR.FirstRunCard, {}) : null, h(T.Toasts, {}));
    try {
      await p.mount(tree("advanced", "settings:advanced|1|en", true)); await settle(6);
      await applyModel(editAgents);
      // The toast store outlives a test: count this one's own.
      const said = () => p.root.querySelectorAll(".toast").filter((x: any) => x.textContent.includes("An unsaved fleet.yaml edit")).length;
      const before = said();
      // "Connect a chat app" on another page: a wizard request, taken when Settings is shown again.
      btn(p.root.querySelector(".first-run"), "Connect a chat app").click(); await settle(2);
      await p.mount(tree("chat", "settings:chat|2|en", false)); await settle(6);
      expect(p.root.querySelector("dialog"), "the request is refused").toBeNull();
      expect(said() - before, "and says why").toBe(1);
      // Settings' own first-run card sits outside the lock: its Connect is refused too.
      btn(p.root.querySelector(".p-settings .first-run"), "Connect a chat app").click(); await settle(4);
      expect(p.root.querySelector("dialog")).toBeNull();
      expect(said() - before).toBe(2);
      btn(p.root.querySelector(".s-pending"), "Discard").click(); await settle(6);
      btn(p.root.querySelector(".p-settings .first-run"), "Connect a chat app").click(); await settle(6);
      expect(p.root.querySelector("dialog"), "the control: the wizard opens once the edit is gone").toBeTruthy();
    } finally {
      app.appStore.set({ ready: was.ready, connections: was.connections });
      FR.resetFirstRun();
    }
  });

  it("Developer (#2347): the forms' unsaved changes to the same settings come first — Edit and Apply wait for their Save", async () => {
    await mount("agents", "settings:agents|1|en"); await settle(6);
    await stageDescription("alpha", "A2");
    nav.navigate("/settings/advanced");
    await mount("advanced", "settings:advanced|2|en"); await settle(6);
    const edit = btn(p.root.querySelector(".s-dev"), "Edit");
    expect(edit.disabled).toBe(true);
    expect(p.root.querySelector(".s-dev-blocked")?.textContent).toContain("Save or discard the unsaved changes to agents, shared agent settings or connections first");
    // A form's change that writes something else (You, Web) does not hold the editor.
    btn(p.root.querySelector(".s-pending"), "Discard").click(); await settle(6);
    expect(btn(p.root.querySelector(".s-dev"), "Edit").disabled).toBe(false);
    expect(p.root.querySelector(".s-dev-blocked")).toBeNull();
    expect(writes()).toEqual([]);
  });

  it("Developer (#2347): a Save that does not land all of the edit brings the rest back to the bar, and the editor back to the edit", async () => {
    routes.push(r => (r.method === "DELETE" && r.url.endsWith("/beta") ? { status: 409, body: { error: "settings_changed" } } : undefined));
    await mount("advanced", "settings:advanced|1|en"); await settle(6);
    await applyModel(editAgents);
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("failed"), { timeout: 6000 });
    await settle(8);
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("1 unsaved change(s)");
    const ta = p.root.querySelector("textarea.s-yaml");
    expect(ta, "the editor shows the edit again").toBeTruthy();
    expect(JSON.parse(ta.value).instances.beta).toBeUndefined();
  }, 10_000);

  it("the wizard: the commit (a write an admin may confirm), then the ordinary apply — one, owned by the app — and the token only in the commit", async () => {
    routes.push(r => {
      if (r.url === "/api/settings/quickstart/environment") return { body: { backends: ["codex"], channels: [], has_fleet: true } };
      if (r.url === "/api/settings/quickstart/probe" && r.body?.action === "verify") return { body: { identity: { valid: true, username: "bot" } } };
      if (r.url === "/api/settings/quickstart/plan") return { body: { channel: { type: "telegram" }, instance: { name: "agent-1", working_directory: "/w", backend: "codex" }, env_keys: ["AGEND_BOT_TOKEN"], warnings: [] } };
      if (r.url === "/api/settings/quickstart/commit") return { body: { ok: true, secret_mode_ok: true } };
      return undefined;
    });
    await mount(); await settle(6);
    btn(p.root.querySelector(".panel-actions"), "Setup wizard").click(); await settle(6);
    const d = () => p.root.querySelector("dialog");
    const type = async (sel: string, v: string) => { const i = d().querySelector(sel); i.value = v; fire(i, "input"); await settle(2); };
    await type("#wz-wd", "/w");
    btn(d(), "Next").click(); await settle(2);
    btn(d(), "Next").click(); await settle(2);
    await type("#wz-user", "42"); await type("#wz-token", "fake-wizard-token");
    btn(d(), "Verify").click(); await settle(6);
    btn(d(), "Next").click(); await settle(6);
    btn(d(), "Create and start").click();
    await vi.waitFor(() => expect(op()?.phase).toBe("done"), { timeout: 6000 });
    const w = writes().filter(r => r.url !== "/api/settings/quickstart/probe" && r.url !== "/api/settings/quickstart/plan");
    expect(w.map(r => `${r.method} ${r.url}`)).toEqual(["POST /api/settings/quickstart/commit", "POST /api/settings/apply"]);
    expect(w[0]!.body.token).toBe("fake-wizard-token");
    expect(w[0]!.key).toBeTruthy();
    expect(JSON.stringify(writes().filter(r => r.url === "/api/settings/apply"))).not.toContain("fake-wizard-token");
    expect(p.root.querySelector("dialog")).toBeNull();
  }, 10_000);
});

// ── #1453 review: ownership through every way in, and requests that cannot go backwards ──

describe("#1453 review", () => {
  const VIEW = (state: string, extra: Record<string, unknown> = {}) => ({ id: "f".repeat(32), state, section: "access", requested_at: 1, requested_by: "Chrome",
    expires_at: 2, remaining_ms: 290_000, source: "web_session", summary: ["x"], confirmation: { kind: "chat" }, can_withdraw: state === "pending", outcome: null, ...extra });
  const THREE = [
    { id: "prior", type: "discord", bot_token_env: "A", access: { mode: "locked", allowed_users: ["1"] } },
    { id: "main", type: "discord", bot_token_env: "B", access: { mode: "locked", allowed_users: ["2"] } },
    { id: "persona", type: "telegram", bot_token_env: "C", access: { mode: "locked", allowed_users: ["3"] } },
  ];
  const rowNamed = (label: string) => p.root.querySelectorAll(".s-row").find((r: any) => r.textContent.includes(label));
  const reloadPanel = async () => { app.appStore.set({ pendingChanges: [{ id: "r".repeat(32), state: "applied" }] }); await settle(8); app.appStore.set({ pendingChanges: [] }); await settle(2); };

  it("1. a connection's dialog stays that connection's when the list changes under it; gone, it closes", async () => {
    let channels: any[] = THREE;
    routes.push(r => (r.url === "/api/settings/fleet/raw" ? { body: { ...structuredClone(FLEET), channels: structuredClone(channels) } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    routes.push(r => (r.url === "/api/settings/quickstart/probe" && r.body?.action === "verify" ? { body: { identity: { valid: true, username: "main_bot" } } } : undefined));
    btn(rowNamed("main"), "Settings").click(); await settle(4);
    btn(p.root.querySelector("dialog"), "Replace").click(); await settle(2);
    const token = p.root.querySelector("#bot-token");
    token.value = "fake-main-token"; fire(token, "input"); await settle(2);
    btn(p.root.querySelector("dialog .token-field"), "Verify").click(); await settle(4);
    channels = THREE.filter(c => c.id !== "prior");                 // main moves from index 1 to 0, persona to 1
    await reloadPanel();
    expect(p.root.querySelector("dialog")?.textContent).toContain("main");
    btn(p.root.querySelector("dialog"), "Stage the new token").click(); await settle(2);
    p.root.querySelector("dialog .dlg-x").click(); await settle(4);
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(reqs.some(r => r.url.endsWith("/secret/verify"))).toBe(true));
    expect(reqs.filter(r => r.url.endsWith("/secret/verify")).map(r => r.url)).toEqual(["/api/settings/connections/main/secret/verify"]);
    // And when the connection is gone, its dialog (and the draft in it) goes too.
    await vi.waitFor(() => expect(op().phase).not.toBe("writing"), { timeout: 5000 });
    btn(rowNamed("persona"), "Settings").click(); await settle(4);
    expect(p.root.querySelector("dialog")).not.toBeNull();
    channels = THREE.filter(c => c.id !== "persona");
    await reloadPanel();
    expect(p.root.querySelector("dialog")).toBeNull();
  }, 15_000);

  it("2. the wizard hands its commit and the apply to the app before the commit is sent; with another Apply running it sends nothing", async () => {
    const commit = gate<{ body: unknown }>();
    routes.push(r => {
      if (r.url === "/api/settings/quickstart/environment") return { body: { backends: ["codex"], channels: [], has_fleet: true } };
      if (r.url === "/api/settings/quickstart/probe") return { body: { identity: { valid: true, username: "bot" } } };
      if (r.url === "/api/settings/quickstart/plan") return { body: { channel: { type: "telegram" }, instance: { name: "agent-1", working_directory: "/w", backend: "codex" }, env_keys: [], warnings: [] } };
      if (r.url === "/api/settings/quickstart/commit") return commit.p;
      return undefined;
    });
    const walk = async () => {
      btn(p.root.querySelector(".panel-actions"), "Setup wizard").click(); await settle(6);
      const d = () => p.root.querySelector("dialog");
      const type = async (sel: string, v: string) => { const i = d().querySelector(sel); i.value = v; fire(i, "input"); await settle(2); };
      await type("#wz-wd", "/w"); btn(d(), "Next").click(); await settle(2); btn(d(), "Next").click(); await settle(2);
      await type("#wz-user", "42"); await type("#wz-token", "fake-wizard-token"); btn(d(), "Verify").click(); await settle(6); btn(d(), "Next").click(); await settle(6);
      btn(d(), "Create and start").click(); await settle(2);
    };
    await mount(); await settle(6);
    // Another Apply in hand: the wizard says so and sends no commit.
    const held = gate<{ body: unknown }>();
    routes.push(r => (r.url === "/api/settings/fleet/instances/zeta" ? held.p : undefined));
    apply.startOperation([{ label: "z", impact: "now", request: { method: "PATCH", url: "/api/settings/fleet/instances/zeta", body: {} } }]);
    await walk();
    expect(p.root.querySelector("dialog")?.textContent).toContain("An Apply is still running");
    expect(reqs.filter(r => r.url === "/api/settings/quickstart/commit")).toEqual([]);
    p.root.querySelector("dialog .dlg-x").click(); await settle(2);
    held.open({ body: { ok: true } });
    await vi.waitFor(() => expect(apply.operationActive()).toBe(false), { timeout: 5000 });
    // Free: owned by the app the moment it is pressed — before the commit has answered.
    await walk();
    expect(apply.operationActive()).toBe(true);
    expect(winEvent("beforeunload").defaultPrevented).toBe(true);
    expect(apply.startOperation([])).toBe(false);
    commit.open({ body: { ok: true, secret_mode_ok: true } });
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 6000 });
    expect(writes().filter(r => r.url === "/api/settings/apply")).toHaveLength(2);   // zeta's, then the wizard's
  }, 20_000);

  it("3. a restart owns the operation from the press until its watch ends: nothing else can start, Apply stays off", async () => {
    const restart = gate<{ status: number; body: unknown }>();
    const REQ = { id: "job1", status: "done", targets: [{ target: "fleet", kind: "cold", status: "restart-required" }] };
    routes.push(r => {
      if (r.url === "/api/settings/apply" && r.method === "POST") return { body: REQ };
      if (r.url === "/api/settings/apply/job1") return { body: REQ };
      if (r.url === "/api/settings/restart-fleet") return restart.p;
      return undefined;
    });
    await mount(); await settle(6);
    apply.startOperation([]);
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    await settle(4);
    btn(p.root.querySelector(".s-op"), "Restart AgEnD").click(); await settle(2);
    expect(apply.operationActive()).toBe(true);
    expect(apply.startOperation([])).toBe(false);
    await stageDescription("alpha", "A9");
    expect(btn(p.root.querySelector(".s-pending"), "Save").disabled).toBe(true);
    routes.unshift(r => (r.url === "/api/settings/apply/job1" ? { body: JOB_DONE } : undefined));
    restart.open({ status: 202, body: { job_id: "job1", restarting: true } });
    await vi.waitFor(() => expect(apply.operationActive()).toBe(false), { timeout: 6000 });
    expect(op().job.status).toBe("done");
    expect(writes().filter(r => r.url === "/api/settings/restart-fleet")).toHaveLength(1);
  }, 15_000);

  it("4. an older 'pending' read that answers after Withdraw's 'rejected' does not bring the request back", async () => {
    const poll = gate<{ body: unknown }>();
    let polled = false;
    routes.push(r => (r.method === "GET" && r.url.startsWith("/api/settings/pending/") && !polled ? (polled = true, poll.p) : undefined));
    routes.push(r => (r.method === "DELETE" ? { body: VIEW("rejected", { outcome: { state: "rejected", reason_code: "withdrawn", message: "Change withdrawn." } }) } : undefined));
    vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "performance"] });
    const done = confirmMod.track(VIEW("pending"), "x");
    await vi.advanceTimersByTimeAsync(2_100);                      // the poll is on its way
    expect(polled).toBe(true);
    await app.appStore.get().pendingChanges[0].withdraw();
    expect(app.appStore.get().pendingChanges[0].state).toBe("rejected");
    poll.open({ body: VIEW("pending") });
    await vi.advanceTimersByTimeAsync(10);
    expect(app.appStore.get().pendingChanges[0].state).toBe("rejected");
    expect((await done).state).toBe("rejected");
  });

  it("4b. a reload's list that answers after Withdraw (no per-request order there) cannot bring the request back either", async () => {
    const list = gate<{ body: unknown }>();
    routes.push(r => (r.method === "GET" && r.url === "/api/settings/pending" ? list.p : undefined));
    routes.push(r => (r.method === "DELETE" ? { body: VIEW("rejected", { outcome: { state: "rejected", reason_code: "withdrawn", message: "Change withdrawn." } }) } : undefined));
    confirmMod.track(VIEW("pending"), "x");
    const attached = confirmMod.attach();                         // asked before the Withdraw...
    await app.appStore.get().pendingChanges[0].withdraw();
    list.open({ body: [VIEW("pending")] });                       // ...answered after it
    await attached; await settle(2);
    expect(app.appStore.get().pendingChanges.map((x: any) => x.state)).toEqual(["rejected"]);
  });

  it("5. a write whose answer was lost goes back with its key, and the retry rejoins it; a refused one gets a new key", async () => {
    let n = 0;
    routes.push(r => (r.method === "PATCH" && r.url.endsWith("/alpha") && n++ === 0 ? Promise.reject(new TypeError("Failed to fetch")) as never : undefined));
    await mount(); await settle(6);
    await stageDescription("alpha", "A2");
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("failed"), { timeout: 5000 });
    await settle(6);
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    const patches = writes().filter(r => r.method === "PATCH");
    expect(patches).toHaveLength(2);
    expect(patches[1]!.key).toBe(patches[0]!.key);
    expect(patches[1]!.body).toEqual(patches[0]!.body);
    // Refused (a 400): the retry is a new request, with a new key.
    reqs = [];
    let m = 0;
    routes.unshift(r => (r.method === "PATCH" && r.url.endsWith("/beta") && m++ === 0 ? { status: 400, body: { error: "invalid" } } : undefined));
    await stageDescription("beta", "B2");
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("failed"), { timeout: 5000 });
    await settle(6);
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    const b = writes().filter(r => r.method === "PATCH");
    expect(b).toHaveLength(2);
    expect(b[1]!.key).not.toBe(b[0]!.key);
  }, 20_000);

  it("6. an accepted answer that cannot be read is not 'done': the operation stops before the next write and the apply", async () => {
    routes.push(r => (r.method === "PATCH" && r.url.endsWith("/alpha") ? { status: 202, body: UNREADABLE } : undefined));
    await mount(); await settle(6);
    await stageDescription("alpha", "A2");
    await stageDescription("beta", "B2");
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("failed"), { timeout: 5000 });
    expect(writes().map(r => `${r.method} ${r.url}`)).toEqual(["PATCH /api/settings/fleet/instances/alpha"]);
    expect(op().steps.map((s: any) => s.status)).toEqual(["failed", "skipped"]);
    // It goes back staged with its key: asking again rejoins whatever the server holds.
    const first = writes()[0]!.key;
    await settle(6);
    routes.length = 0;
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    expect(writes().filter(r => r.method === "PATCH" && r.url.endsWith("/alpha")).map(r => r.key)).toEqual([first, first]);
  }, 15_000);

  it("7. a binding verification that answers after its dialog went asks nothing and writes nothing", async () => {
    const verify = gate<{ body: unknown }>();
    routes.push(r => (r.url.endsWith("/binding/verify") ? verify.p : undefined));
    let asked = 0;
    (globalThis as any).confirm = () => { asked++; return true; };
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root.querySelector(".s-row"), "Settings").click(); await settle(4);
    btn(p.root.querySelector("dialog"), "Verify the new binding").click(); await settle(2);
    p.root.querySelector("dialog .dlg-x").click(); await settle(2);
    nav.navigate("/ui/fleet"); await p.unmount();
    verify.open({ body: { verification_id: "v1", probe: { group_name: "G" } } });
    await settle(8);
    expect(asked).toBe(0);
    expect(writes().filter(r => r.url.endsWith("/binding/apply"))).toEqual([]);
  });

  it("9. each provider key owns only its own button: a second provider finishing never unlocks the first", async () => {
    const p1 = gate<{ body: unknown }>();
    routes.push(r => {
      if (r.url === "/api/settings/provider-secrets") return { body: [{ id: "p1", display_name: "One", verifier: "available", token_present: false }, { id: "p2", display_name: "Two", verifier: "available", token_present: false }] };
      if (r.url === "/api/settings/secrets/p1/verify") return p1.p;
      if (r.url === "/api/settings/secrets/p2/verify") return { status: 400, body: { error: "bad key" } };
      return undefined;
    });
    await mount("accounts", "settings:accounts|1|en"); await settle(6);
    const keyRow = (name: string) => p.root.querySelectorAll(".s-key").find((k: any) => k.textContent.includes(name));
    const enter = async (name: string, v: string) => { const i = keyRow(name).querySelector("input"); i.value = v; fire(i, "input"); await settle(2); btn(keyRow(name), "Verify & apply").click(); await settle(4); };
    await enter("One", "fake-one");
    expect(btn(keyRow("One"), "Verify & apply").disabled).toBe(true);
    await enter("Two", "fake-two");
    await settle(4);
    expect(btn(keyRow("Two"), "Verify & apply").disabled).toBe(false);
    expect(btn(keyRow("One"), "Verify & apply").disabled).toBe(true);
    const i = keyRow("One").querySelector("input"); i.value = "fake-one-again"; fire(i, "input"); await settle(2);
    btn(keyRow("One"), "Verify & apply").click(); await settle(4);
    expect(reqs.filter(r => r.url === "/api/settings/secrets/p1/verify")).toHaveLength(1);
    p1.open({ status: 400, body: { error: "bad" } } as any);
    await settle(6);
    expect(btn(keyRow("One"), "Verify & apply").disabled).toBe(false);
  });
});

describe("#1453 review r2", () => {
  const VIEW = (state: string, id = "a".repeat(32)) => ({ id, state, section: "access", requested_at: 1, requested_by: "Chrome", expires_at: 2, remaining_ms: 290_000,
    source: "web_session", summary: ["x"], confirmation: { kind: "chat" }, can_withdraw: state === "pending",
    outcome: state === "pending" ? null : { state, reason_code: "withdrawn", message: "Change withdrawn." } });

  it("1. a 202 whose request id is empty is unknown, not done: nothing after it is written, and its key is kept", async () => {
    routes.push(r => (r.method === "PATCH" && r.url.endsWith("/alpha")
      ? { status: 202, body: { ok: true, result: "pending_confirmation", pending_change: { ...VIEW("pending"), id: "" } } } : undefined));
    await mount(); await settle(6);
    await stageDescription("alpha", "A2");
    await stageDescription("beta", "B2");
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("failed"), { timeout: 5000 });
    expect(writes().map(r => `${r.method} ${r.url}`)).toEqual(["PATCH /api/settings/fleet/instances/alpha"]);
    expect(app.appStore.get().pendingChanges ?? []).toEqual([]);
    const first = writes()[0]!.key;
    await settle(6); routes.length = 0;
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    expect(writes().filter(r => r.method === "PATCH" && r.url.endsWith("/alpha")).map(r => r.key)).toEqual([first, first]);
  }, 15_000);

  it("2. withdrawn, then dismissed: a reload's list that answers late does not bring the card back", async () => {
    const list = gate<{ body: unknown }>();
    routes.push(r => (r.method === "GET" && r.url === "/api/settings/pending" ? list.p : undefined));
    routes.push(r => (r.method === "DELETE" ? { body: VIEW("rejected") } : undefined));
    confirmMod.track(VIEW("pending"), "x");
    const attached = confirmMod.attach();
    await app.appStore.get().pendingChanges[0].withdraw();
    app.appStore.get().pendingChanges[0].dismiss();
    expect(app.appStore.get().pendingChanges).toEqual([]);
    list.open({ body: [VIEW("pending")] });
    await attached; await settle(2);
    expect(app.appStore.get().pendingChanges).toEqual([]);
    // Control: a request never seen decided is still picked up from the list.
    const list2 = gate<{ body: unknown }>();
    routes.unshift(r => (r.method === "GET" && r.url === "/api/settings/pending" ? list2.p : undefined));
    const again = confirmMod.attach();
    list2.open({ body: [VIEW("pending", "b".repeat(32))] });
    await again; await settle(2);
    expect(app.appStore.get().pendingChanges.map((x: any) => x.id)).toEqual(["b".repeat(32)]);
  });

  it("3. a provider key verified after its card was unmounted (AI accounts → Agent defaults → AI accounts; AGEND-288: the keys are in AI accounts) is never applied over the key entered since", async () => {
    const verifyA = gate<{ body: unknown }>();
    let verifies = 0;
    routes.push(r => {
      if (r.url === "/api/settings/provider-secrets") return { body: [{ id: "p1", display_name: "One", verifier: "available", token_present: true }] };
      if (r.url === "/api/settings/secrets/p1/verify") return verifies++ === 0 ? verifyA.p : { body: { verification_id: "vB" } };
      if (r.url === "/api/settings/secrets/p1/apply") return { body: { result: "reloaded" } };
      return undefined;
    });
    await mount("accounts", "settings:accounts|1|en"); await settle(6);
    const enter = async (v: string) => {
      const row = p.root.querySelector(".s-key");
      const i = row.querySelector("input"); i.value = v; fire(i, "input"); await settle(2);
      btn(row, "Verify & apply").click(); await settle(4);
    };
    await enter("fake-key-a");
    await mount("agent-defaults", "settings:agent-defaults|2|en"); await settle(4);
    await mount("accounts", "settings:accounts|3|en"); await settle(6);
    await enter("fake-key-b");
    await vi.waitFor(() => expect(writes().filter(r => r.url === "/api/settings/secrets/p1/apply")).toHaveLength(1));
    verifyA.open({ body: { verification_id: "vA" } });
    await settle(8);
    const applies = writes().filter(r => r.url === "/api/settings/secrets/p1/apply");
    expect(applies.map(r => r.body.verification_id)).toEqual(["vB"]);
  });

  it("4. the frame its connection is gone in, a binding verification that answers asks nothing and writes nothing", async () => {
    const dialogs = await import("/ui/js/settings-dialogs.js");
    const model = await import("/ui/js/settings-model.js");
    const verify = gate<{ body: unknown }>();
    routes.push(r => (r.url.endsWith("/binding/verify") ? verify.p : undefined));
    let asked = 0;
    (globalThis as any).confirm = () => { asked++; return true; };
    const ctxFor = (channels: unknown[]) => ({ fleet: { ...FLEET, channels }, schema: model.DEFAULT_SCHEMA, reload() {}, stage() {}, stageChannels() {}, channelType: () => "discord" });
    // onClose does nothing: the dialog stays mounted with its lease alive, as in the frame before the parent closes it.
    await p.mount(h(dialogs.BotDialog, { id: "main", ctx: ctxFor(FLEET.channels), onClose() {} })); await settle(4);
    btn(p.root.querySelector("dialog"), "Verify the new binding").click(); await settle(2);
    await p.mount(h(dialogs.BotDialog, { id: "main", ctx: ctxFor([]), onClose() {} })); await settle(2);
    expect(p.root.querySelector("dialog")).toBeNull();
    verify.open({ body: { verification_id: "v1", probe: { group_name: "G" } } });
    await settle(6);
    expect(asked).toBe(0);
    expect(writes().filter(r => r.url.endsWith("/binding/apply"))).toEqual([]);
  });

  it("4b. gone, then back (the same id): the flow that saw it go stays revoked; a new one can run", async () => {
    const dialogs = await import("/ui/js/settings-dialogs.js");
    const model = await import("/ui/js/settings-model.js");
    const verify = gate<{ body: unknown }>();
    let first = true;
    routes.push(r => (r.url.endsWith("/binding/verify") ? (first ? (first = false, verify.p) : { body: { verification_id: "v2", probe: { group_name: "G" } } }) : undefined));
    let asked = 0;
    (globalThis as any).confirm = () => { asked++; return true; };
    const ctxFor = (channels: unknown[]) => ({ fleet: { ...FLEET, channels }, schema: model.DEFAULT_SCHEMA, reload() {}, stage() {}, stageChannels() {}, channelType: () => "discord" });
    await p.mount(h(dialogs.BotDialog, { id: "main", ctx: ctxFor(FLEET.channels), onClose() {} })); await settle(4);
    btn(p.root.querySelector("dialog"), "Verify the new binding").click(); await settle(2);
    await p.mount(h(dialogs.BotDialog, { id: "main", ctx: ctxFor([]), onClose() {} })); await settle(2);
    await p.mount(h(dialogs.BotDialog, { id: "main", ctx: ctxFor(FLEET.channels), onClose() {} })); await settle(2);
    expect(p.root.querySelector("dialog")).not.toBeNull();
    verify.open({ body: { verification_id: "v1", probe: { group_name: "G" } } });
    await settle(6);
    expect(asked).toBe(0);
    expect(writes().filter(r => r.url.endsWith("/binding/apply"))).toEqual([]);
    // Control: a flow started after it came back is its own, and runs.
    btn(p.root.querySelector("dialog"), "Verify the new binding").click();
    await vi.waitFor(() => expect(writes().filter(r => r.url.endsWith("/binding/apply"))).toHaveLength(1));
    expect(asked).toBe(1);
    expect(writes().find(r => r.url.endsWith("/binding/apply"))!.body.verification_id).toBe("v2");
  });
});

describe("Developer: only what changed (#1408 step 5)", () => {
  it("sends a reporting-only edit or removal as an immediate PATCH", async () => {
    const model = await import("/ui/js/settings-model.js");
    const fleet = { instances: { alpha: { working_directory: "/w/a" }, beta: { working_directory: "/w/b", reports_to: "alpha" } } };
    const edited = { instances: { ...fleet.instances, beta: { working_directory: "/w/b" } } };
    const [remove] = model.fullModelRequests(edited, fleet);
    expect(remove).toEqual({ method: "PATCH", url: "/api/settings/fleet/instances/beta", body: { reports_to: null } });
    expect(model.requestImpact({ impacts: { "instance.reports_to": "now" }, order: ["now", "instance", "fleet"] }, remove)).toBe("now");
    const [add] = model.fullModelRequests(fleet, edited);
    expect(add.body).toEqual({ reports_to: "alpha" });
  });
  it("a model edited back to what it was writes nothing; a reordered section is the same section; a changed one is written", async () => {
    const model = await import("/ui/js/settings-model.js");
    const fleet = structuredClone(FLEET);
    expect(model.fullModelRequests(model.fleetModel(fleet), fleet)).toEqual([]);
    const reordered = { instances: { beta: fleet.instances.beta, alpha: { description: "A", working_directory: "/w/a" } }, defaults: { ...fleet.defaults }, channels: fleet.channels };
    expect(model.fullModelRequests(reordered, fleet)).toEqual([]);
    const changed = { ...model.fleetModel(fleet), defaults: { backend: "codex" } };
    expect(model.fullModelRequests(changed, fleet).map((r: any) => `${r.method} ${r.url}`)).toEqual(["PUT /api/settings/fleet/defaults"]);
    // Through the YAML the Developer view shows and reads back: untouched, nothing to send.
    expect(model.fullModelRequests(model.fromYaml(model.toYaml(model.fleetModel(fleet))), fleet)).toEqual([]);
  });
});

// ── #1465 review: a yes given after the asking view went does nothing; removal by id from the list as it is now ──

describe("#1465 review: confirmations that outlive their view", () => {
  const confirmMod = () => import("/assets/ui-confirm.js");
  const headId = async () => { const C = await confirmMod(); return C.confirmStore.get().queue[0]?.id; };
  const yes = async () => { const C = await confirmMod(); const id = await headId(); C.answerConfirm(id, true); };
  it("M-4459 Settings keeps the preview through Save", async () => {
    const preview = "d".repeat(64);
    routes.push(r => r.url.endsWith("/worktree-changes") ? { body: { worktree: true, changes: 1, preview } } : undefined);
    await mount("agents", "settings:agents|1|en"); await settle(6);
    p.root.querySelector(".s-row .menu > button").click(); await settle(2);
    p.root.querySelectorAll(".menu-item").find((b: any) => b.textContent.includes("Delete agent")).click(); await settle(4);
    await yes(); await settle(4);
    btn(p.root.querySelector(".s-pending"), "Save").click(); await settle(8);
    expect(writes().find(r => r.method === "DELETE")?.url).toContain("?discard_changes=1&worktree_preview=" + preview);
  });

  beforeEach(() => { (globalThis as any).confirm = undefined; });

  it("Restart AgEnD answered after the panel went sends no restart", async () => {
    const REQ = { id: "job1", status: "done", targets: [{ target: "fleet", kind: "cold", status: "restart-required" }] };
    routes.push(r => (r.url === "/api/settings/apply" && r.method === "POST" ? { body: REQ } : r.url === "/api/settings/apply/job1" ? { body: REQ } : undefined));
    await mount(); await settle(6);
    apply.startOperation([]);
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    await settle(4);
    btn(p.root.querySelector(".s-op"), "Restart AgEnD").click(); await settle(2);
    expect(await headId()).toBeDefined();
    await p.unmount();
    await yes(); await settle(6);
    expect(writes().filter(r => r.url === "/api/settings/restart-fleet")).toEqual([]);
  }, 10_000);

  it("Restart AgEnD confirmed for one job never restarts for the job that replaced it", async () => {
    const REQ = { id: "job1", status: "done", targets: [{ target: "fleet", kind: "cold", status: "restart-required" }] };
    expect((await apply.restartFleet({ opId: 999, jobId: "job1" })).ok).toBe(false);
    routes.push(r => (r.url === "/api/settings/apply" && r.method === "POST" ? { body: REQ } : r.url === "/api/settings/apply/job1" ? { body: REQ } : undefined));
    apply.startOperation([]);
    await vi.waitFor(() => expect(op().phase).toBe("done"), { timeout: 5000 });
    const res = await apply.restartFleet({ opId: op().id + 1, jobId: "job1" });
    expect(res).toMatchObject({ ok: false, stale: true });
    expect(writes().filter(r => r.url === "/api/settings/restart-fleet")).toEqual([]);
  }, 10_000);

  it("Delete agent answered after the panel went stages nothing and says nothing", async () => {
    const T = await import("/assets/ui-toast.js");
    await p.mount(h("div", {}, h(S.SettingsPanel, { route: { panel: "settings", section: "agents" }, navKey: "settings:agents|1|en" }), h(T.Toasts, {})));
    await settle(6);
    p.root.querySelector(".s-row .menu > button").click(); await settle(2);
    p.root.querySelectorAll(".menu-item").find((b: any) => b.textContent.includes("Delete agent")).click(); await settle(2);
    // Toasts are one page-wide stack and each leaves 4 s after it came (ui-toast.js): an earlier test's toast may expire
    // during this one, so a count can drop with nothing wrong (CI run 42336278335). What must not happen is a NEW toast:
    // every toast after the late answer was already there before it.
    const texts = () => [...p.root.querySelectorAll(".toast")].map((t: any) => t.textContent);
    const before = texts();
    await p.mount(h("div", {}, h(T.Toasts, {})));                     // the panel goes, the toasts stay
    await yes(); await settle(6);
    const left = [...before];
    for (const t of texts()) { const i = left.indexOf(t); expect(i, `a toast after the panel went: ${t}`).toBeGreaterThanOrEqual(0); left.splice(i, 1); }
  });

  it("Apply's questions stop when the panel goes: the next one is never asked, nothing is said", async () => {
    const two = [{ id: "main", type: "discord", bot_token_env: "B", access: { mode: "locked", allowed_users: ["2"] } },
      { id: "persona", type: "telegram", bot_token_env: "C", access: { mode: "locked", allowed_users: ["3"] } }];
    routes.push(r => (r.url === "/api/settings/fleet/raw" ? { body: { ...structuredClone(FLEET), channels: structuredClone(two) } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    // Two staged access changes, each with its own confirmation: locking a connection with nobody allowed.
    for (const id of ["main", "persona"]) {
      btn(p.root.querySelectorAll(".s-row").find((r: any) => r.textContent.includes(id)), "Settings").click(); await settle(4);
      for (const x of [...p.root.querySelectorAll("dialog .chip-x")]) { x.click(); await settle(1); }
      btn(p.root.querySelector("dialog"), "Done").click(); await settle(4);
    }
    expect(p.root.querySelector(".s-pending")?.textContent).toContain("2");
    const C = await confirmMod();
    btn(p.root.querySelector(".s-pending"), "Save").click(); await settle(2);
    expect(C.confirmStore.get().queue).toHaveLength(1);
    await p.unmount();
    await yes(); await settle(6);
    expect(C.confirmStore.get().queue).toEqual([]);                  // no second question
    expect(writes()).toEqual([]);
  });

  it("removing a connection while the list changed under the question removes only that one, from the list as it is now", async () => {
    let channels: any[] = [{ id: "main", type: "discord", bot_token_env: "B", access: { mode: "locked", allowed_users: ["2"] } },
      { id: "persona", type: "telegram", bot_token_env: "C", access: { mode: "locked", allowed_users: ["3"] } }];
    routes.push(r => (r.url === "/api/settings/fleet/raw" ? { body: { ...structuredClone(FLEET), channels: structuredClone(channels) } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root.querySelectorAll(".s-row").find((r: any) => r.textContent.includes("persona")), "Settings").click(); await settle(4);
    p.root.querySelector("dialog details:last-of-type").open = true;
    btn(p.root.querySelector("dialog"), "Delete this bot").click(); await settle(2);
    // Meanwhile a reload brings a third connection.
    channels = [...channels, { id: "added", type: "discord", bot_token_env: "D", access: { mode: "locked", allowed_users: ["4"] } }];
    app.appStore.set({ pendingChanges: [{ id: "z".repeat(32), state: "applied" }] }); await settle(8); app.appStore.set({ pendingChanges: [] }); await settle(2);
    await yes(); await settle(8);
    const put = writes().find(r => r.method === "PUT" && r.url === "/api/settings/fleet/channels");
    expect(put?.body.map((c: any) => c.id)).toEqual(["main", "added"]);
  });
});

describe("#1519 P1: a bot token entered in the browser", () => {
  const verifyAs = (username: string) => routes.push(r => (r.url === "/api/settings/quickstart/probe" && r.body?.action === "verify" ? { body: { identity: { valid: true, username } } } : undefined));

  it("#1878 New connection requires a canonical admin before any plan or commit", async () => {
    verifyAs("fixture_bot");
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root, "New connection").click(); await settle(4);
    const dlg = () => p.root.querySelector("dialog"), token = dlg().querySelector("#nb-token");
    token.value = "probe-token"; fire(token, "input"); await settle(2);
    btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(6);
    expect(dlg().querySelector("#nb-user")?.hasAttribute("required")).toBe(true);
    for (const value of ["", "42", "-1", "1".repeat(21)]) {
      const user = dlg().querySelector("#nb-user"); user.value = value; fire(user, "input"); await settle(2);
      btn(dlg(), "Save").click(); await settle(4);
      expect(dlg()?.querySelector(".feedback.error")?.textContent).toBe("Enter your Discord user ID: 17–20 digits, without a leading zero.");
      expect(reqs.some(r => /quickstart\/(plan|commit)$/.test(r.url))).toBe(false);
    }
  });

  it("New connection: verify names the bot, the plan's generated env is shown read-only, and Save is the wizard's write without an agent", async () => {
    verifyAs("persona_bot");
    routes.push(r => (r.url === "/api/settings/quickstart/probe" && r.body?.action === "guilds" ? { body: { guilds: [{ id: "555", name: "HHV" }] } } : undefined));
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord-2", token_env: "AGEND_DISCORD_2_TOKEN", env_keys: ["AGEND_DISCORD_2_TOKEN"], warnings: [] } } : undefined));
    routes.push(r => (r.url === "/api/settings/quickstart/commit" ? { body: { ok: true } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root, "New connection").click(); await settle(4);
    const dlg = () => p.root.querySelector("dialog");
    expect(dlg().textContent, "no .env instruction").not.toMatch(/Reload Fleet|~\/\.agend\/\.env under this env var/);
    expect(dlg().querySelector("#nb-env"), "no env-name question").toBeNull();
    const admin = dlg().querySelector("#nb-user"); admin.value = "987654321012345678"; fire(admin, "input"); await settle(2);
    const token = dlg().querySelector("#nb-token");
    expect(token.getAttribute("type")).toBe("password");
    token.value = "fake-persona-token"; fire(token, "input"); await settle(2);
    expect(btn(dlg(), "Save").disabled, "not before the bot is named").toBe(true);
    btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(6);
    expect(dlg().querySelector(".token-field .feedback")?.textContent).toBe("This is @persona_bot.");
    const plan = reqs.find(r => r.url === "/api/settings/quickstart/plan")!;
    expect(plan.body).toEqual({ platform: "discord", admin_user_id: "987654321012345678", connection_only: true });
    expect([...dlg().querySelectorAll("details.drawer code")].map((c: any) => c.textContent)).toEqual(["AGEND_DISCORD_2_TOKEN"]);
    const guild = dlg().querySelector("#nb-guild"); guild.value = "555"; fire(guild, "change"); await settle(2);
    btn(dlg(), "Save").click(); await settle(8);
    await vi.waitFor(() => expect(reqs.some(r => r.url === "/api/settings/apply")).toBe(true));
    const commit = reqs.find(r => r.url === "/api/settings/quickstart/commit")!;
    expect(commit.body).toEqual({ platform: "discord", admin_user_id: "987654321012345678", connection_only: true, guild_id: "555", channel_id: "discord-2", token_env: "AGEND_DISCORD_2_TOKEN", token_env_generated: true, token: "fake-persona-token" });
    expect(reqs.some(r => r.url === "/api/settings/fleet/channels"), "no channels PUT with a typed env name").toBe(false);
    // verify, guilds, the chosen server's channels (#1519 P3) — the probes — then the commit; nothing else saw it.
    expect(reqs.filter(r => JSON.stringify(r).includes("fake-persona-token")).map(r => r.body?.action ?? r.url)).toEqual(["verify", "guilds", "channels", "/api/settings/quickstart/commit"]);
    expect(dlg(), "closed: the operation card takes it from here").toBeNull();
  });

  it("#1529 review: a Verify for an old token never names, enables or restores it — New connection and Replace token", async () => {
    const held = gate<{ body: unknown }>();
    routes.push(r => (r.url === "/api/settings/quickstart/probe" && r.body?.action === "verify" ? (r.body.token === "token-A" ? held.p : { body: { identity: { valid: true, username: "bot_b" } } }) : undefined));
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord-2", token_env: "AGEND_DISCORD_2_TOKEN", env_keys: [], warnings: [] } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    // New connection: Verify(A) held, the field is locked meanwhile; an input that still arrives (B) is the form now.
    btn(p.root, "New connection").click(); await settle(4);
    const dlg = () => p.root.querySelector("dialog");
    let token = dlg().querySelector("#nb-token"); token.value = "token-A"; fire(token, "input"); await settle(2);
    btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(2);
    expect(dlg().querySelector("#nb-token").disabled, "locked while Verify runs").toBe(true);
    token = dlg().querySelector("#nb-token"); token.value = "token-B"; fire(token, "input"); await settle(2);
    held.open({ body: { identity: { valid: true, username: "bot_a" } } }); await settle(8);
    expect([dlg().querySelector("#nb-token").value, dlg().querySelector(".token-field .feedback")?.textContent ?? null, btn(dlg(), "Save").disabled],
      "B stays, unnamed, and Save stays off").toEqual(["token-B", null, true]);
    expect(reqs.filter(r => r.url === "/api/settings/quickstart/plan"), "no plan for the old token").toEqual([]);
    p.root.querySelector("dialog .dlg-x").click(); await settle(4);
    // Replace token: the same — a late answer about A never lets B be staged.
    const held2 = gate<{ body: unknown }>();
    routes.unshift(r => (r.url === "/api/settings/quickstart/probe" && r.body?.token === "token-A2" ? held2.p : undefined));
    btn(p.root.querySelector(".s-row"), "Settings").click(); await settle(4);
    btn(dlg(), "Replace").click(); await settle(2);
    token = dlg().querySelector("#bot-token"); token.value = "token-A2"; fire(token, "input"); await settle(2);
    btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(2);
    token = dlg().querySelector("#bot-token"); token.value = "token-B2"; fire(token, "input"); await settle(2);
    held2.open({ body: { identity: { valid: true, username: "bot_a" } } }); await settle(8);
    expect([dlg().querySelector(".token-field .feedback")?.textContent ?? null, btn(dlg(), "Stage the new token").disabled]).toEqual([null, true]);
  });

  it("#1519 P3: after Verify — the invite (one permission set), polling until the bot joins, the server picked, its channels listed with general first", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    let joined = false;
    routes.push(r => {
      if (r.url !== "/api/settings/quickstart/probe") return undefined;
      if (r.body?.action === "verify") return { body: { identity: { valid: true, username: "hhv_bot", id: "777" }, invite_url: "https://discord.com/oauth2/authorize?client_id=777&scope=bot%20applications.commands&permissions=274878270544", portal_url: "https://discord.com/developers/applications/777/bot" } };
      if (r.body?.action === "guilds") return { body: { guilds: [{ id: "111", name: "Old" }, ...(joined ? [{ id: "555", name: "HHV" }] : [])] } };
      if (r.body?.action === "channels") return { body: { channels: r.body.guild_id === "555" ? [{ id: "9", name: "random" }, { id: "8", name: "general" }] : [] } };
      return undefined;
    });
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord", token_env: "AGEND_DISCORD_TOKEN", env_keys: [], warnings: [] } } : undefined));
    try {
      await mount("bots", "settings:bots|1|en"); await settle(6);
      btn(p.root, "New connection").click(); await settle(4);
      const dlg = () => p.root.querySelector("dialog");
      const admin = dlg().querySelector("#nb-user"); admin.value = "987654321012345678"; fire(admin, "input"); await settle(2);
      const token = dlg().querySelector("#nb-token"); token.value = "dc-token"; fire(token, "input"); await settle(2);
      btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(8);
      const invite = dlg().querySelector(".discord-setup a.btn");
      expect([invite?.textContent, invite?.getAttribute("href"), invite?.getAttribute("target"), invite?.getAttribute("rel")])
        .toEqual(["Invite @hhv_bot to your server", "https://discord.com/oauth2/authorize?client_id=777&scope=bot%20applications.commands&permissions=274878270544", "_blank", "noopener noreferrer"]);
      expect(dlg().querySelector(".discord-setup p.note a")?.getAttribute("href"), "the Message Content note links the portal's Bot page").toBe("https://discord.com/developers/applications/777/bot");
      const guildReads = () => reqs.filter(r => r.body?.action === "guilds").length;
      const before = guildReads();
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      await vi.advanceTimersByTimeAsync(2000); await settle(4);
      expect(guildReads(), "asked again after 2 s").toBe(before + 1);
      expect(dlg().querySelector("#nb-guild").value, "not joined yet: nothing picked").toBe("");
      joined = true;
      await vi.advanceTimersByTimeAsync(2000); await settle(8);
      expect(dlg().querySelector("#nb-guild").value, "the server the bot joined is picked").toBe("555");
      expect([...dlg().querySelectorAll("#nb-gen option")].map((o: any) => o.textContent)).toEqual(["", "#random", "#general"]);
      expect(dlg().querySelector("#nb-gen").value, "general is the first choice").toBe("8");
      const reads = guildReads();
      await vi.advanceTimersByTimeAsync(6000); await settle(2);
      expect(guildReads(), "polling stops once the bot has joined").toBe(reads);
      btn(dlg(), "Save").click(); await settle(8);
      await vi.waitFor(() => expect(reqs.some(r => r.url === "/api/settings/quickstart/commit")).toBe(true));
      expect(reqs.find(r => r.url === "/api/settings/quickstart/commit")!.body).toMatchObject({ guild_id: "555", general_channel_id: "8" });
    } finally { vi.useRealTimers(); }
  });

  describe("#1533 review: every answer belongs to the operation that asked", () => {
    type Held = { p: Promise<{ body: unknown }>; open: (v: { body: unknown }) => void };
    let channelAnswers: Array<{ guild: string; held: Held }> = [];
    let guildAnswers: Held[] = [];
    let guildList: Array<{ id: string; name: string }> = [];
    const holdNext = { channels: false, guilds: false };
    const setup = async () => {
      channelAnswers = []; guildAnswers = []; guildList = [{ id: "111", name: "One" }, { id: "222", name: "Two" }];
      routes.push(r => {
        if (r.url !== "/api/settings/quickstart/probe") return undefined;
        if (r.body?.action === "verify") return { body: { identity: { valid: true, username: "b", id: "7" }, invite_url: "https://discord.com/oauth2/authorize?client_id=7", portal_url: "https://x" } };
        if (r.body?.action === "guilds") {
          if (holdNext.guilds) { const g = gate<{ body: unknown }>(); guildAnswers.push(g); return g.p; }
          return { body: { guilds: guildList } };
        }
        if (r.body?.action === "channels") {
          if (holdNext.channels) { const g = gate<{ body: unknown }>(); channelAnswers.push({ guild: r.body.guild_id, held: g }); return g.p; }
          return { body: { channels: r.body.guild_id === "111" ? [{ id: "101", name: "general" }] : [{ id: "201", name: "random" }] } };
        }
        return undefined;
      });
      routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord", token_env: "AGEND_DISCORD_TOKEN", env_keys: [], warnings: [] } } : undefined));
      await mount("bots", "settings:bots|1|en"); await settle(6);
      btn(p.root, "New connection").click(); await settle(4);
      const admin = p.root.querySelector("dialog #nb-user"); admin.value = "987654321012345678"; fire(admin, "input"); await settle(2);
      const token = p.root.querySelector("dialog #nb-token"); token.value = "dc-token"; fire(token, "input"); await settle(2);
      btn(p.root.querySelector("dialog .token-field"), "Verify").click(); await settle(8);
    };
    const dlg = () => p.root.querySelector("dialog");
    const choose = async (id: string, value: string) => { const el = dlg().querySelector(id); el.value = value; fire(el, el.tagName === "SELECT" ? "change" : "input"); await settle(6); };
    const commitBody = async () => { btn(dlg(), "Save").click(); await settle(8); await vi.waitFor(() => expect(reqs.some(r => r.url === "/api/settings/quickstart/commit")).toBe(true)); return reqs.find(r => r.url === "/api/settings/quickstart/commit")!.body; };
    afterEach(() => { holdNext.channels = false; holdNext.guilds = false; vi.useRealTimers(); });

    it("another server takes the old General with it — the commit never pairs server 222 with 111's channel", async () => {
      await setup();
      await choose("#nb-guild", "111");
      expect(dlg().querySelector("#nb-gen").value, "control: general picked for 111").toBe("101");
      await choose("#nb-guild", "222");
      expect(dlg().querySelector("#nb-gen").value).toBe("");
      const body = await commitBody();
      expect([body.guild_id, body.general_channel_id ?? null]).toEqual(["222", null]);
    });
    it("a General picked while the list is on its way is not replaced by the first choice", async () => {
      await setup();
      holdNext.channels = true;
      await choose("#nb-guild", "111");
      await choose("#nb-gen", "109");
      channelAnswers[0]!.held.open({ body: { channels: [{ id: "101", name: "general" }, { id: "109", name: "dev" }] } }); await settle(8);
      expect(dlg().querySelector("#nb-gen").value).toBe("109");
    });
    it("A → B → A: the first A's late answer never replaces the second A's", async () => {
      await setup();
      holdNext.channels = true;
      await choose("#nb-guild", "111");                  // A, held
      holdNext.channels = false;
      await choose("#nb-guild", "222");                  // B
      await choose("#nb-guild", "111");                  // A again: answered at once (101)
      expect(dlg().querySelector("#nb-gen").value).toBe("101");
      await choose("#nb-gen", "");                        // an empty choice, so a late "first choice" would show
      channelAnswers[0]!.held.open({ body: { channels: [{ id: "199", name: "general" }] } }); await settle(8);
      expect([...dlg().querySelectorAll("#nb-gen option")].map((o: any) => o.value), "the list is the second A's").toEqual(["", "101"]);
      expect(dlg().querySelector("#nb-gen").value).toBe("");
    });
    it("a poll answer that lands after the 2-minute limit, or after the person chose a server, picks nothing", async () => {
      vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
      await setup();
      const invite = dlg().querySelector(".discord-setup a.btn");
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      await vi.advanceTimersByTimeAsync(118_000); await settle(2);
      holdNext.guilds = true;
      await vi.advanceTimersByTimeAsync(2_000); await settle(2);          // the last read inside the limit, held
      await vi.advanceTimersByTimeAsync(4_000); await settle(2);          // the limit passes
      guildList = [...guildList, { id: "555", name: "Joined" }];
      guildAnswers.at(-1)!.open({ body: { guilds: guildList } }); await settle(8);
      expect(dlg().querySelector("#nb-guild").value, "late: not picked").toBe("");
      // Within the limit, but the person chose meanwhile — and exactly one server joins (so it would be picked).
      guildList = [{ id: "111", name: "One" }, { id: "222", name: "Two" }];
      holdNext.guilds = true;
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      await vi.advanceTimersByTimeAsync(2_000); await settle(2);
      await choose("#nb-guild", "222");
      guildAnswers.at(-1)!.open({ body: { guilds: [...guildList, { id: "777", name: "Another" }] } }); await settle(8);
      expect(dlg().querySelector("#nb-guild").value, "the person's choice stays").toBe("222");
    });
  });

  it("#1533 review: a poll read answered just past its 2-minute limit — before the timer notices — picks nothing", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    let held: { p: Promise<{ body: unknown }>; open: (v: { body: unknown }) => void } | null = null;
    let reads = 0;
    routes.push(r => {
      if (r.url !== "/api/settings/quickstart/probe") return undefined;
      if (r.body?.action === "verify") return { body: { identity: { valid: true, username: "b", id: "7" }, invite_url: "https://discord.com/oauth2/authorize?client_id=7", portal_url: "https://x" } };
      if (r.body?.action === "guilds") { reads++; if (reads === 60) { held = gate<{ body: unknown }>(); return held.p; } return { body: { guilds: [{ id: "111", name: "One" }] } }; }
      return undefined;
    });
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord", token_env: "AGEND_DISCORD_TOKEN", env_keys: [], warnings: [] } } : undefined));
    try {
      await mount("bots", "settings:bots|1|en"); await settle(6);
      btn(p.root, "New connection").click(); await settle(4);
      const dlg = () => p.root.querySelector("dialog");
      const token = dlg().querySelector("#nb-token"); token.value = "t"; fire(token, "input"); await settle(2);
      btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(8);
      const invite = dlg().querySelector(".discord-setup a.btn");
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      await vi.advanceTimersByTimeAsync(120_000); await settle(2);     // the read at exactly 2 minutes: the last one inside
      expect(held, "the 60th read is on its way").not.toBeNull();
      await vi.advanceTimersByTimeAsync(1); await settle(2);           // just past the limit; the next tick is 2 s away
      held!.open({ body: { guilds: [{ id: "111", name: "One" }, { id: "555", name: "Joined" }] } }); await settle(8);
      expect(dlg().querySelector("#nb-guild").value).toBe("");
    } finally { vi.useRealTimers(); }
  });

  it("#1533 review r2: an older poll read never overrides a newer Check again's pick (one owner of the server choice)", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    let held: { p: Promise<{ body: unknown }>; open: (v: { body: unknown }) => void } | null = null;
    let reads = 0;
    routes.push(r => {
      if (r.url !== "/api/settings/quickstart/probe") return undefined;
      if (r.body?.action === "verify") return { body: { identity: { valid: true, username: "b", id: "7" }, invite_url: "https://discord.com/oauth2/authorize?client_id=7", portal_url: "https://x" } };
      if (r.body?.action === "guilds") {
        reads++;
        if (reads === 1) return { body: { guilds: [{ id: "111", name: "One" }] } };                  // Verify's: the bot's servers before the invite
        if (reads === 2) { held = gate<{ body: unknown }>(); return held.p; }                      // poll A, held
        return { body: { guilds: [{ id: "111", name: "One" }, { id: "555", name: "B" }] } };          // Check again B
      }
      if (r.body?.action === "channels") return { body: { channels: [] } };
      return undefined;
    });
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord", token_env: "AGEND_DISCORD_TOKEN", env_keys: [], warnings: [] } } : undefined));
    try {
      await mount("bots", "settings:bots|1|en"); await settle(6);
      btn(p.root, "New connection").click(); await settle(4);
      const dlg = () => p.root.querySelector("dialog");
      const token = dlg().querySelector("#nb-token"); token.value = "t"; fire(token, "input"); await settle(2);
      btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(8);
      const invite = dlg().querySelector(".discord-setup a.btn");
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      await vi.advanceTimersByTimeAsync(2000); await settle(2);
      expect([reads, held !== null], "poll A on its way").toEqual([2, true]);
      btn(dlg(), "Check again").click(); await settle(8);
      expect([reads, dlg().querySelector("#nb-guild").value], "Check again B picked 555").toEqual([3, "555"]);
      held!.open({ body: { guilds: [{ id: "111", name: "One" }, { id: "666", name: "A" }] } }); await settle(8);
      expect(dlg().querySelector("#nb-guild").value, "A's late answer does not move it").toBe("555");
      await vi.advanceTimersByTimeAsync(6000); await settle(2);
      expect(reads, "the pick ended the waiting").toBe(3);
    } finally { vi.useRealTimers(); }
  });

  it("#1533 review r2: Check again supersedes a poll read still on its way, even when the older one answers first", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    const held: Array<{ p: Promise<{ body: unknown }>; open: (v: { body: unknown }) => void }> = [];
    let reads = 0;
    routes.push(r => {
      if (r.url !== "/api/settings/quickstart/probe") return undefined;
      if (r.body?.action === "verify") return { body: { identity: { valid: true, username: "b", id: "7" }, invite_url: "https://discord.com/oauth2/authorize?client_id=7", portal_url: "https://x" } };
      if (r.body?.action === "guilds") {
        reads++;
        if (reads === 1) return { body: { guilds: [{ id: "111", name: "One" }] } };
        const g = gate<{ body: unknown }>(); held.push(g); return g.p;                                  // poll A, then Check again B
      }
      if (r.body?.action === "channels") return { body: { channels: [] } };
      return undefined;
    });
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord", token_env: "AGEND_DISCORD_TOKEN", env_keys: [], warnings: [] } } : undefined));
    try {
      await mount("bots", "settings:bots|1|en"); await settle(6);
      btn(p.root, "New connection").click(); await settle(4);
      const dlg = () => p.root.querySelector("dialog");
      const token = dlg().querySelector("#nb-token"); token.value = "t"; fire(token, "input"); await settle(2);
      btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(8);
      const invite = dlg().querySelector(".discord-setup a.btn");
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      await vi.advanceTimersByTimeAsync(2000); await settle(2);                       // poll A held
      btn(dlg(), "Check again").click(); await settle(2);                              // Check again B held
      expect(held.length).toBe(2);
      held[0]!.open({ body: { guilds: [{ id: "111", name: "One" }, { id: "666", name: "A" }] } }); await settle(8);
      expect(dlg().querySelector("#nb-guild").value, "the older poll A, superseded, picks nothing").toBe("");
      held[1]!.open({ body: { guilds: [{ id: "111", name: "One" }, { id: "555", name: "B" }] } }); await settle(8);
      expect(dlg().querySelector("#nb-guild").value, "Check again B picks").toBe("555");
    } finally { vi.useRealTimers(); }
  });

  it("#1533 review: another token clears the old General (its server's channel belongs to the old bot)", async () => {
    routes.push(r => {
      if (r.url !== "/api/settings/quickstart/probe") return undefined;
      if (r.body?.action === "verify") return { body: { identity: { valid: true, username: "b", id: "7" }, invite_url: "https://discord.com/oauth2/authorize?client_id=7", portal_url: "https://x" } };
      if (r.body?.action === "guilds") return { body: { guilds: [{ id: "111", name: "One" }] } };
      if (r.body?.action === "channels") return { body: { channels: [{ id: "101", name: "general" }] } };
      return undefined;
    });
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord", token_env: "AGEND_DISCORD_TOKEN", env_keys: [], warnings: [] } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root, "New connection").click(); await settle(4);
    const dlg = () => p.root.querySelector("dialog");
    let token = dlg().querySelector("#nb-token"); token.value = "t1"; fire(token, "input"); await settle(2);
    btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(8);
    const guild = dlg().querySelector("#nb-guild"); guild.value = "111"; fire(guild, "change"); await settle(8);
    expect(dlg().querySelector("#nb-gen").value, "control").toBe("101");
    token = dlg().querySelector("#nb-token"); token.value = "t2"; fire(token, "input"); await settle(6);
    expect(dlg().querySelector("#nb-gen").value).toBe("");
  });

  it("#1519 P3: polling stops after 2 minutes; Check again asks once more; a new token drops what was being waited for", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
    routes.push(r => {
      if (r.url !== "/api/settings/quickstart/probe") return undefined;
      if (r.body?.action === "verify") return { body: { identity: { valid: true, username: "b", id: "1" }, invite_url: "https://discord.com/oauth2/authorize?client_id=1", portal_url: "https://x" } };
      if (r.body?.action === "guilds") return { body: { guilds: [] } };
      return undefined;
    });
    routes.push(r => (r.url === "/api/settings/quickstart/plan" ? { body: { channel: {}, instance: null, channel_id: "discord", token_env: "AGEND_DISCORD_TOKEN", env_keys: [], warnings: [] } } : undefined));
    try {
      await mount("bots", "settings:bots|1|en"); await settle(6);
      btn(p.root, "New connection").click(); await settle(4);
      const dlg = () => p.root.querySelector("dialog");
      const token = dlg().querySelector("#nb-token"); token.value = "t1"; fire(token, "input"); await settle(2);
      btn(dlg().querySelector(".token-field"), "Verify").click(); await settle(8);
      const invite = dlg().querySelector(".discord-setup a.btn");
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      const guildReads = () => reqs.filter(r => r.body?.action === "guilds").length;
      await vi.advanceTimersByTimeAsync(120_000); await settle(4);
      const atEnd = guildReads();
      expect(atEnd, "about one read every 2 s for 2 minutes").toBeGreaterThanOrEqual(55);
      await vi.advanceTimersByTimeAsync(10_000); await settle(2);
      expect(guildReads(), "stopped after 2 minutes").toBe(atEnd);
      btn(dlg(), "Check again").click(); await settle(4);
      expect(guildReads()).toBe(atEnd + 1);
      // Another token: the wait for the old bot is gone (no more reads, no Check again).
      invite.onclick ? invite.onclick({}) : fire(invite, "click"); await settle(2);
      const t2 = dlg().querySelector("#nb-token"); t2.value = "t2"; fire(t2, "input"); await settle(4);
      const after = guildReads();
      await vi.advanceTimersByTimeAsync(10_000); await settle(2);
      expect([guildReads(), btn(dlg(), "Check again")]).toEqual([after, undefined]);
    } finally { vi.useRealTimers(); }
  });

  it("#1519 P6: each connection row shows its own state — one connected with its bot, one not running", async () => {
    routes.push(r => (r.url === "/api/settings/fleet/raw" ? { body: { ...structuredClone(FLEET), channels: [
      { id: "main", type: "discord", bot_token_env: "AGEND_DISCORD_TOKEN", group_id: "1", access: { mode: "locked", allowed_users: ["7"] } },
      { id: "discord-2", type: "discord", bot_token_env: "AGEND_DISCORD_2_TOKEN", group_id: "1", access: { mode: "locked", allowed_users: [] } }] } } : undefined));
    routes.push(r => (r.url === "/api/settings/connections" ? { body: [
      { id: "main", token_present: true, status: "connected", identity: { username: "main_bot" } },
      { id: "discord-2", token_present: true, status: "stopped" }] } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    const rows = p.root.querySelectorAll(".s-row.s-conn");
    expect(rows.map((r: any) => [r.querySelector(".s-state")?.textContent, r.querySelector(".dot")?.getAttribute("class")]))
      .toEqual([["Connected · @main_bot", "dot ok"], ["Not running", "dot off"]]);
  });

  it("#1519 P3: a connection the gateway refused for its intents (4014) says what to do, not 'Problem'", async () => {
    routes.push(r => (r.url === "/api/settings/connections" ? { body: [{ id: "main", token_present: true, status: "retrying", problem: "missing_intent" }] } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    expect(p.root.querySelector(".s-row .s-state")?.textContent).toBe("Turn on Message Content Intent in the Discord developer portal → Bot, then restart AgEnD.");
  });

  it("a connection shows its token as set (with the bot's name), never the token; Replace on a stopped connection says it waits for a restart", async () => {
    verifyAs("main_bot");
    routes.push(r => (r.url === "/api/settings/connections" ? { body: [{ id: "main", token_present: true, identity: { username: "main_bot" } }] } : undefined));
    routes.push(r => (r.url.endsWith("/secret/verify") ? { body: { ok: true, result: "verified", verification_id: "v1" } } : undefined));
    routes.push(r => (r.url.endsWith("/secret/apply") ? { body: { ok: true, result: "restart_required" } } : undefined));
    await mount("bots", "settings:bots|1|en"); await settle(6);
    btn(p.root.querySelector(".s-row"), "Settings").click(); await settle(4);
    expect(p.root.querySelector("dialog .token-status")?.textContent).toBe("Token set · @main_bot");
    btn(p.root.querySelector("dialog"), "Replace").click(); await settle(2);
    const token = p.root.querySelector("#bot-token"); token.value = "fake-new-token"; fire(token, "input"); await settle(2);
    btn(p.root.querySelector("dialog .token-field"), "Verify").click(); await settle(4);
    btn(p.root.querySelector("dialog"), "Stage the new token").click(); await settle(2);
    p.root.querySelector("dialog .dlg-x").click(); await settle(4);
    btn(p.root.querySelector(".s-pending"), "Save").click();
    await vi.waitFor(() => expect(op()?.phase).not.toBe("writing"), { timeout: 5000 }); await settle(4);
    await vi.waitFor(() => expect(p.root.textContent).toContain("starts with the new token when AgEnD restarts"), { timeout: 5000 });
    // S-91 (hmsg-77256f66): the way to restart is the page's own restart notice, never a host command.
    expect(p.root.textContent).toContain("restart notice at the top of the page");
    expect(p.root.textContent).not.toContain("agend restart");
    expect(op().phase, "stored, not failed").not.toBe("failed");
  }, 15_000);
});
