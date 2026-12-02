/**
 * M-4032 real-app captures (owned web fixture; no Fleet/CLI starts, accounts, npm or external services): Settings → Advanced →
 * Version and update when the first read of the settings fails (the browser answers GET /api/settings/fleet with a 503 once,
 * the same failure a busy or restarting server gives), then after Try again, with a pin and pause windows set in the real
 * fleet config. Synthetic names only.
 *   1 the failed read: the reason and Try again, no form · 2 after Try again: the real windows, Advanced open with the pin.
 * Desk and phone, light and dark, en and zh-TW.
 *   PW_DIR=<playwright-core> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/update-settings-read-m4032/web.mts
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, caseName, matrix, mounted } from "../smoke-fixture/index.mts";

const OUT = process.env.OUT!, REPO = process.env.REPO!;
mkdirSync(OUT, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [], pictures: [] };
const SOURCES = ["src/ui/shared/update-card-ui.js", "scripts/manual/update-settings-read-m4032/web.mts"];
receipt.sources = SOURCES.map((file) => ({ file, sha256: createHash("sha256").update(readFileSync(join(REPO, file))).digest("hex") }));
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const shot = async (page: any, name: string) => {
  await page.waitForTimeout(500);
  const path = `m4032-${name}.png`;
  await page.screenshot({ path: join(OUT, path) });
  receipt.pictures.push({ path, sha256: createHash("sha256").update(readFileSync(join(OUT, path))).digest("hex") });
};

const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
  { name: "general", general: true, backend: "claude-code", displayName: "General", status: "running" },
  { name: "dev", backend: "claude-code", displayName: "Example helper", status: "running" },
] });
const fm: any = fx.fm;
const launches: string[] = [];
fm.launchInstalledUpdate = async (origin: string) => { launches.push(origin); return null; };
fm.startWebUpdate = async () => { launches.push("web"); return { ok: false, status: 503, error: "capture_no_install" }; };
const { summarize } = await import(REPO + "/src/update-readiness.ts");
const SELF = summarize(["P1", "P2", "P3", "P4", "P5", "P8", "P9"].map((id) => ({ id, ok: true })), Date.now());
fm.updatePreflight = SELF; fm.probeUpdatePreflight = async () => SELF; fm.refreshUpdatePreflight = async () => {};
// The real settings the form must not lose: a pin, two pause windows and a wait limit, in the fleet's own config.
const current = fm.runningAgendVersion();
fm.fleetConfig.updates = { pin: current, pause: [{ days: [1, 2, 3, 4, 5], from: "09:00", to: "18:00" }, { days: [0, 6], from: "10:00", to: "12:00" }], maxIdleWait: 12 };
const W = (zh: boolean, en: string, zhText: string) => (zh ? zhText : en);
const scroll = async (page: any) => page.evaluate(`({ w: innerWidth, s: document.documentElement.scrollWidth })`);
const section = async (page: any) => page.evaluate(`(() => { const s = document.querySelector("#settings-update"); return s ? s.innerText : ""; })()`) as Promise<string>;

for (const c of matrix()) {
  const tag = caseName(c), zh = c.lang === "zh-TW";
  const { page, ctx } = await fx.page(c, { path: "/settings/advanced" });
  const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  let gets = 0, failed = 0;
  // The first settings read fails as a busy server answers it; every later one reaches the real server.
  await page.route((url: URL) => url.pathname === "/api/settings/fleet", async (route: any) => {
    if (route.request().method() !== "GET") return route.continue();
    gets++;
    if (failed === 0) { failed++; return route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "busy" }) }); }
    return route.continue();
  });
  try {
    await page.goto(fx.base + "/settings/advanced"); check(`${tag}: mounted`, await mounted(page, 30000));
    await page.waitForSelector("#settings-update .uc-settings", { timeout: 20000 });
    await page.waitForSelector("#settings-update .uc-read-failed", { timeout: 15000 }).catch(() => {});
    await page.evaluate(`document.querySelector("#settings-update .uc-controls")?.scrollIntoView({ block: "center" })`);
    const s1 = await section(page);
    check(`${tag} 1: the failed read says so`, s1.includes(W(zh, "Couldn't read the update settings, so they can't be changed here right now.", "讀不到更新設定，所以現在無法在這裡修改。")), s1.slice(0, 400));
    const form1 = await page.evaluate(`({ rows: document.querySelectorAll("#settings-update .uc-pause-row").length, inputs: document.querySelectorAll("#settings-update .uc-advanced input").length, saves: [...document.querySelectorAll("#settings-update .uc-controls button")].map((b) => b.innerText.trim()) })`) as any;
    check(`${tag} 1: no form — only Try again`, form1.rows === 0 && form1.inputs === 0 && form1.saves.join("|") === W(zh, "Try again", "再試一次"), form1);
    await shot(page, `${tag}-1-read-failed`);
    await page.locator("#settings-update .uc-controls button", { hasText: W(zh, "Try again", "再試一次") }).click();
    await page.waitForSelector("#settings-update .uc-pause-row", { timeout: 15000 }).catch(() => {});
    await page.locator("#settings-update .uc-advanced summary").click(); await page.waitForTimeout(300);
    await page.evaluate(`document.querySelector("#settings-update .uc-controls")?.scrollIntoView({ block: "start" })`);
    const form2 = await page.evaluate(`({ rows: document.querySelectorAll("#settings-update .uc-pause-row").length, pin: document.querySelector("#settings-update .uc-advanced input")?.value, wait: document.querySelectorAll("#settings-update .uc-advanced input")[1]?.value, alert: !!document.querySelector("#settings-update .uc-read-failed") })`) as any;
    check(`${tag} 2: Try again read the real settings (two windows, the pin, 12 hours)`, gets === 2 && form2.rows === 2 && form2.pin === current && form2.wait === "12" && !form2.alert, { gets, ...form2 });
    await shot(page, `${tag}-2-recovered`);
    check(`${tag}: no page errors`, errors.length === 0, errors);
    check(`${tag}: no sideways scroll`, ((s: any) => s.s <= s.w)(await scroll(page)), await scroll(page));
  } finally { await ctx.close(); }
}
check("nothing was installed: no launch reached", launches.length === 0, launches);
check("nothing was saved: the fleet's settings are as seeded", JSON.stringify(fm.fleetConfig.updates.pause.length) === "2" && fm.fleetConfig.updates.pin === current, fm.fleetConfig.updates);
await fx.close();
const failedChecks = receipt.checks.filter((x: any) => !x.ok).length;
receipt.summary = `${receipt.checks.length - failedChecks}/${receipt.checks.length}`;
writeFileSync(join(OUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(`checks ${receipt.summary}`);
process.exitCode = failedChecks ? 1 : 0;
