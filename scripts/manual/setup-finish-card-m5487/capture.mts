// M-5487: the "Finish setup" card in the real dashboard, through every state: the product's own server, routes, check and
// page (scripts/manual/smoke-fixture), inert agents, no CLI. Only what an agent would do is played: whether it is ready,
// what "Needs you" says of it, and whether it has answered. Measured in each state: neither the messages nor the message
// box move, and the card's sentence fits.
//   REPO=<checkout> PW_DIR=<dir with playwright-core> OUT=<dir> npx tsx scripts/manual/setup-finish-card-m5487/capture.mts
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, shotPath } from "../smoke-fixture/index.mts";

const smoke = "setup-finish-card-m5487", OUT = process.env.OUT!, REPO = process.env.REPO!;
mkdirSync(join(OUT, smoke), { recursive: true });
const receipt: any = { sourceHead: execFileSync("git", ["-C", REPO, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), checks: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail === undefined ? "" : ` ${JSON.stringify(detail)}`}`); };
const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
  { name: "helper", displayName: "Helper", backend: "claude-code" }, { name: "agent-beta", displayName: "Beacon", backend: "claude-code" },
] });
const { SetupCheck } = await import(REPO + "/src/setup-check.ts");
const { beginSetup } = await import(REPO + "/src/setup-progress.ts");
const play = { ready: false, needs: [] as string[], answered: false, sent: 0, ms: 0 };
const fresh = () => {
  Object.assign(play, { ready: false, needs: [], answered: false, ms: 0 }); beginSetup(fx.fm.dataDir, "setup");
  fx.fm.setupCheckInstance = new SetupCheck({ dataDir: fx.fm.dataDir, current: () => true, firstAgent: () => "helper", status: () => "running", startFailed: () => false, prepare: async () => {}, signIn: async () => "unknown", ready: () => play.ready, needsYou: () => play.needs,
    answeredSince: () => play.answered, send: async () => { play.sent++; return true; }, now: () => performance.now() + play.ms, sleep: (ms: number) => new Promise(r => setTimeout(r, Math.min(ms, 100))), log: () => {} });
};
try {
  for (const c of [{ device: "desk", theme: "light", lang: "en" }, { device: "desk", theme: "dark", lang: "zh-TW" }, { device: "phone", theme: "light", lang: "zh-TW" }, { device: "phone", theme: "dark", lang: "en" }] as const) {
    fresh(); const tag = `${c.device}-${c.theme}-${c.lang}`, errors: string[] = [];
    const { ctx, page } = await fx.page(c, { path: "/ui/chat/helper" });
    page.on("pageerror", (e: any) => errors.push(String(e)));
    const card = page.locator(".setup-finish"), state = async (s: string) => page.locator(`.setup-finish[data-state="${s}"]`).waitFor({ timeout: 15_000 });
    const box = () => page.evaluate(() => [".thread-host", ".composer-hit", ".setup-finish", ".setup-finish strong", ".setup-finish-icon"].map(q => { const r = document.querySelector(q)!.getBoundingClientRect(); return [r.top, r.height].map(Math.round); }));
    let first: unknown = null;
    const look = async (name: string) => {
      const now = await box(); first ??= now;
      check(`${tag} ${name}: messages, message box, card, title and icon stay where they are`, JSON.stringify(now) === JSON.stringify(first), now);
      const words = await page.locator(".setup-finish-words").evaluate((e: Element) => [e.scrollHeight, e.clientHeight]);
      check(`${tag} ${name}: the sentence fits`, words[0]! <= words[1]! + 1, { words, text: (await card.locator("p").innerText()).trim() });
      check(`${tag} ${name}: nothing sticks out`, await card.evaluate((e: Element) => { const b = e.getBoundingClientRect(); return [...e.querySelectorAll(".btn, strong")].every(x => { const r = x.getBoundingClientRect(); return r.left >= b.left && r.right <= b.right && r.top >= b.top && r.bottom <= b.bottom; }); }));
      await page.screenshot({ path: shotPath(smoke, tag, name) });
    };
    const ask = () => card.locator(".btn-primary").click();
    await state("open"); await page.waitForTimeout(700); await look("1-open");
    await ask(); await state("waiting"); await look("2-waiting");
    play.needs = ["login"]; play.ms += 6_000; await page.waitForTimeout(300); play.ms += 6_000; await state("failed"); await look("3-signin");
    play.needs = ["usage_limit"]; await ask(); await state("waiting"); await page.waitForTimeout(300); play.ms += 6_000; await state("failed"); await look("4-usage-limit");
    play.needs = []; play.ready = true; await ask(); await state("asked"); await look("5-asked");
    play.ms += 181_000; await state("failed"); await look("6-no-answer");
    await ask(); await state("asked"); play.answered = true; await state("answered"); await page.waitForTimeout(1_500); await look("7-answered");
    await card.locator(".btn-primary").click(); check(`${tag}: Close takes it away`, await card.count() === 0);
    await page.reload(); await page.locator(".thread-host").waitFor(); await page.waitForTimeout(1_500); check(`${tag}: it doesn't come back`, await card.count() === 0);
    fresh(); await page.reload(); await state("open"); await card.locator(".btn-ghost").click(); await card.waitFor({ state: "detached" });
    await page.reload(); await page.locator(".thread-host").waitFor(); await page.waitForTimeout(1_500); check(`${tag}: after Later it stays away`, await card.count() === 0);
    await page.goto(fx.base + "/settings/accounts"); await state("open"); check(`${tag}: Settings still has it, without Later`, await card.locator(".btn-ghost").count() === 0);
    await page.waitForTimeout(500); await page.screenshot({ path: shotPath(smoke, tag, "8-settings") });
    fresh(); await page.goto(fx.base + "/ui/chat/agent-beta"); await page.locator(".thread-host").waitFor(); await page.waitForTimeout(1_500); check(`${tag}: another agent's chat never shows it`, await card.count() === 0);
    check(`${tag}: no page errors`, errors.length === 0, errors); await ctx.close();
  }
} finally {
  await fx.close();
  const failed = receipt.checks.filter((c: any) => !c.ok).length; receipt.summary = `${receipt.checks.length - failed}/${receipt.checks.length}`;
  writeFileSync(join(OUT, smoke, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n"); console.log(`checks ${receipt.summary}`); process.exitCode = failed ? 1 : 0;
}
