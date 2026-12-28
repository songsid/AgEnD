/**
 * S-974: pictures of the app's first-use screens on a real Windows, for the first-use guidance proposal. A side
 * branch's tool, never merged. It is the app's test main, as test/e2e/win-harness.ts is, for the GitHub Windows job
 * only, and drives a scratch fleet that its runner (win-capture-run.mjs) set up in one folder. Traditional Chinese.
 *
 * Two phases, each one run of this file (`E2E_PHASE`):
 *
 *   new    a new person's home (no agents, this PC's Windows CLIs off, no AI tool): the first page, WSL chosen,
 *          Windows chosen and stopped, Start, the empty dashboard, New agent's first page, Settings → Runtime with
 *          the switch off and what turning it on asks, the AI accounts page and what it says when 連接 is pressed
 *          for Claude Code; then Stop.
 *   ready  a home with that switch on and a stand-in Claude Code installed: Start, Settings → Runtime after 偵測,
 *          New agent's three pages, and the chat with the first answer; then Stop.
 *
 * Every picture is of the app's own pages (`capturePage`), never of the desktop: the bar as `<name>-app.png`, the
 * dashboard below it as `<name>-dashboard.png`, and the words of both as `<name>.txt`. Before each one every page's
 * address, text and fields are searched for the web token and every sign-in code, and for a sign-in link. A scene
 * that fails is written down with a picture of where it stopped, and the next scene still runs.
 */
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { app, nativeTheme, webContents } from "electron";
import { registerShellScheme, startShell, type RunningShell } from "../../src/app.js";
import { loadShellConfig } from "../../src/config.js";
import { useConfiguredDataDir } from "../../src/data-dir.cjs";
import type { DaemonRuntime } from "../../src/daemon-runtime.js";

const env = (name: string): string => {
  const value = process.env[name];
  if (value === undefined || value === "") throw new Error(`${name} is not set`);
  return value;
};
const PHASE = env("E2E_PHASE");
const OUT = env("E2E_OUT");
const PRIVATE = env("E2E_PRIVATE");
const SCRATCH = env("E2E_SCRATCH");
/** AgEnD's default port: a real fleet's. This file refuses to drive anything on it. */
const LIVE_PORT_FORBIDDEN = 19280;
/** What the stand-in answers (win-capture-run.mjs writes it into the stand-in's copy): how the chat's first answer is known. */
const ANSWER = "我已經準備好了";

