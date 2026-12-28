// S-974: real pictures of the 2.5 web dashboard's first-use screens, for the first-use guidance proposal.
// A side branch's tool, never merged. It photographs a checkout of release/2.5-alpha that it does not change (REPO).
//
// What runs: the product's own pages and servers, in one process, in a scratch home, inside a container.
//   - SET=setup            the page before a fleet exists (`agend setup`), through the product's SetupHost. Nothing is
//                          written or started: the last button is never pressed, and the hand-over to a fleet throws.
//   - SET=general|empty    the dashboard, through the branch's own smoke fixture (scripts/manual/smoke-fixture):
//                          a FleetManager with its web server only. No fleet start, no agent, no CLI, no tmux.
// For SET=setup a stand-in `claude` is on PATH (stand-in/claude): it says a version and nothing else, so that the
// page's own look at this computer finds an AI tool. In the fixture's dashboard such a stand-in changes nothing (the
// first run showed that: the fixture asks no AI tool anything), so the other sets have none.
// Made up here: the agents' names, and what an agent "does" for the Finish-setup card (ready, signed in, answered),
// played exactly as the branch's own capture of that card plays it (scripts/manual/setup-finish-card-m5487).
// Every picture gets a .txt beside it with the page's words, so that what a picture shows can be read and checked.
//
//   REPO=<2.5 checkout> PW_DIR=<dir with node_modules/playwright-core> CHROME=<chromium> OUT=<dir> SET=<set> \
//     node <REPO>/node_modules/tsx/dist/cli.mjs capture-25.mts
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";

const REPO = process.env.REPO ?? "", OUT = process.env.OUT ?? "", SET = process.env.SET ?? "", PW = process.env.PW_DIR ?? "", CHROME = process.env.CHROME ?? "";
for (const [key, value] of Object.entries({ REPO, OUT, SET, PW_DIR: PW, CHROME })) if (!value) throw new Error(`set ${key}`);
mkdirSync(OUT, { recursive: true });
const VIEW = { width: 1280, height: 800 };
const CASE = { device: "desk", theme: "light", lang: "zh-TW" } as const;
const NAME_FIX = "globalThis.__name = (f) => f;";   // tsx wraps named functions in __name(), which a page does not have

