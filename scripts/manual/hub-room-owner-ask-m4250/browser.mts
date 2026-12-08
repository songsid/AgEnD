/** M-4250: owned HTTPS/SQLite production Hub HTTP/UI with synthetic people and an inert Fleet publication only. */
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, rmSync, copyFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { s3bRig } from "../../../tests/helpers/hub-s3b-rig.js";
import { personKeyString } from "../../../src/hub/identity.js";
import { createOwnedPki } from "../hub-connector-4c/rig.mjs";
if (process.platform !== "linux" || !process.env.CHROME?.startsWith("/home/") || !process.env.PW_DIR || !process.env.CJK_FONT) throw Error("Pin Linux headless browser/package/font");
const load = Number(readFileSync("/proc/loadavg", "utf8").split(/\s+/)[0]); if (!(load <= 9)) throw Error("Host load exceeds 9");
const out = resolve(process.env.OUT || ".artifacts/m4250/browser"); mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(out, "owned-")), home = join(scratch, "home");
mkdirSync(join(home, ".local/share/fonts"), { recursive: true }); copyFileSync(process.env.CJK_FONT, join(home, ".local/share/fonts/Traditional.otf"));
const pki = createOwnedPki(join(scratch, "pki")), pw = createRequire(join(resolve(process.env.PW_DIR), "package.json"))("playwright-core");
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share") };
for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "WSL_INTEROP"]) delete env[key];
let r: Awaited<ReturnType<typeof s3bRig>> | undefined, browser: any;
const checks: { key: string; ok: boolean }[] = [], errors: string[] = [], foreign: string[] = [];
const check = (key: string, ok: unknown) => { checks.push({ key, ok: !!ok }); if (!ok) throw Error(key); };
const server = createServer({ key: readFileSync(pki.key), cert: readFileSync(pki.cert) }, (req, res) => { if (!r?.http.handle(req, res)) { res.writeHead(404); res.end(); } });
const words = { en: { open: "Chat with it one-to-one", mention: "@ it here" }, "zh-TW": { open: "和它一對一聊天", mention: "在這裡 @ 它" } } as const;
try {
  await new Promise<void>((yes, no) => { server.once("error", no); server.listen(0, "127.0.0.1", yes); });
  const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
  r = await s3bRig({ webOrigin: origin, realAudit: true });
  // The owner is the room's manager (admin); "example-member" is in the room with no grant.
  const member = r.addPerson("example-member", "Example Member"), owner = await r.signIn("admin");
  const fleetId = randomUUID(), link = r.link(fleetId, r.admin, 1, ["welcome-caps-v1", "room-ask-v1"]);
  const exposure = { id: randomUUID(), fleetId, owner: r.admin, displayName: "ISO Flow Analyst", revision: 1, state: "published" as const, dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) };
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [exposure] }, link) as never, link);
  browser = await pw.chromium.launch({ executablePath: process.env.CHROME, headless: true, env, args: ["--no-sandbox"] });
  for (const device of ["desk", "phone"]) for (const lang of ["en", "zh-TW"] as const) {
    const tag = device + "-" + lang, phone = device === "phone", w = words[lang];
    const made = await r.call(owner, "POST", "/hub/v1/rooms", { name: lang === "en" ? "Flow review" : "流程檢查", people: [personKeyString(member)], agents: [exposure.id] });
    check(tag + ": real room", made.status === 200); const roomId = made.json.room.id;
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, isMobile: phone, hasTouch: phone, locale: lang === "en" ? "en-US" : "zh-TW", colorScheme: "dark", ignoreHTTPSErrors: true });
    await context.addInitScript({ content: `window.__name=fn=>fn;localStorage.setItem('agend_lang',${JSON.stringify(lang)});localStorage.setItem('agend_theme','dark');localStorage.setItem('agend_tour_done','1');` });
    await context.route("**/*", (route: any) => { if (new URL(route.request().url()).origin !== origin) { foreign.push("blocked"); return route.abort(); } return route.continue(); });
    const page = await context.newPage(); page.on("pageerror", (e: Error) => errors.push(e.message));
    const signIn = async (who: string) => {
      await context.clearCookies(); await page.goto(`${origin}/ui/hub?room=${roomId}`); await page.fill("#hubLogin", who); await page.fill("#hubPassword", "pw-" + who);
      await page.locator(".hub-signin button[type=submit]").click(); await page.locator(".hub-room-rail-toggle").waitFor();
    };
    const settle = async () => { await page.evaluate(async () => { await document.fonts.ready; await Promise.all(document.getAnimations().filter(a => a.effect?.getComputedTiming().iterations !== Infinity).map(a => a.finished.catch(() => {}))); }); };
    const shot = async (name: string, target: any) => { await target.scrollIntoViewIfNeeded(); await settle(); await page.screenshot({ path: join(out, `${tag}-${name}.png`) }); check(tag + ": " + name + " no page overflow", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)); };
    const card = async () => {
      const row = page.locator(".hub-member-agent .hub-member-open").filter({ hasText: "ISO Flow Analyst" });
      // The list renders after the room loads; the toggle (phone, or a closed rail) only when the row stays hidden.
      if (!await row.waitFor({ timeout: 5000 }).then(() => true, () => false)) await page.locator(".hub-room-rail-toggle").click();
      await row.waitFor(); await row.click(); const box = page.locator(".hub-member-card"); await box.waitFor(); return box;
    };
    try {
      await signIn("admin"); const mine = await card();
      check(tag + ": owner sees @ it here", await mine.getByRole("button", { name: w.mention }).isVisible());
      const open = mine.getByRole("button", { name: w.open });
      check(tag + ": owner sees the one-to-one with no grant", await open.isVisible()); await shot("owner-card", mine);
      const before = page.url(); await open.click(); await page.waitForFunction((u: string) => location.href !== u, before);
      // The owner chat (#4728): the asker's own room for this exposure, with no grant behind it.
      const opened = new URL(page.url()).searchParams.get("room") ?? "";
      check(tag + ": the owner chat opened", opened !== roomId && !!r.db.prepare("SELECT 1 FROM hub_rooms WHERE id=? AND asker=? AND exposure_id=? AND grant_id IS NULL AND state='active'").get(opened, personKeyString(r.admin), exposure.id));
      await page.locator("textarea, [contenteditable=true]").first().waitFor(); await shot("owner-chat", page.locator("body"));
      check(tag + ": no grant made", (r.db.prepare("SELECT COUNT(*) n FROM hub_grants").get() as { n: number }).n === 0);
      await signIn("example-member"); const theirs = await card();
      check(tag + ": member without a grant sees no one-to-one", await theirs.getByRole("button", { name: w.open }).count() === 0); await shot("member-card", theirs);
    } finally { await context.close(); }
  }
  check("no page errors", errors.length === 0); check("no foreign requests", foreign.length === 0);
  writeFileSync(join(out, "receipt.json"), JSON.stringify({ source: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(), diffSha256: createHash("sha256").update(execFileSync("git", ["diff", "HEAD"])).digest("hex"), browser: browser.version(), checks, scope: "Real shipped HTTP/UI/SQLite/audit with inert synthetic people and Fleet; no agent answers" }, null, 2));
  console.log(JSON.stringify({ passed: checks.length }));
} finally { await browser?.close(); server.closeAllConnections(); await new Promise<void>(yes => server.close(() => yes())); await r?.close(); rmSync(scratch, { recursive: true, force: true }); }
