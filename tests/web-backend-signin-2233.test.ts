/**
 * #2233: the dashboard's Sign in — the dialog (check → confirm → start → the starter's view, or a refusal in the
 * server's words), the line every admin page shows while a sign-in runs, Settings' list, and Needs you's button.
 * The real modules on the mini DOM with a recording fetch; nothing reaches a server.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { page, settle, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

type Req = { method: string; url: string; body: any };
let reqs: Req[] = [];
let answer: (r: Req) => unknown = () => ({});
const fetchFake = async (url: string, init: any = {}) => {
  const r: Req = { method: init.method || "GET", url, body: init.body ? JSON.parse(init.body) : null };
  reqs.push(r);
  const body = await answer(r);
  const status = body && typeof (body as any).__status === "number" ? (body as any).__status : 200;
  return { ok: status < 300, status, json: async () => body };
};

const CODE = "ABCDEFGHJKMNPQRSTVWX";
const CONFIRM = { id: "c".repeat(32), backend: "claude-code", tokenPresent: false, logoutFirst: null, publicLink: false, deviceAuth: false, expiresAt: 0 };
const TERMINAL = { id: "r1", backend: "claude-code", phase: "running", ok: null, startedOn: "Firefox on Linux", startedAt: 1, endedAt: null, mine: true, lines: [],
  hint: null, terminal: { url: "http://localhost:40001/t/abab/", ttlMinutes: 10, command: "claude auth login", loopback: true, public: false }, accessCode: CODE };

let p: AppPage;
let S: any, app: any, shell: any, N: any, nav: any, credentials: any;
beforeAll(async () => {
  p = page({ url: "http://127.0.0.1:19281/settings/agents", storage: { agend_tour_done: "1" } });
  (globalThis as any).fetch = fetchFake;
  (globalThis as any).navigator.clipboard = { writeText: async () => {} };
  app = await import("/assets/app-store.js");
  shell = await import("/assets/app-shell.js");
  nav = await import("/assets/app-nav.js");
  S = await import("/ui/js/backend-signin.js");
  credentials = await import("/ui/js/claude-credentials.js");
  N = await import("/ui/js/panel-needs.js");
  nav.startRouter(p.window);
});
afterAll(() => { p.restore(); delete (globalThis as any).fetch; });
beforeEach(async () => {
  await p.unmount();
  reqs = []; answer = () => ({});
  S.signInStore.set({ loaded: false, login: null, targets: [], structured: null });
  shell.shellStore.set({ dialog: null });
});
const text = () => p.root.textContent.replace(/\s+/g, " ");
const btn = (label: string) => p.root.querySelectorAll("button, a").find((b: any) => b.textContent.trim() === label);
const dialog = async (props: Record<string, unknown>) => { await p.mount(h(S.SignInDialog, props)); await settle(6); };
const claudeMethodsThenSubscription = (profile?: string) => {
  expect(shell.shellStore.get().dialog.Component).toBe(credentials.ClaudeCredentialsDialog);
  expect(shell.shellStore.get().dialog.props).toMatchObject({ backend: "claude-code", initial: "subscription", ...(profile ? { profile } : {}) });
  shell.shellStore.get().dialog.props.continueSubscription();
  expect(shell.shellStore.get().dialog.Component).toBe(S.BrowserSignInDialog);
  expect(shell.shellStore.get().dialog.props).toEqual({ backend: "claude-code", ...(profile ? { profile } : {}) });
};

describe("#2233 the Sign in dialog", () => {
  it("terminal flow: the pre-check's question, then the starter's terminal link and access code; the start carries only the confirm id", async () => {
    answer = r => r.url === "/ui/backend-login/check" ? { confirm: CONFIRM } : r.url === "/ui/backend-login/start" ? { login: TERMINAL } : { login: TERMINAL, targets: [] };
    await dialog({ backend: "claude-code" });
    expect(reqs[0]).toEqual({ method: "POST", url: "/ui/backend-login/check", body: { backend: "claude-code" } });
    expect(text()).toContain("opens it as a terminal in your browser");
    expect(btn("Use a temporary public link"), "not offered: no button").toBeUndefined();
    fire(btn("Connect"), "click"); await settle(6);
    expect(reqs.find(r => r.url === "/ui/backend-login/start")!.body).toEqual({ confirm: CONFIRM.id });
    const open = p.root.querySelectorAll("a").find((a: any) => a.textContent.includes("Open the authorization terminal"));
    expect([open.getAttribute("href"), open.getAttribute("target"), open.getAttribute("rel")]).toEqual([TERMINAL.terminal.url, "_blank", "noopener noreferrer"]);
    expect(text()).toContain(CODE);
    expect(text()).toContain("It works once, for 10 minutes");
    expect(text(), "on the machine itself: no loopback note").not.toContain("listens on the AgEnD computer's own address only");
    await p.unmount();
    const away = page({ url: "http://192.168.1.20:19281/settings/agents" });
    try {
      S.signInStore.set({ login: TERMINAL });
      await away.mount(h(S.SignInDialog, { backend: "claude-code", resume: true })); await settle(6);
      expect(away.root.textContent, "from another machine: the terminal listens on loopback only").toContain("listens on the AgEnD computer's own address only");
      await away.unmount();
    } finally { away.restore(); }
  });

  it("still signed in, logout first, a public link offered: said, and the public button asks for the tunnel", async () => {
    answer = r => r.url === "/ui/backend-login/check" ? { confirm: { ...CONFIRM, backend: "kiro-cli", tokenPresent: true, logoutFirst: "kiro-cli logout", publicLink: true } }
      : r.url === "/ui/backend-login/start" ? { login: { ...TERMINAL, backend: "kiro-cli", terminal: { ...TERMINAL.terminal, public: true } } } : {};
    await dialog({ backend: "kiro-cli" });
    expect(text()).toContain("connecting again replaces that connection");
    expect(text()).toContain("It disconnects first (kiro-cli logout)");
    fire(btn("Use a temporary public link"), "click"); await settle(6);
    expect(reqs.find(r => r.url === "/ui/backend-login/start")!.body).toEqual({ confirm: CONFIRM.id, tunnel: true });
    expect(text()).toContain("anyone with the link and the access code could use it");
  });

  it("device flow: the provider's link only on its own host; any other URL is text with Copy, never a link", async () => {
    const device = (url: string, linkable: boolean) => ({ ...TERMINAL, backend: "codex", terminal: null, accessCode: null, hint: { url, code: "ABCD-1234", linkable } });
    S.signInStore.set({ login: device("https://auth.openai.com/codex/device", true) });
    await dialog({ backend: "codex", resume: true });
    expect(p.root.querySelectorAll("a").map((a: any) => a.getAttribute("href"))).toContain("https://auth.openai.com/codex/device");
    expect(text()).toContain("ABCD-1234");
    // M-3238 (the user; Argon's review): step circles; a short primary 「Open the sign-in page」 beside Copy link, the address a
    // quiet note under them; the code with Copy in one box; "come back here" a quiet status line; Cancel a quiet danger
    // button on the footer's left.
    const steps = [...p.root.querySelectorAll(".signin-steps > li")].map((li: any) => li.querySelector(".signin-step-title")?.textContent);
    expect(steps).toEqual(["Finish on the provider's official website", "Enter this code on that page"]);
    const open = p.root.querySelector("a.signin-open") as any;
    expect([open?.className, open?.textContent.trim(), p.root.querySelector(".signin-url")?.textContent]).toEqual(["btn btn-primary signin-open", "Open sign-in page", "auth.openai.com/codex/device"]);
    expect([p.root.querySelector(".signin-code-box .signin-code")?.textContent, [...p.root.querySelectorAll(".signin-copy")].map((b: any) => b.textContent.trim())]).toEqual(["ABCD-1234", ["Copy link", "Copy"]]);
    expect(p.root.querySelector(".s-info.signin-back")?.textContent).toBe("Come back here when you're done. This page updates by itself.");
    expect([...p.root.querySelectorAll(".dlg-actions button")].map((b: any) => [b.className, b.textContent.trim()])).toEqual([["btn danger", "Cancel connecting"], ["btn", "Close"]]);
    await p.unmount();
    S.signInStore.set({ login: device("https://evil.example/device", false) });
    await dialog({ backend: "codex", resume: true });
    expect(p.root.querySelectorAll("a").map((a: any) => a.getAttribute("href"))).not.toContain("https://evil.example/device");
    expect(text()).toContain("https://evil.example/device");
  });

  it("a refusal is the server's words; an expired confirm says to start again", async () => {
    answer = r => r.url === "/ui/backend-login/check" ? { message: "codex is not installed on this machine." } : {};
    await dialog({ backend: "codex" });
    expect(text()).toContain("codex is not installed on this machine.");
    expect(reqs.some(r => r.url === "/ui/backend-login/start")).toBe(false);
    await p.unmount();
    answer = r => r.url === "/ui/backend-login/check" ? { confirm: CONFIRM } : r.url === "/ui/backend-login/start" ? { __status: 409, error: "confirm_expired" } : {};
    await dialog({ backend: "claude-code" });
    fire(btn("Connect"), "click"); await settle(6);
    expect(text()).toContain("That took too long");
  });

  it("someone else's sign-in: who and where, no code or link, and Cancel connecting posts the cancel", async () => {
    S.signInStore.set({ login: { id: "r1", backend: "claude-code", phase: "running", ok: null, startedOn: "Safari on iPhone", startedAt: 1, endedAt: null, mine: false } });
    answer = () => ({ message: "🛑 Login session for claude-code cancelled." });
    await dialog({ backend: "claude-code", resume: true });
    expect(text()).toContain("Connecting your Claude Code account (started on Safari on iPhone)");
    expect(text()).not.toContain(CODE);
    fire(btn("Cancel connecting"), "click"); await settle(6);
    expect(reqs.find(r => r.url === "/ui/backend-login/cancel")).toEqual({ method: "POST", url: "/ui/backend-login/cancel", body: { backend: "claude-code" } });
  });

  it("the end from an older server (no recovery as data): signed in, with its recovery lines", async () => {
    S.signInStore.set({ login: { ...TERMINAL, phase: "ended", ok: true, terminal: null, accessCode: null, lines: ["✅ claude-code login completed.", "Restarted: agent-a"] } });
    await dialog({ backend: "claude-code", resume: true });
    expect(text()).toContain("Your Claude Code account is connected.");
    expect(text()).toContain("Restarted: agent-a");
    expect(btn("Cancel connecting")).toBeUndefined();
  });

  // M-3238 (the user): the end was the chat's status lines — `backticks`, two ✅ lines saying the same, "instance",
  // 「已喚醒：無。已重啟：無」. Now one headline and one plain line on which agents were reloaded (by the name people see).
  it("the end: a check banner with the headline, then the agents as tags — reloaded or still coming — or one quiet line", async () => {
    const { appStore } = await import("/assets/app-store.js");
    appStore.set({ instances: [{ name: "agent-a", display_name: "Weaver" }, { name: "agent-b" }] });
    const lines = ["✅ codex 的 profile `jefflin` 帳號已連接。正在把受影響的 instance 帶回來…", "✅ codex 的 profile `jefflin` 已就緒。已喚醒：無。已重啟：agent-a。"];
    const end = (recovery: unknown, extra: Record<string, unknown> = {}) => ({ ...TERMINAL, backend: "codex", profile: "jefflin", phase: "ended", ok: true, terminal: null, accessCode: null, lines, recovery, ...extra });
    const tags = () => [...p.root.querySelectorAll(".signin-recovery-box .tag")].map((t: any) => t.textContent);
    const cases: Array<[unknown, string, string[]]> = [
      [null, "Reloading the agents that use this account…", []],
      [{ woken: ["agent-b"], restarted: ["agent-a"], pending: [], failed: false }, "Reloaded to use this account:", ["agent-b", "Weaver"]],
      [{ woken: [], restarted: [], pending: [], failed: false }, "Ready: no agent uses it at the moment.", []],
      [{ woken: [], restarted: [], pending: ["agent-a"], failed: false }, "Still reloading (they come back on their own):", ["Weaver"]],
      [{ woken: [], restarted: [], pending: [], failed: true }, "could not be reloaded automatically", []],
    ];
    for (const [recovery, said, agents] of cases) {
      S.signInStore.set({ login: end(recovery) });
      await dialog({ backend: "codex", profile: "jefflin", resume: true });
      expect(p.root.querySelector(".signin-done-banner .signin-headline")?.textContent).toBe("Your Codex · profile jefflin account is connected.");
      expect(text()).toContain(said);
      expect(tags()).toEqual(agents);
      expect([p.root.querySelector(".signin-lines"), /`|instance|✅/.test(text())], "no status lines, backticks, jargon or ✅").toEqual([null, false]);
      expect([...p.root.querySelectorAll(".dlg-actions button")].map((b: any) => [b.className, b.textContent.trim()])).toEqual([["btn btn-primary", "Close"]]);
      await p.unmount();
    }
    S.signInStore.set({ login: end({ woken: [], restarted: [], pending: [], failed: false }, { cleanupFailed: true }) });
    await dialog({ backend: "codex", resume: true });
    expect(text()).toContain("could not be confirmed closed");
    await p.unmount();
    S.signInStore.set({ login: { ...end(null), ok: false, lines: ["❌ codex login failed: time limit reached"] } });
    await dialog({ backend: "codex", resume: true });
    expect(text(), "a sign-in that did not succeed still says why").toContain("time limit reached");
  });

  it("the end in Chinese: 「Codex · 設定檔 jefflin 帳號已連接。」 and the agents reloaded, as tags", async () => {
    const { appStore } = await import("/assets/app-store.js");
    appStore.set({ instances: [{ name: "agent-a", display_name: "Weaver" }, { name: "agent-b", display_name: "砌光" }] });
    const i18n = await import("/assets/app-i18n.js"); i18n.setLang("zh-TW", { store: false });
    try {
      S.signInStore.set({ login: { ...TERMINAL, backend: "codex", profile: "jefflin", phase: "ended", ok: true, terminal: null, accessCode: null, lines: [], recovery: { woken: ["agent-b"], restarted: ["agent-a"], pending: [], failed: false } } });
      await dialog({ backend: "codex", profile: "jefflin", resume: true });
      expect(text()).toContain("Codex · 設定檔 jefflin 帳號已連接。");
      expect(text()).toContain("已重新載入並改用這個帳號的 Agent：");
      expect([...p.root.querySelectorAll(".signin-recovery-box .tag")].map((t: any) => t.textContent)).toEqual(["砌光", "Weaver"]);
    } finally { i18n.setLang("en", { store: false }); }
  });
});

describe("#2262 review", () => {
  it("over the public link: a refusal is said plainly (where to sign in instead), and a guest's Needs you offers no Sign in (M-3278: the link's admin's does)", async () => {
    answer = r => r.url === "/ui/backend-login/check" ? { __status: 403, error: "sign_in_not_over_public_link" } : {};
    await dialog({ backend: "codex" });
    expect(text()).toContain("Connecting an AI account is not available over the public link");
    await p.unmount();
    p.document.body.setAttribute("data-public-link", "1");
    expect(S.signInOffered()).toBe(true);                                 // M-3278: the link's admin page
    p.document.body.setAttribute("data-tier", "guest");
    try {
      app.appStore.set({ instances: [], needs: [{ id: "auth:a:1", type: "instance", instance: "a", reason: "auth_paused", detail: "", since: Date.now(), signIn: { backend: "codex" } }] });
      await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:|1|en" })); await settle(6);
      expect(p.root.querySelectorAll(".n-item button").map((b: any) => b.textContent.trim())).toEqual([]);
      expect(S.signInOffered()).toBe(false);
    } finally { p.document.body.removeAttribute("data-public-link"); p.document.body.removeAttribute("data-tier"); }
  });

  it("over the public link a guest's page: Settings' sign-in list neither reads /ui/backend-login nor shows (M-3278: the link's admin page does)", async () => {
    await p.unmount();
    S.signInStore.set({ loaded: true, login: null, targets: [{ backend: "codex", state: "not_signed_in", signIn: true }] });
    reqs = [];
    p.document.body.setAttribute("data-public-link", "1"); p.document.body.setAttribute("data-tier", "guest");
    try {
      await p.mount(h(S.SignInList, {})); await settle(6);
      expect([reqs.filter(r => r.url.startsWith("/ui/backend-login")), p.root.querySelectorAll(".signin-list").length]).toEqual([[], 0]);
    } finally { p.document.body.removeAttribute("data-public-link"); p.document.body.removeAttribute("data-tier"); }
    await p.unmount();
    answer = r => r.url === "/ui/backend-login" ? { login: null, targets: [{ backend: "codex", state: "not_signed_in", signIn: true }] } : {};
    await p.mount(h(S.SignInList, {})); await settle(6);                  // control: on the dashboard itself it reads and shows
    expect([reqs.some(r => r.url === "/ui/backend-login"), p.root.querySelectorAll(".signin-list").length]).toEqual([true, 1]);
  });

  it("an event that lands while a read is on its way is not lost: one more read follows, and its answer is what shows", async () => {
    let release!: (v: unknown) => void, reads = 0;
    answer = r => { if (r.url === "/ui/browser-backend-signins") return { selected: [], pending: [], login: null }; reads++; return reads === 1 ? new Promise(r => { release = r; }) : { login: { ...TERMINAL, mine: false }, targets: [] }; };
    const first = S.refreshSignIn();
    S.refreshSignIn();                                        // the event, while the first read is on its way
    release({ login: null, targets: [] });                    // the first read's (older) answer
    await first; await settle(6);
    expect(reads).toBe(2);
    expect(S.signInStore.get().login).toMatchObject({ phase: "running", startedOn: "Firefox on Linux" });
  });
});

describe("#2233 where Sign in is offered", () => {
  it("S-356: a running sign-in is read every 2 s only while the stream is down and the tab shown; on the stream, once when it comes back", async () => {
    const timers: Array<{ fn: () => void; cleared: boolean }> = [];
    const realSet = globalThis.setInterval, realClear = globalThis.clearInterval;
    (globalThis as any).setInterval = (fn: () => void, ms: number) => (ms === 2000 ? (timers.push({ fn, cleared: false }), -timers.length) : realSet(fn, ms));
    (globalThis as any).clearInterval = (id: any) => (typeof id === "number" && id < 0 ? (timers[-id - 1].cleared = true) : realClear(id));
    let hidden = false;
    Object.defineProperty(p.document, "hidden", { configurable: true, get: () => hidden });
    try {
      app.appStore.set({ connection: "reconnecting" });
      answer = () => ({ login: TERMINAL, targets: [] });
      S.signInStore.set({ login: TERMINAL });
      await dialog({ backend: "claude-code", resume: true });
      const live = () => timers.filter(t => !t.cleared);
      const reads = () => reqs.filter(r => r.method === "GET" && r.url === "/ui/backend-login").length;
      expect(live()).toHaveLength(1);
      let before = reads(); live()[0].fn(); await settle(6);
      expect(reads()).toBe(before + 1);
      hidden = true; before = reads(); live()[0].fn(); await settle(6);
      expect(reads(), "a hidden tab skips it").toBe(before);
      hidden = false;
      before = reads(); app.appStore.set({ connection: "live" }); await settle(6);
      expect(live(), "on the stream: no poll").toHaveLength(0);
      expect(reads(), "one read for what the gap missed").toBe(before + 1);
      app.appStore.set({ connection: "polling" }); await settle(6);
      expect(live()).toHaveLength(1);
    } finally {
      (globalThis as any).setInterval = realSet; (globalThis as any).clearInterval = realClear;
      delete (p.document as any).hidden;
      app.appStore.set({ connection: "connecting" });
    }
  });
  it("the line every admin page shows: only while a sign-in runs, and Open shows it", async () => {
    await p.mount(h(S.SignInLine, {})); await settle(4);
    expect(text()).toBe("");
    S.signInStore.set({ login: { ...TERMINAL, mine: false } }); await settle(4);
    expect(text()).toContain("Connecting your Claude Code account (started on Firefox on Linux)");
    fire(btn("Open"), "click"); await settle(2);
    expect(shell.shellStore.get().dialog.props).toEqual({ backend: "claude-code", resume: true });
  });

  it("Settings' list: each login with its state; Sign in where the dashboard can, the host's command where it cannot; off while one runs", async () => {
    answer = () => ({ login: null, targets: [
      { backend: "claude-code", state: "usable", signIn: true },
      { backend: "codex", state: "not_signed_in", signIn: true },
      { backend: "antigravity", state: "not_signed_in", signIn: false, hostCommand: "agy" },
      { backend: "grok", state: "not_installed", signIn: false, install: "curl -fsSL https://x.ai/cli/install.sh | bash" },
      { backend: "kiro-cli", state: "too_old", signIn: false, update: "curl -fsSL https://cli.kiro.dev/install | bash" },
      { backend: "claude-code", profile: "work", state: "not_signed_in", signIn: true },
    ] });
    await p.mount(h(S.SignInList, {})); await settle(6);
    const renderedRows = p.root.querySelectorAll(".s-row");
    const rows = renderedRows.map((r: any) => [
      r.getAttribute("data-backend"), r.querySelector(".s-name").textContent,
      r.querySelector(".s-auth-state").textContent, r.querySelector(".s-actions button")?.textContent || "",
      r.querySelectorAll(".s-host-cli-command code").map((code: any) => code.textContent).join(" "),
    ]);
    expect(rows).toEqual([
      ["claude-code", "Claude Code", "connected", "Reconnect", ""],
      ["codex", "Codex", "not connected", "Connect account", ""],
      ["antigravity", "Antigravity", "not connected", "", "Connect on the AgEnD computer: agy"],
      ["grok", "Grok", "not installed", "", "Install on the AgEnD computer: curl -fsSL https://x.ai/cli/install.sh | bash"],
      ["kiro-cli", "Kiro", "too old", "", "Update on the AgEnD computer: curl -fsSL https://cli.kiro.dev/install | bash"],
      ["claude-code", "Claude Code", "not connected", "Connect account", ""],
    ]);
    expect(renderedRows[5].querySelector(".s-host-cli-identity small").textContent).toBe("Credential profile: work");
    for (const row of renderedRows) {
      expect(row.querySelector(".cli-product-mark").getAttribute("data-cli")).toBe(row.getAttribute("data-backend"));
      const help = row.querySelector(".s-host-cli-help");
      if (help) expect(help.getAttribute("open")).toBeNull();       // host commands are available without cluttering every row
    }
    fire(p.root.querySelectorAll(".s-row")[5].querySelector("button"), "click"); await settle(2);
    claudeMethodsThenSubscription("work");
    S.signInStore.set({ login: { ...TERMINAL, mine: false } }); await settle(4);
    expect(p.root.querySelectorAll(".s-row button").every((b: any) => b.disabled)).toBe(true);
  });

  it("Needs you: a paused-for-sign-in item the dashboard can sign in has Sign in (its backend and profile); one it cannot has none", async () => {
    app.appStore.set({ instances: [], needs: [
      { id: "auth:a:1", type: "instance", instance: "a", reason: "auth_paused", detail: "", since: Date.now(), signIn: { backend: "claude-code", profile: "work" } },
      { id: "auth:b:1", type: "instance", instance: "b", reason: "auth_paused", detail: "", since: Date.now() },
    ] });
    await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:|1|en" })); await settle(6);
    const items = p.root.querySelectorAll(".n-item");
    expect(items.map((i: any) => i.querySelectorAll("button").map((b: any) => b.textContent.trim()))).toEqual([["Connect account"], []]);
    fire(items[0].querySelector("button"), "click"); await settle(2);
    claudeMethodsThenSubscription("work");
  });
});


describe("#2599 shared browser controls", () => {
  it("Kiro/Codex keep browser cards; Claude methods continue the default or named subscription target", () => {
    for (const backend of ["kiro-cli", "codex"]) { S.openSignIn({ backend }); expect(shell.shellStore.get().dialog.Component).toBe(S.BrowserSignInDialog); }
    S.openSignIn({ backend: "claude-code" });claudeMethodsThenSubscription();
    S.openSignIn({ backend: "claude-code", profile: "work" });claudeMethodsThenSubscription("work");
  });
  it("the real shared cards use the closed API, with an explicit console fallback", async () => {
    const snapshot = { selected: ["codex"], pending: ["codex"], skipped: [], states: { codex: "invalid" }, login: null, ready: false };
    answer = r => r.url === "/ui/browser-backend-signins" ? snapshot : {};
    await p.mount(h(S.BrowserSignInDialog, { backend: "codex" })); await settle(8);
    // The account page's dialog (#3212, #3321 S12): the title names the account; the first-install page's heading, lead, "Sign in later" and "Check connections" are not carried over.
    expect(p.root.querySelector(".dlg-title").textContent).toBe("Connect an AI account: Codex · Default connection");
    for (const gone of ["Connect your AI accounts", "Connect later", "Check connections", "Open the authorization terminal"]) expect(text(), gone).not.toContain(gone);
    const start = p.root.querySelectorAll("section button").find((b: any) => b.textContent === "Connect account") as any;
    expect(start).toBeDefined(); await start.onclick(); await settle(4);
    expect(reqs.some(r => r.url === "/ui/browser-backend-signins" && r.body?.operation === "start" && r.body.backend === "codex")).toBe(true);
    fire(btn("Use console fallback"), "click"); await settle(4);
    expect(reqs.some(r => r.url === "/ui/browser-backend-signins" && r.body?.operation === "cancel")).toBe(true);
    expect(shell.shellStore.get().dialog.Component).toBe(S.SignInDialog);
  });
  it("M-4274: an open dialog selects its CLI once; a later poll without it (dismissed in Needs you) does not add it back", async () => {
    let snapshot: any = { selected: ["codex"], pending: ["codex"], skipped: [], states: { codex: "invalid" }, login: null, ready: false };
    answer = r => {
      if (r.url !== "/ui/browser-backend-signins") return {};
      if (r.body?.operation === "add") snapshot = { ...snapshot, selected: [...snapshot.selected, ...r.body.backends], pending: [...snapshot.pending, ...r.body.backends] };
      return snapshot;
    };
    await p.mount(h(S.BrowserSignInDialog, { backend: "kiro-cli" })); await settle(8);
    expect(reqs.filter(r => r.body?.operation === "add").map(r => r.body.backends)).toEqual([["kiro-cli"]]);
    snapshot = { ...snapshot, selected: ["codex"], pending: ["codex"] };   // dismissed in another tab
    await new Promise(r => setTimeout(r, 2300)); await settle(4);
    expect(reqs.filter(r => r.method === "GET" && r.url === "/ui/browser-backend-signins").length).toBeGreaterThan(1);
    expect(reqs.filter(r => r.body?.operation === "add" || r.body?.operation === "select")).toHaveLength(1);
  });
  it("M-4274: the installer's list is selected once too; a later poll without one of them does not add it back", async () => {
    let snapshot: any = { selected: [], pending: [], skipped: [], states: {}, login: null, ready: false };
    answer = r => {
      if (r.url !== "/ui/browser-backend-signins") return {};
      if (r.body?.operation === "add") snapshot = { ...snapshot, selected: [...snapshot.selected, ...r.body.backends], pending: [...snapshot.pending, ...r.body.backends] };
      return snapshot;
    };
    await p.mount(h(S.BrowserSignInDialog, { backends: ["codex", "kiro-cli"] })); await settle(8);
    expect(reqs.filter(r => r.body?.operation === "add").map(r => r.body.backends)).toEqual([["codex", "kiro-cli"]]);
    snapshot = { ...snapshot, selected: ["codex"], pending: ["codex"] };   // kiro-cli dismissed in another tab
    await new Promise(r => setTimeout(r, 2300)); await settle(4);
    expect(reqs.filter(r => r.body?.operation === "add" || r.body?.operation === "select")).toHaveLength(1);
  });
  it("M-4274 review 3: with only part of the installer's list selected, a CLI already seen and dismissed meanwhile is not asked for again", async () => {
    let snapshot: any = { selected: ["codex"], pending: ["codex"], skipped: [], states: {}, login: null, ready: false }, failFirst = true;
    answer = r => {
      if (r.url !== "/ui/browser-backend-signins") return {};
      if (r.body?.operation === "add") {
        if (failFirst) { failFirst = false; snapshot = { ...snapshot, selected: [], pending: [] }; return { __status: 503, error: "signin_failed" }; }   // codex dismissed meanwhile
        snapshot = { ...snapshot, selected: [...snapshot.selected, ...r.body.backends], pending: [...snapshot.pending, ...r.body.backends] };
      }
      return snapshot;
    };
    await p.mount(h(S.BrowserSignInDialog, { backends: ["codex", "kiro-cli"] })); await settle(8);
    await new Promise(r => setTimeout(r, 2300)); await settle(4);
    const adds = reqs.filter(r => r.body?.operation === "add").map(r => r.body.backends);
    expect(adds[0]).toEqual(["kiro-cli"]); expect(adds.length).toBeGreaterThan(1);   // the failed one is asked for again
    expect(adds.flat()).not.toContain("codex");
    expect(snapshot.selected).toEqual(["kiro-cli"]);
  });
  it("M-4274: a refused selection shows the cards' own error line in the dialog, not an empty dialog", async () => {
    const snapshot = { selected: ["codex"], pending: ["codex"], skipped: [], states: { codex: "invalid" }, login: null, ready: false };
    answer = r => r.url !== "/ui/browser-backend-signins" ? {} : r.body ? { __status: 409, error: "invalid_signin_checklist" } : snapshot;
    await p.mount(h(S.BrowserSignInDialog, { backend: "kiro-cli" })); await settle(8);
    expect(reqs.some(r => r.body?.operation === "add")).toBe(true);
    const alert = p.root.querySelector("[role=alert]");
    expect(alert?.textContent).toBe("Could not connect the account. Check status, retry, or connect later.");
  });
  it("a backend-only Needs you item opens sign-in without inventing an agent/chat link", async () => {
    app.appStore.set({ instances: [], needs: [{ id: "backend:codex", type: "backend", instance: "", reason: "backend_signin", detail: "codex", since: Date.now(), signIn: { backend: "codex" } }] });
    await p.mount(h(N.NeedsPanel, { route: { panel: "needs" }, navKey: "needs:|1|en" })); await settle(6);
    expect(text()).toContain("AI accounts"); expect(text()).toContain("AI account needs connecting");
    expect(p.root.querySelectorAll(".n-item a")).toEqual([]); fire(btn("Connect account"), "click");
    expect(shell.shellStore.get().dialog.Component).toBe(S.BrowserSignInDialog);
  });
});


describe("#2599 installer dashboard handoff", () => {
  it("accepts only known non-secret backend IDs in navigation", () => {
    expect(S.installerSignInBackends("?backend_signins=kiro-cli%2Ccodex%2Cantigravity")).toEqual(["kiro-cli", "codex", "antigravity"]);
    for (const value of ["", "?backend_signins=codex;whoami", "?backend_signins=unknown", "?backend_signins=codex,,,,"]) expect(S.installerSignInBackends(value)).toBeNull();
  });
  it("opens the installer guide only after the local-admin endpoint answered", async () => {
    const before = location.pathname + location.search;
    history.pushState(null, "", "/settings/agents?backend_signins=codex%2Cantigravity");
    try {
      answer = r => r.url === "/ui/browser-backend-signins" ? { selected: [], pending: [], states: {}, skipped: [], login: null, ready: true } : { targets: [], login: null };
      S.installSignIn(); await settle(12);
      expect(shell.shellStore.get().dialog?.Component).toBe(S.BrowserSignInDialog);
      expect(shell.shellStore.get().dialog?.props).toEqual({ backends: ["codex", "antigravity"] });
      expect(reqs.every(r => r.method === "GET")).toBe(true);
    } finally { history.replaceState(null, "", before); }
  });
  it("merges the checklist without starting a CLI, with an explicit per-backend console fallback", async () => {
    let snapshot = { selected: ["kiro-cli"], pending: ["kiro-cli"], skipped: [], states: { "kiro-cli": "invalid", codex: "invalid", antigravity: "console_only" }, console: ["antigravity"], login: null, ready: false };
    answer = r => {
      if (r.url !== "/ui/browser-backend-signins") return {};
      if (r.body?.operation === "add") { const selected = [...snapshot.selected, ...r.body.backends]; snapshot = { ...snapshot, selected, pending: selected }; }
      return snapshot;
    };
    await p.mount(h(S.BrowserSignInDialog, { backends: ["codex", "antigravity"] })); await settle(12);
    // M-4274: only the missing ones, added server-side to what is selected now.
    expect(reqs.filter(r => r.body?.operation === "add").map(r => r.body.backends)).toEqual([["codex", "antigravity"]]);
    expect(reqs.some(r => r.body?.operation === "select")).toBe(false);
    expect(reqs.filter(r => ["start", "input", "cancel"].includes(r.body?.operation))).toEqual([]);
    expect(text()).toContain("Antigravity (console fallback)");
    // The installer's list (several backends, `backends`) is not the single-account dialog: "Sign in later" and "Check connections" stay, as the checklist needs them.
    expect(text()).not.toContain("Connect your AI accounts"); expect(btn("Check connections")).toBeDefined(); expect(text()).toContain("Connect later");
    expect(btn("antigravity · Use console fallback")).toBeUndefined();
    fire(btn("codex · Use console fallback"), "click"); await settle(4);
    expect(reqs.some(r => r.body?.operation === "cancel")).toBe(true);
    expect(shell.shellStore.get().dialog.props).toMatchObject({ backend: "codex" });
  });
});