const notes: Array<{ set: string; name: string; ok: boolean; detail?: unknown }> = [];
const note = (name: string, ok: boolean, detail?: unknown): void => {
  notes.push({ set: SET, name, ok, detail });
  console.log(`${ok ? "ok  " : "FAIL"} ${SET} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail).slice(0, 500)}`}`);
};
/** The picture first, then its words: a page whose words cannot be read still leaves its picture. */
const shot = async (page: any, name: string, full = false): Promise<void> => {
  await page.screenshot({ path: join(OUT, `${name}.png`), fullPage: full });
  let words = "";
  try { words = await page.locator("body").innerText({ timeout: 5000 }); } catch (error) { words = `(the page's words could not be read: ${String(error).slice(0, 160)})`; }
  let fields = "";
  try { fields = (await page.locator("input:not([type=hidden]):not([type=password]):not(#code):not(#token), textarea, select").evaluateAll((all: any[]) => all.map(one => `${one.id || one.name || one.tagName}=${one.value}`))).join(" | "); } catch { /* none */ }
  writeFileSync(join(OUT, `${name}.txt`), `${words}\n\n[fields] ${fields}\n[address] ${new URL(page.url()).pathname}\n`);
  note(`picture ${name}`, true, { words: words.length });
};
/** One scene: a failure is written down with a picture of where it stopped, and the next scene still runs. */
const scene = async (name: string, page: () => any, work: () => Promise<void>): Promise<void> => {
  try { await work(); note(`scene ${name}`, true); }
  catch (error) {
    note(`scene ${name}`, false, String((error as Error)?.message ?? error).slice(0, 700));
    try { await shot(page(), `${name}-STOPPED`); } catch { /* no page to photograph */ }
  }
};
const pause = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
const finish = (): void => {
  const failed = notes.filter(one => !one.ok).length;
  writeFileSync(join(OUT, `notes-${SET}.json`), JSON.stringify({ set: SET, repoHead: process.env.REPO_HEAD ?? "", failed, notes }, null, 2) + "\n");
  console.log(`${SET}: ${notes.length - failed} of ${notes.length} notes ok`);
  process.exitCode = failed ? 1 : 0;
};

if (SET === "setup") {
  // The page a person gets from `agend setup` (and from the Windows installer's step 5), before any fleet exists.
  process.env.AGEND_HOME = "/tmp/home/.agend";   // before any of AgEnD's modules is loaded; the page shows this path
  mkdirSync(process.env.AGEND_HOME, { recursive: true });
  const { SetupHost } = await import(REPO + "/src/setup-host.ts");
  const pw = createRequire(PW + "/")("playwright-core");
  const browser = await pw.chromium.launch({ executablePath: CHROME });   // no --no-sandbox: Chromium's own sandbox is on
  const started: string[] = [];
  let spawned = 0;
  const open = async (withTool: boolean): Promise<{ host: any; ctx: any; page: any; code: string }> => {
    const home = mkdtempSync("/tmp/agend-demo-");
    const host = new SetupHost({ dataDir: home, configPath: join(home, "fleet.yaml"), port: 0, log: () => {},
      spawnFleet: () => { spawned += 1; throw new Error("no fleet is started in this capture"); },
      // With a tool: Claude Code counts as installed and not signed in, by inert stand-ins. A sign-in that is started throws.
      ...(withTool ? { backendSignIns: ["claude-code"], signInDeps: { installed: async () => ["claude-code"], checkAuth: async () => "invalid",
        transport: (backend: string) => ({ start: async () => { started.push(backend); throw new Error("no sign-in is started in this capture"); },
          capture: async () => "", status: async () => ({ alive: false }), write: async () => {}, close: async () => {} }) } } : {}) });
    const at = await host.start();
    const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: 1, colorScheme: "light", locale: "zh-TW" });
    await ctx.addInitScript(NAME_FIX);
    const page = await ctx.newPage();
    if (withTool) page.on("response", async (response: any) => {
      // The form's own question "which AI tools are on this computer?", as the page really got it answered.
      if (response.url().endsWith("/api/settings/quickstart/environment")) { try { note("the page's own look at this computer", true, { backends: (await response.json()).backends }); } catch { /* not readable */ } }
    });
    await page.goto(`http://127.0.0.1:${at.port}${at.path}`);
    return { host, ctx, page, code: at.code };
  };
  const chinese = async (page: any): Promise<void> => {
    const button = page.locator("#lang").first();
    if ((await button.innerText()).trim() === "中文") { await button.click(); await pause(300); }
  };
  const enter = async (page: any, code: string): Promise<void> => {
    await page.locator("#code").fill(code); await page.locator("#go").click();
    await page.locator("#pickWeb").waitFor({ timeout: 15000 });
    await chinese(page); await pause(500);
  };

  let page: any = null;
  // The same page with no AI tool on the computer was photographed in the first run (a1-1-form-no-ai-tool), without the
  // stand-in on PATH. It is not taken again here: what this process has once found of AI tools may be remembered.
  await scene("a1-with-claude-code", () => page, async () => {
    const one = await open(true); page = one.page;
    await chinese(page);
    await shot(page, "a1-0-code-page");                       // before the code is typed: no code in the picture
    await enter(page, one.code);
    await shot(page, "a1-2-form-as-it-opens");
    await page.locator("#pickWeb").click(); await pause(500);
    await page.locator("#name").scrollIntoViewIfNeeded();
    await shot(page, "a1-3-step1-web-only");                   // step 1, with "this agent is the General"
    await page.locator("#preview").click();
    const plan = page.locator("#planOut");
    if (!(await plan.waitFor({ state: "visible", timeout: 6000 }).then(() => true, () => false))) {
      // The page asks for each sign-in to be done or put off first: put it off, as a person would with "Sign in later".
      const later = page.locator("#setupSignins button").filter({ hasText: /稍後|later/i });
      note("the review needed 'sign in later' first", true, { buttons: await later.count() });
      for (let n = await later.count(); n > 0; n -= 1) { await later.first().click(); await pause(400); }
      await page.locator("#preview").click();
      await plan.waitFor({ state: "visible", timeout: 8000 });
    }
    await page.locator("#finish").scrollIntoViewIfNeeded(); await pause(300);
    await shot(page, "a1-4-step4-before-start");               // step 4: the last button is there and is not pressed
    await shot(page, "a1-5-whole-page", true);
    note("no sign-in was started and no fleet was handed over to", started.length === 0 && spawned === 0, { started, spawned });
    await one.ctx.close(); await one.host.shutdown(false, "capture done");
  });
  await browser.close();
  finish();
  process.exit(process.exitCode ?? 0);
}