interface Note { name: string; ok: boolean; info?: unknown }
const notes: Note[] = [];
const note = (name: string, ok: boolean, info?: unknown): void => {
  notes.push({ name, ok, ...(info === undefined ? {} : { info }) });
  console.log(`${ok ? "ok  " : "FAIL"} ${PHASE} ${name}${info === undefined ? "" : ` ${JSON.stringify(info).slice(0, 600)}`}`);
};
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
async function waitFor<T>(what: string, read: () => T | Promise<T>, good: (value: T) => boolean, timeoutMs: number): Promise<T> {
  const deadline = performance.now() + timeoutMs;
  let last: T;
  for (;;) {
    last = await read();
    if (good(last)) return last;
    if (performance.now() > deadline) throw new Error(`timed out waiting for ${what}; last seen: ${JSON.stringify(last).slice(0, 300)}`);
    await sleep(250);
  }
}
const within = <T>(what: string, work: Promise<T>, ms = 15_000): Promise<T> =>
  Promise.race([work, new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} did not answer in ${ms} ms`)), ms))]);
/** A sign-in link or a sign-in page's address, anywhere in what a page shows: such a page is never pictured. */
const SIGN_IN_LINK = /https?:\/\/[^\s"'<>]*(?:oauth|authorize|claude\.ai|claude\.com|anthropic\.com|auth\.openai\.com|\/device)/i;

async function main(): Promise<void> {
  const config = loadShellConfig({ env: process.env, homedir: homedir(), readFile: path => readFileSync(path, "utf-8"), isFile: path => existsSync(path) && statSync(path).isFile() });
  const home = config.runtime.agendHome;
  const codes: string[] = [];
  const counts = { starts: 0, stops: 0, confirms: 0, looks: 0 };
  const wrapRuntime = (inner: DaemonRuntime): DaemonRuntime => ({
    kind: inner.kind, tellsLeftovers: inner.tellsLeftovers, label: inner.label, origin: inner.origin, startLogPath: inner.startLogPath,
    probe: () => { counts.looks += 1; return inner.probe(); },
    start: stillWanted => { counts.starts += 1; return inner.start(stillWanted); },
    stop: (generation, stillWanted) => { counts.stops += 1; return inner.stop(generation, stillWanted); },
    agents: () => inner.agents(),
    issueSigninCode: async () => {
      const code = await inner.issueSigninCode();
      codes.push(code.reveal());
      writeFileSync(join(PRIVATE, `codes-${PHASE}.json`), JSON.stringify(codes), { mode: 0o600 });
      return code;
    },
  });
  const shell: RunningShell = await startShell(app, {
    config, logDir: join(app.getPath("userData"), "logs"), dataDir: app.getPath("userData"), locale: "zh-TW", wrapRuntime,
    openExternal: () => { /* nothing leaves the app in this capture */ },
    confirmStop: async () => { counts.confirms += 1; return true; },
    confirmBrowserOn: async () => false,
  });
  const origin = shell.runtime.origin;
  // Before anything is pressed: a scratch fleet in the runner's own folder, never a default one.
  if (Number(new URL(origin).port) === LIVE_PORT_FORBIDDEN || !home.toLowerCase().startsWith(SCRATCH.toLowerCase())) throw new Error("this file only drives a scratch fleet");

  const shellPage = shell.window.webContents, dashboard = shell.dashboardView.webContents;
  const inShell = <T>(js: string): Promise<T> => within("the app's page", shellPage.executeJavaScript(js, true) as Promise<T>);
  const inDash = <T>(js: string, ms = 20_000): Promise<T> => within("the dashboard", dashboard.executeJavaScript(js, true) as Promise<T>, ms);
  const press = (id: string): Promise<void> => inShell(`document.getElementById(${JSON.stringify(id)}).click()`);
  const WORDS = `JSON.stringify([location.href, document.title, document.documentElement ? document.documentElement.innerText : "",
    ...Array.from(document.querySelectorAll("input,textarea")).map(el => el.value)])`;
  /** Why no picture may be taken now: a secret or a sign-in link is on a page. "": nothing of the kind. */
  const notToBePictured = async (): Promise<string> => {
    const token = existsSync(join(home, "web.token")) ? readFileSync(join(home, "web.token"), "utf-8").trim() : "";
    const secrets = [...codes, ...codes.map(code => code.replace("-", "")), ...(token ? [token] : [])];
    for (const contents of webContents.getAllWebContents()) {
      if (contents.getURL() === "") continue;
      const shown = await within("a page", contents.executeJavaScript(WORDS, true) as Promise<string>);
      if (secrets.some(secret => shown.includes(secret) || contents.getURL().includes(secret))) return "a token or a sign-in code is on a page";
      if (SIGN_IN_LINK.test(shown)) return "a sign-in link is on a page";
    }
    return "";
  };
  /** Both pages have drawn what they now hold: two frames each, and a moment for fonts and transitions. */
  const drawn = async (): Promise<void> => {
    const frames = `new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true))))`;
    try { await inShell(frames); } catch { /* the picture is taken anyway */ }
    if (shell.dashboardView.getVisible()) { try { await inDash(frames); } catch { /* the picture is taken anyway */ } }
    await sleep(700);
  };
  const lastPicture = new Map<string, string>();
  const capture = async (name: string): Promise<boolean> => {
    await drawn();
    const why = await notToBePictured();
    note(`${name}: nothing secret and no sign-in link is on any page, so the picture is taken`, why === "", why === "" ? undefined : why);
    if (why !== "") return false;
    const appPicture = (await shellPage.capturePage()).toPNG();
    writeFileSync(join(OUT, `${name}-app.png`), appPicture);
    // A picture that is byte for byte the one before it was taken before the page was drawn again: said, not hidden.
    const appKey = appPicture.toString("base64").slice(0, 200_000);
    note(`${name}: the bar's picture differs from the one before it`, lastPicture.get("app") !== appKey, { bytes: appPicture.length });
    lastPicture.set("app", appKey);
    let words = `[the app's page]\n${String(await inShell<string>(`document.documentElement.innerText`)).trim()}\n`;
    if (shell.dashboardView.getVisible()) {
      const dashPicture = (await dashboard.capturePage()).toPNG();
      writeFileSync(join(OUT, `${name}-dashboard.png`), dashPicture);
      const at = new URL(dashboard.getURL());
      words += `\n[the dashboard, at ${at.pathname}]\n${String(await inDash<string>(`document.body ? document.body.innerText : ""`)).trim()}\n`;
    }
    writeFileSync(join(OUT, `${name}.txt`), words);
    return true;
  };
  /** One scene: a failure is written down with a picture of where it stopped, and the next scene still runs. */
  const scene = async (name: string, work: () => Promise<void>): Promise<boolean> => {
    try { await work(); note(`scene ${name}`, true); return true; }
    catch (err) {
      note(`scene ${name}`, false, String((err as Error).message).slice(0, 500));
      try { await capture(`${name}-STOPPED`); } catch { /* a page that cannot be pictured */ }
      return false;
    }
  };

  // ── The dashboard, driven as a person would: by what a button says ──
  /** Presses the last enabled, visible button whose words begin with `words`. False: there is none. */
  const pressWords = (words: string): Promise<boolean> => inDash(`(() => { const want = ${JSON.stringify(words)};
    const all = Array.from(document.querySelectorAll("button")).filter(b => !b.disabled && b.offsetParent !== null && b.textContent.trim().startsWith(want));
    if (all.length === 0) return false; all[all.length - 1].click(); return true; })()`);
  const has = (selector: string): Promise<boolean> => inDash(`!!document.querySelector(${JSON.stringify(selector)})`);
  const click = (selector: string): Promise<boolean> => inDash(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.click(); return true; })()`);
  const dashWords = (): Promise<string> => inDash(`document.body ? document.body.innerText : ""`);
  const buttonsShown = (): Promise<string[]> => inDash(`Array.from(document.querySelectorAll("button")).filter(b => b.offsetParent !== null).map(b => (b.disabled ? "(off) " : "") + b.textContent.trim().slice(0, 30)).filter(text => text !== "").slice(-40)`);
  const go = async (path: string, wait = 2500): Promise<void> => { await dashboard.loadURL(`${origin}${path}`); await sleep(wait); };
  /** Types into the field that has the focus, as a keyboard would; where that does not arrive, sets the value and says so to the page. */
  const typeInto = async (selectorJs: string, text: string): Promise<string> => {
    const focused = await inDash<boolean>(`(() => { const el = ${selectorJs}; if (!el) return false; el.focus(); return document.activeElement === el; })()`);
    if (!focused) throw new Error(`the field was not found: ${selectorJs.slice(0, 80)}`);
    dashboard.focus();
    await dashboard.insertText(text);
    await sleep(400);
    const value = await inDash<string>(`(() => { const el = ${selectorJs}; return el ? String(el.value) : ""; })()`);
    if (value === text) return "typed";
    await inDash(`(() => { const el = ${selectorJs}; const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value").set; set.call(el, ${JSON.stringify(text)}); el.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await sleep(300);
    return "set";
  };
  const openNewAgent = async (): Promise<void> => {
    await go("/ui", 2500);
    const opened = (await click(".p-chat .panel-body .btn-primary")) || (await click(".side-new"));
    if (!opened) throw new Error("no 新增 Agent button was found");
    await waitFor("New agent's first page", () => has(".agent-create-stage"), found => found, 20_000);
    await sleep(1500);
  };
  const stopFleet = async (): Promise<void> => {
    if (shell.status().state !== "running") return;
    await press("stop");
    await waitFor("the fleet to stop", () => shell.status().state, state => state === "stopped" || state === "failed", 180_000);
    note("the fleet was stopped through the app", shell.status().state === "stopped", { state: shell.status().state, counts });
  };
  const startFleet = async (): Promise<void> => {
    await waitFor("the first look", () => shell.status().state, state => state === "stopped" || state === "running", 60_000);
    if (shell.status().state !== "running") await press("start");
    await waitFor("the fleet to run", () => shell.status().state, state => state === "running" || state === "failed", 240_000);
    if (shell.status().state !== "running") throw new Error(`the fleet did not start: ${String(shell.status().detail).slice(0, 200)}`);
    await waitFor("the dashboard to open", () => shell.status().dashboard, state => state === "open" || state === "failed" || state === "signin-page", 120_000);
    if (shell.status().dashboard !== "open") throw new Error(`the dashboard did not open: ${String(shell.status().dashboardDetail).slice(0, 200)}`);
    await sleep(2500);
  };

  shellPage.on("console-message", (_event, level, message) => { if (level >= 2) console.log(`[app page] ${String(message).slice(0, 300)}`); });
  note("the window", true, { content: shell.window.getContentSize(), language: app.getLocale(), theme: nativeTheme.shouldUseDarkColors ? "dark" : "light" });

  if (PHASE === "new") {
    interface SetupPage { open: boolean; steps: number; pc: number }
    const setupPage = (): Promise<SetupPage> => inShell(`(() => ({ open: !document.getElementById("setup").hidden, steps: document.querySelectorAll("#setup-wsl-steps li").length,
      pc: Array.from(document.querySelectorAll("#setup-pc dt")).filter(dt => dt.nextElementSibling && dt.nextElementSibling.textContent !== "").length }))()`);
    await scene("b1", async () => {
      await waitFor("the first page with what was found on this PC", setupPage, page => page.open && page.pc === 6, 60_000);
      await capture("b1-first-page");
    });
    await scene("b2", async () => {
      await inShell(`document.querySelector('.setup-option[data-where="wsl"] .setup-use').click()`);
      await waitFor("the WSL steps", setupPage, page => page.steps > 0, 15_000);
      await capture("b2-wsl-chosen");
    });
    const started = await scene("b3-b4", async () => {
      await inShell(`document.querySelector('.setup-option[data-where="windows"] .setup-use').click()`);
      await waitFor("the first page to close", setupPage, page => !page.open, 15_000);
      await waitFor("the first look", () => shell.status().state, state => state === "stopped", 30_000);
      await capture("b3-windows-stopped");
      await startFleet();
      await capture("b4-running-empty-dashboard");
    });
    if (started) {
      await scene("b5", async () => {
        await openNewAgent();
        note("b5: the places an agent can run that the first page offers", true, await inDash(`Array.from(document.querySelectorAll('input[name="agent-runtime"]')).map(el => el.value + (el.disabled ? " (off)" : ""))`));
        await capture("b5-new-agent-page1");
        await click('input[name="agent-runtime"][value="wsl"]'); await sleep(1500);
        await capture("b5-new-agent-page1-chosen");
        await pressWords("取消"); await sleep(600);
      });
      await scene("b7-0", async () => {
        await go("/settings/runtimes", 3500);
        await waitFor("the switch for this PC's Windows CLIs", () => has("#runtimeWindowsCli"), found => found, 30_000);
        note("b7-0: the switch is off in a new home", (await inDash<boolean>(`document.getElementById("runtimeWindowsCli").checked`)) === false);
        await capture("b7-0-runtime-switch-off");
        // What turning it on asks: the question is photographed and not answered, so this home stays a new person's.
        await click("#runtimeWindowsCli"); await sleep(2500);
        note("b7-0b: what is on the page after the switch was pressed", true, { buttons: await buttonsShown() });
        await capture("b7-0b-switch-pressed");
        if (!(await pressWords("取消"))) await pressWords("關閉");
        await sleep(800);
      });
      await scene("b6", async () => {
        await go("/settings/accounts", 5000);
        await capture("b6-0-accounts");
        // The first 連接 on the page is Claude Code's: its card comes first.
        const before = await dashWords();
        note("b6: the page names Claude Code and offers 連接", /Claude Code/.test(before) && /連接/.test(before));
        if (!(await inDash<boolean>(`(() => { const all = Array.from(document.querySelectorAll("button")).filter(b => !b.disabled && b.offsetParent !== null && b.textContent.trim() === "連接"); if (all.length === 0) return false; all[0].click(); return true; })()`))) throw new Error("no 連接 button was found");
        await sleep(3500);
        note("b6-1: what is on the page after 連接 was pressed", true, { buttons: await buttonsShown() });
        await capture("b6-1-connect-pressed");
        // One step further, once, if the page asks to go on: what a fleet on Windows then says. A sign-in that really
        // starts shows a link, and then no picture is taken (capture refuses) and it is cancelled below.
        const further = ["我了解", "繼續", "開始", "連接", "登入", "下一步", "確定"];
        let pressed = "";
        for (const words of further) {
          const inDialog = await inDash<boolean>(`(() => { const want = ${JSON.stringify(words)}; const box = document.querySelector('dialog[open], [role="dialog"], .dlg, .drawer');
            if (!box) return false; const all = Array.from(box.querySelectorAll("button")).filter(b => !b.disabled && b.offsetParent !== null && b.textContent.trim().startsWith(want));
            if (all.length === 0) return false; all[all.length - 1].click(); return true; })()`);
          if (inDialog) { pressed = words; break; }
        }
        note("b6-2: a button in the dialog was pressed to go one step further", true, { pressed: pressed === "" ? "none: the dialog offered none of the expected words" : pressed });
        if (pressed !== "") {
          await sleep(6000);
          note("b6-2: what is on the page after that", true, { buttons: await buttonsShown() });
          await capture("b6-2-one-step-further");
        }
        for (const words of ["取消登入", "取消", "關閉"]) { if (await pressWords(words)) { await sleep(1500); break; } }
        await capture("b6-3-afterwards");
      });
      await scene("stop", stopFleet);
    }
  } else if (PHASE === "ready") {
    const started = await scene("start", startFleet);
    if (started) {
      await scene("b7-1", async () => {
        await go("/settings/runtimes", 3500);
        await waitFor("the button that looks for this PC's CLIs", () => inDash<boolean>(`(() => { const b = document.querySelector(".runtime-probe"); return !!b && !b.disabled; })()`), found => found, 60_000);
        note("b7-1: the switch is on in this home", (await inDash<boolean>(`document.getElementById("runtimeWindowsCli") ? document.getElementById("runtimeWindowsCli").checked : null`)) === true);
        await click(".runtime-probe");
        await waitFor("Claude Code on this PC's card", dashWords, words => /Claude Code/.test(words) && /2\.\d+\.\d+/.test(words), 120_000);
        await sleep(1500);
        await capture("b7-1-runtime-switch-on-tool-found");
      });
      const created = await scene("b7-new-agent", async () => {
        await openNewAgent();
        await capture("b7-2-new-agent-page1");
        if (!(await click('input[name="agent-runtime"][value="windows"]'))) throw new Error("the first page does not offer Windows 本機");
        await sleep(2500);
        // The CLI: Claude Code, if the page did not choose it by itself.
        if (!/Claude Code/.test(await inDash<string>(`(document.querySelector(".agent-create-cli") || document.body).innerText`))) {
          await click(".cli-picker-trigger"); await sleep(800);
          await inDash(`(() => { const el = document.querySelector('[role="menuitemradio"] [data-cli="claude-code"]'); if (el) (el.closest('[role="menuitemradio"]') || el).click(); })()`);
          await sleep(1200);
        }
        await capture("b7-3-page1-windows-chosen");
        if (!(await pressWords("下一步"))) throw new Error(`下一步 cannot be pressed; buttons: ${(await buttonsShown()).join(" | ")}`);
        await sleep(1800);
        await capture("b7-4-page2");
        // The name's field: the one its label 名稱 belongs to.
        const NAME = `(() => { const stage = document.querySelector(".agent-create-stage"); if (!stage) return null;
          const label = Array.from(stage.querySelectorAll("label")).find(l => l.textContent.trim().replace(/[*＊\\s]/g, "") === "名稱");
          if (!label) return null; if (label.control) return label.control; const box = label.closest(".field") || label.parentElement; return box ? box.querySelector("input") : null; })()`;
        note("b7: the name was entered", true, { how: await typeInto(NAME, "helper") });
        await capture("b7-5-page2-named");
        if (!(await pressWords("建立"))) throw new Error(`建立 cannot be pressed; buttons: ${(await buttonsShown()).join(" | ")}`);
        // The last page; on the way a question to confirm may come, which is answered once as its administrator.
        let confirmed = "";
        await waitFor("New agent's last page", async () => {
          if (await has(".agent-create-success")) return true;
          if (confirmed === "") { for (const words of ["確認", "套用", "核准", "同意"]) { if (await pressWords(words)) { confirmed = words; break; } } }
          return false;
        }, done => done, 90_000);
        note("b7: a question to confirm came on the way", true, { pressed: confirmed === "" ? "none" : confirmed });
        await sleep(1200);
        await capture("b7-6-page3-created");
      });
      if (created) await scene("b7-chat", async () => {
        if (!(await pressWords("開啟對話"))) throw new Error(`開啟對話 cannot be pressed; buttons: ${(await buttonsShown()).join(" | ")}`);
        await waitFor("the chat's message box", () => has("#msgIn"), found => found, 30_000);
        await sleep(2000);
        await capture("b7-7-chat-before-first-message");
        note("b7: the first message was entered", true, { how: await typeInto(`document.getElementById("msgIn")`, "你好，請用一句話介紹你自己。") });
        // Sent with the page's own send button.
        if (!(await inDash<boolean>(`(() => { const label = document.querySelector(".send-label"); const b = label ? label.closest("button") : null; if (!b || b.disabled) return false; b.click(); return true; })()`))) throw new Error("the send button cannot be pressed");
        await waitFor("the first answer", dashWords, words => words.includes(ANSWER), 180_000);
        await sleep(2000);
        await capture("b7-8-chat-first-answer");
      });
      await scene("stop", stopFleet);
    }
  } else {
    throw new Error(`unknown phase ${PHASE}`);
  }

  writeFileSync(join(OUT, `result-${PHASE}.json`), JSON.stringify({ phase: PHASE, ok: notes.every(entry => entry.ok), notes, counts, codesIssued: codes.length }, null, 2));
  shell.window.close();
}

const giveUp = (reason: string): void => {
  // Only texts written in this file: it never puts a code or a token in one.
  writeFileSync(join(OUT, `result-${PHASE}.json`), JSON.stringify({ phase: PHASE, ok: false, notes, error: reason }, null, 2));
  console.error(`the capture's main failed: ${reason}`);
  app.exit(1);
};
process.on("uncaughtException", err => { console.error(`uncaught: ${String(err?.message ?? err).slice(0, 400)}`); });
// Traditional Chinese for the dashboard too: it takes its first language from the browser's.
app.commandLine.appendSwitch("lang", "zh-TW");
// As the app's own entry does, before anything else: everything the app keeps goes where the settings say.
useConfiguredDataDir(app, process.env);
app.disableHardwareAcceleration();
registerShellScheme();
setTimeout(() => giveUp("the phase did not finish in 900 s"), 900_000).unref();
void app.whenReady().then(() => { nativeTheme.themeSource = "light"; return main(); }).catch(err => giveUp(String((err as Error).message)));
