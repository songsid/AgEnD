/**
 * M-3950: the Hub owner's agent page, Recent questions card, after a colleague asked the agent one 1:1 question. The
 * actual owned Hub HTTPS/SQLite with the shipped UI; the member side is synthetic frames. No Fleet process, CLI, model,
 * account or external network.
 *
 *   CHROME=<linux chromium> CJK_FONT=<zh-TW font> PW_DIR=<dir with playwright-core> OUT=<dir> \
 *     npx tsx scripts/manual/hub-recent-questions-m3950/capture.mts
 */
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, copyFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { s3bRig } from "../../../tests/helpers/hub-s3b-rig.js";
import { createOwnedPki } from "../hub-connector-4c/rig.mjs";
import { createHubRoomInvitations, HUB_ROOM_INVITATIONS_MIGRATION } from "../../../src/hub/invitations.js";

if (process.platform !== "linux" || !process.env.CHROME?.startsWith("/home/") || process.env.CHROME.includes("/mnt/")) throw Error("Pin a Linux headless browser");
if (!process.env.CJK_FONT) throw Error("Supply a Traditional Chinese font");
const out = resolve(process.env.OUT || ".artifacts/m3950");
mkdirSync(out, { recursive: true });
const scratch = mkdtempSync(join(out, "owned-")), home = join(scratch, "home");
mkdirSync(join(home, ".local/share/fonts"), { recursive: true }); copyFileSync(process.env.CJK_FONT, join(home, ".local/share/fonts/NotoSansCJKtc-Regular.otf"));
const pki = createOwnedPki(join(scratch, "pki"));
const pw = createRequire(join(resolve(process.env.PW_DIR!), "package.json"))("playwright-core");
const env = { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_DATA_HOME: join(home, ".local/share") };
for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "WSL_INTEROP"]) delete env[key];
let r: Awaited<ReturnType<typeof s3bRig>> | undefined, browser: any;
const checks: { key: string; ok: boolean }[] = [], errors: string[] = [], foreign: string[] = [];
const check = (key: string, ok: unknown) => { checks.push({ key, ok: !!ok }); if (!ok) throw Error(key); };
const server = createServer({ key: readFileSync(pki.key), cert: readFileSync(pki.cert) }, (req, res) => { if (!r?.http.handle(req, res)) { res.writeHead(404); res.end(); } });
const lead = { en: "What they asked goes only to the agent's own conversation; it isn't posted in your Fleet chat.", "zh-TW": "問題只會送到這個 Agent 自己的對話裡，不會貼到你 Fleet 的聊天。" };
try {
  await new Promise<void>((yes, no) => { server.once("error", no); server.listen(0, "127.0.0.1", yes); });
  const origin = `https://127.0.0.1:${(server.address() as { port: number }).port}`;
  r = await s3bRig({ webOrigin: origin, realAudit: true });
  HUB_ROOM_INVITATIONS_MIGRATION.up(r.db); r.httpDeps.roomInvitations = (core, host) => createHubRoomInvitations(core, host); await r.restartHttp();
  r.addPerson("example-asker", "Example colleague");
  const owner = r.admin, fleetId = randomUUID(), exposureId = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: Date.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, s => {
    s.fleets.push({ id: fleetId, owner, generation: 1, credentialHash: "a".repeat(64), status: "active", label: "Example Fleet" });
  });
  const link = r.link(fleetId, owner, 1, ["welcome-caps-v1", "room-ask-v1", "agent-catalog-v1", "exposure-request-v1", "agent-catalog-lapse-v1"]);
  r.http.memberConnected!(link);
  await r.http.receive(r.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes",
    revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
  await r.http.receive(r.frame("agent.catalog", { enabled: true, requests: true, revision: "c".repeat(64), agents: [{ instance: "notes", displayName: "Notes",
    description: "Summarizes public notes", avatar: null, kind: "agent", general: false, shareable: true,
    exposure: { id: exposureId, revision: 1, state: "published" } }] }, link) as never, link);
  const o = await r.signIn("admin"), a = await r.signIn("example-asker");
  const grant = await r.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login: "example-asker", days: 7 });
  check("grant created", grant.status === 200);
  const direct = await r.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: grant.json.grant.id });
  check("direct created", direct.status === 200);
  check("question accepted", (await r.call(a, "POST", `/hub/v1/rooms/${direct.json.room.id}/messages`, {
    text: "Please summarize the next steps.", mentions: [], idempotencyKey: randomUUID() })).status === 200);
  browser = await pw.chromium.launch({ executablePath: process.env.CHROME, headless: true, env, args: ["--no-sandbox", "--disable-dev-shm-usage"] });
  for (const [device, theme, lang] of [["desk", "light", "en"], ["phone", "dark", "zh-TW"]] as const) {
    const phone = device === "phone", tag = `${device}-${theme}-${lang}`;
    const context = await browser.newContext({ viewport: phone ? { width: 390, height: 844 } : { width: 1366, height: 900 }, isMobile: phone, hasTouch: phone,
      locale: lang === "en" ? "en-US" : "zh-TW", colorScheme: theme, ignoreHTTPSErrors: true });
    await context.addInitScript({ content: `window.__name=fn=>fn;localStorage.setItem('agend_lang',${JSON.stringify(lang)});localStorage.setItem('agend_theme',${JSON.stringify(theme)});localStorage.setItem('agend_tour_done','1');` });
    const eq = o.cookie.indexOf("="); await context.addCookies([{ name: o.cookie.slice(0, eq), value: o.cookie.slice(eq + 1), url: origin, secure: true, httpOnly: true }]);
    await context.route("**/*", (route: any) => { if (new URL(route.request().url()).origin !== origin) { foreign.push("blocked"); return route.abort(); } return route.continue(); });
    const page = await context.newPage(); page.setDefaultTimeout(15_000); page.on("pageerror", (e: Error) => errors.push(e.message));
    try {
      await page.goto(`${origin}/ui/hub/exposures?agent=${exposureId}`);
      const card = page.locator("section.card", { hasText: lead[lang] });
      await card.waitFor(); await page.locator(".hub-rows .hub-row", { hasText: "Example colleague" }).last().waitFor();
      await page.evaluate(() => document.fonts.ready); await page.waitForTimeout(500);
      check(tag + ": new lead shown", await card.count() === 1);
      check(tag + ": asker row shown", (await card.innerText()).includes("Example colleague"));
      check(tag + ": old lead gone", !(await page.locator("body").innerText()).match(/stays in your fleet's chat|留在你 Fleet 的聊天裡/));
      await card.scrollIntoViewIfNeeded();
      await card.screenshot({ path: join(out, `${tag}-card.png`) });
      await page.screenshot({ path: join(out, `${tag}-page.png`) });
      check(tag + ": no overflow", await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    } finally { await context.close(); }
  }
  check("no page errors", errors.length === 0); check("no foreign requests", foreign.length === 0);
  writeFileSync(join(out, "receipt.json"), JSON.stringify({ checks, errors }, null, 1));
  console.log(JSON.stringify({ passed: checks.length }));
} finally {
  await browser?.close(); server.closeAllConnections(); await new Promise<void>(yes => server.close(() => yes())); await r?.close();
  rmSync(scratch, { recursive: true, force: true });
}