if (SET === "general" || SET === "empty") {
  const { bootFixture } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts");
  const { SetupCheck } = await import(REPO + "/src/setup-check.ts");
  const { beginSetup } = await import(REPO + "/src/setup-progress.ts");
  const fx = await bootFixture({ port: 0, classic: false, host: true,
    roster: SET === "general" ? [{ name: "general", backend: "claude-code", general: true }] : [] });
  // What an agent would do, played: nothing is sent to anybody. As in the branch's own capture of this card.
  const play = { ready: false, needs: [] as string[], answered: false, sent: 0, ms: 0 };
  const beginSetupCheck = (firstAgent: string | null): void => {
    Object.assign(play, { ready: false, needs: [], answered: false, ms: 0 });
    beginSetup(fx.fm.dataDir, "setup");
    fx.fm.setupCheckInstance = new SetupCheck({ dataDir: fx.fm.dataDir, current: () => true, firstAgent: () => firstAgent, status: () => "running", startFailed: () => false,
      prepare: async () => {}, signIn: async () => "unknown", ready: () => play.ready, needsYou: () => play.needs, answeredSince: () => play.answered,
      send: async () => { play.sent += 1; return true; }, now: () => performance.now() + play.ms, sleep: (ms: number) => new Promise(done => setTimeout(done, Math.min(ms, 100))), log: () => {} });
  };
  let page: any = null, ctx: any = null;
  const errors: string[] = [];
  try {
    if (SET === "general") beginSetupCheck("general");
    // A new person's browser: the first-run card is not put away.
    ({ ctx, page } = await fx.page(CASE, { storage: { agend_firstrun_dismissed: "0" } }));
    await ctx.addInitScript(NAME_FIX);
    page.on("pageerror", (error: Error) => errors.push(String(error.message).slice(0, 200)));
    await page.setViewportSize(VIEW);
    const card = page.locator(".setup-finish");
    const state = (name: string): Promise<void> => page.locator(`.setup-finish[data-state="${name}"]`).waitFor({ timeout: 15000 });
    const go = async (path: string, wait = 1500): Promise<void> => { await page.goto(fx.base + path); await pause(wait); };

    if (SET === "general") {
      await scene("a2", () => page, async () => {
        await go("/ui/chat/general"); await state("open"); await pause(800);
        await shot(page, "a2-general-chat-finish-setup");
      });
      await scene("a3-not-signed-in", () => page, async () => {
        await card.locator(".btn-primary").click(); await state("waiting");
        await shot(page, "a3-0-waiting");
        play.needs = ["login"]; play.ms += 6000; await pause(300); play.ms += 6000; await state("failed"); await pause(400);
        await shot(page, "a3-1-not-signed-in");
      });
      await scene("a4", () => page, async () => {
        play.needs = []; play.ready = true;
        await card.locator(".btn-primary").click(); await state("asked");
        await shot(page, "a4-0-asked");
        play.answered = true; await state("answered"); await pause(1500);
        await shot(page, "a4-1-setup-complete");
      });
      await scene("a7-no-ai-tool", () => page, async () => {
        await go("/settings/accounts", 3500);
        await shot(page, "a7-0-accounts-no-ai-tool");
        await shot(page, "a7-0-accounts-no-ai-tool-whole", true);
      });
    }

    const newAgent = async (tag: string, create: boolean): Promise<void> => {
      await go("/ui", 1500);
      await page.locator(".p-chat .panel-body .btn-primary").first().click();
      const stage = page.locator(".agent-create-stage");
      await stage.waitFor({ timeout: 15000 }); await pause(1200);
      await shot(page, `a6-${tag}-1-runtime`);
      const local = page.locator('input[name="agent-runtime"][value="wsl"]');
      await local.waitFor({ state: "attached", timeout: 10000 });
      if (!(await local.isChecked())) await page.locator(".agent-runtime-choice").first().click();
      await pause(1500);
      await shot(page, `a6-${tag}-1-runtime-chosen`);
      const next = page.getByRole("button", { name: /下一步/ }).first();
      note(`a6-${tag}: 下一步 can be pressed`, await next.isEnabled().catch(() => false));
      if (!(await next.isEnabled().catch(() => false))) return;
      await next.click(); await pause(1200);
      await shot(page, `a6-${tag}-2-configure`);
      // The name's field, by its label; where the label is not tied to its field, the second field of the page
      // (the first is the folder: the first run typed the name there, which was this script's mistake).
      const byLabel = await page.getByLabel("名稱", { exact: true }).fill("helper", { timeout: 2500 }).then(() => true, () => false);
      if (!byLabel) await page.locator(".agent-create-stage input").nth(1).fill("helper");
      note(`a6-${tag}: the name went into the field found by its label`, true, { byLabel });
      await pause(500);
      await shot(page, `a6-${tag}-2-configure-named`);
      if (!create) return;
      const make = page.getByRole("button", { name: /^建立/ }).first();
      note(`a6-${tag}: 建立 can be pressed`, await make.isEnabled().catch(() => false));
      if (!(await make.isEnabled().catch(() => false))) return;
      // The real button, in a fixture that starts no agent: whatever the page then shows is photographed as it is.
      await make.click();
      const done = await page.locator(".agent-create-success").waitFor({ timeout: 12000 }).then(() => true, () => false);
      note(`a6-${tag}: the last page came`, done);
      await pause(800);
      await shot(page, `a6-${tag}-3-after-create`);
    };

    if (SET === "empty") {
      await scene("a5", () => page, async () => {
        await go("/ui", 2000);
        await shot(page, "a5-0-empty-chat");
        await go("/settings", 2500);
        await shot(page, "a5-1-settings-first-page");
        await shot(page, "a5-1-settings-first-page-whole", true);
      });
      await scene("a3-no-agent", () => page, async () => {
        beginSetupCheck(null);
        await go("/settings/accounts", 3000);
        await card.waitFor({ timeout: 15000 }); await pause(600);
        await shot(page, "a3-2-no-agent-yet");
        await shot(page, "a3-2-no-agent-yet-whole", true);
        await go("/ui", 2000);
        await shot(page, "a5-2-empty-chat-during-setup");
      });
      await scene("a6", () => page, () => newAgent("first-agent", true));
    }
    note("no page error", errors.length === 0, errors.slice(0, 5));
  } finally {
    await fx.close();
    finish();
  }
  process.exit(process.exitCode ?? 0);
}

throw new Error(`unknown SET: ${SET} (setup, general, empty)`);
