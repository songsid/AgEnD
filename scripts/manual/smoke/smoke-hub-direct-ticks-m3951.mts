/**
 * M-3951 (UI-1 + UI-2): a 1:1 Hub chat sends like the Fleet chat. In a real browser on a real Hub (HTTPS + SQLite, a
 * synthetic directory and a scripted member link: no Fleet, agent, native process or account), one question is sent and
 * walked through the Hub's stages:
 *   sending   — the Hub has not answered the send yet (its POST is held): the bubble is drawn with ◷, the box is empty;
 *   queued    — the Hub stored it: ◷;
 *   delivered — the Fleet's receipt: ✓;
 *   working   — the begin lease and the agent's "working" state: ✓✓ and the work bar 「… 正在處理」.
 * BASELINE=1 (the base): records what the base draws (no mark) instead of asserting the marks.
 * Cases: desk light en, desk dark zh-TW, phone light zh-TW, phone dark en. Pictures: <case>-<step>.png; checks.json.
 *   REPO=<checkout> OUT=<dir> PW_DIR=<dir with playwright-core> [CHROME=<path>] npx tsx scripts/manual/smoke/smoke-hub-direct-ticks-m3951.mts
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
const repo = process.env.REPO!, out = process.env.OUT!, pwDir = process.env.PW_DIR!, baseline = process.env.BASELINE === "1";
if (!repo || !out || !pwDir) throw Error("REPO/OUT/PW_DIR required");
mkdirSync(out, { recursive: true });
const { s3bRig } = await import(repo + "/tests/helpers/hub-s3b-rig.ts");
const { freeHubPort } = await import(repo + "/tests/helpers/hub-rig.ts");
const { provisionHubIdentity } = await import(repo + "/src/hub/tls.ts");
const port = await freeHubPort(), origin = `https://127.0.0.1:${port}`;
const rig = await s3bRig({ webOrigin: origin });
const keys = mkdtempSync(join(out, "owned-keys-")); chmodSync(keys, 0o700);
await provisionHubIdentity({ home: keys, memberOrigin: origin });
const server = createServer({ key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) },
  (req, res) => { if (!rig.http.handle(req, res)) { res.writeHead(404); res.end(); } });
await new Promise<void>((r, j) => { server.once("error", j); server.listen(port, "127.0.0.1", r); });
const pw = createRequire(pwDir + "/")("playwright-core");
const browser = await pw.chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
const receipt: any = { source: execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim(), baseline, cases: [], pageErrors: [], foreign: [] };
const check = (ok: unknown, msg: string) => { if (!ok) throw Error(msg); };
const shot = async (p: any, n: string) => { await p.evaluate(() => document.fonts.ready); await p.screenshot({ path: join(out, n + ".png"), fullPage: false }); };
const cases = [{ device: "desk", theme: "light", lang: "en" }, { device: "desk", theme: "dark", lang: "zh-TW" }, { device: "phone", theme: "light", lang: "zh-TW" }, { device: "phone", theme: "dark", lang: "en" }];
const QUESTION = "Can you summarise yesterday's release notes in three lines?";
const owner = rig.addPerson("owner", "Owner"), o = await rig.signIn("owner");
try {
  for (const [i, c] of cases.entries()) {
    const tag = `${c.device}-${c.theme}-${c.lang}`, row: any = { tag, steps: {} }; receipt.cases.push(row);
    // One agent ("Notes") shared with one asker, on its own member link; the asker's 1:1 room.
    const fleetId = randomUUID(), exposureId = randomUUID(), link = rig.link(fleetId, owner);
    // A current member: it reports its agents' state (welcome-caps-v1 + room-ask-v1).
    for (const feature of ["welcome-caps-v1", "room-ask-v1"]) (link.features as Set<string>).add(feature);
    await rig.http.receive(rig.frame("exposure.snapshot", { revision: 1, exposures: [{ id: exposureId, fleetId, owner, displayName: "Notes", revision: 1, state: "published", dataViewId: "v", allowedTools: [], policyDigest: "b".repeat(64) }] }, link) as never, link);
    await rig.http.receive(rig.frame("agent.state", { exposureId, state: "idle" }, link) as never, link);
    const login = "alex" + i; rig.addPerson(login, "Alex"); const a = await rig.signIn(login);
    const granted = await rig.call(o, "POST", "/hub/v1/grants", { exposureId, exposureRevision: 1, login, days: 7 });
    const room = (await rig.call(a, "POST", "/hub/v1/rooms", { exposureId, grantId: granted.json.grant.id })).json.room.id as string;
    const ctx = await browser.newContext({ viewport: c.device === "phone" ? { width: 390, height: 844 } : { width: 1366, height: 900 }, isMobile: c.device === "phone",
      hasTouch: c.device === "phone", locale: c.lang === "en" ? "en-US" : "zh-TW", colorScheme: c.theme, ignoreHTTPSErrors: true });
    await ctx.addInitScript({ content: `window.__name=fn=>fn;localStorage.setItem('agend_lang',${JSON.stringify(c.lang)});localStorage.setItem('agend_theme',${JSON.stringify(c.theme)});` });
    // Hold the send's POST until the "sending" picture is taken (what a slow Hub answer looks like).
    let release: () => void = () => {}; const held = new Promise<void>((done) => { release = done; });
    await ctx.route("**/*", async (route: any) => {
      const req = route.request(), u = new URL(req.url());
      if (u.origin !== origin) { receipt.foreign.push(u.origin); return route.abort(); }
      if (req.method() === "POST" && u.pathname === `/hub/v1/rooms/${room}/messages`) await held;
      return route.continue();
    });
    const p = await ctx.newPage(); p.setDefaultTimeout(15000);
    p.on("pageerror", (e: any) => receipt.pageErrors.push(`${tag}: ${String(e)}`));
    const mark = async () => p.evaluate(() => { const b = [...document.querySelectorAll(".msg")].filter((x) => x.textContent?.includes("release notes")).pop();
      const t = b?.querySelector(".tick"); return t ? t.className.replace(/^tick /, "") : null; });
    try {
      await p.goto(origin + "/ui/hub"); await p.fill("#hubLogin", login); await p.fill("#hubPassword", "pw-" + login);
      await p.locator(".hub-signin button[type=submit]").click(); await p.locator(".hub-session-row").first().waitFor({ state: "attached" });
      await p.goto(`${origin}/ui/hub?room=${room}`); await p.locator("#msgIn").waitFor();
      await p.fill("#msgIn", QUESTION); await p.locator("#sendBtn").click();   // a phone sends with the button (Enter is a new line there)
      const t0 = Date.now();
      await p.waitForTimeout(400);
      row.steps.sending = { mark: await mark(), box: await p.inputValue("#msgIn"), drawn: (await p.getByText(QUESTION).count()) > 0 };
      await shot(p, `${tag}-sending`);
      release();
      const messageId = await (async () => { for (let n = 0; n < 100; n++) { const m = rig.db.prepare("SELECT id FROM hub_messages WHERE room_id=?").get(room) as { id: string } | undefined; if (m) return m.id; await p.waitForTimeout(50); } throw Error("no stored message"); })();
      await p.waitForTimeout(500);
      row.steps.queued = { mark: await mark() };
      const digest = createHash("sha256").update(QUESTION).digest("hex");
      await rig.http.receive(rig.frame("receipt", { messageId, contentDigest: digest, stage: "delivered", sequence: 1, at: Date.now() }, link) as never, link);
      await p.waitForTimeout(800);
      row.steps.delivered = { mark: await mark() };
      await shot(p, `${tag}-delivered`);
      await rig.http.receive(rig.frame("authorize.request", { messageId, operationId: randomUUID(), exposureRevision: 1, phase: "begin" }, link) as never, link);
      await rig.http.receive(rig.frame("agent.state", { exposureId, state: "working" }, link) as never, link);
      await p.waitForTimeout(1200);
      // The composer's distance from the window's edges (the leader's ~7 px phone gutter): base and branch alike.
      row.gutter = await p.evaluate(() => { const vw = innerWidth, box = (sel: string) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { left: Math.round(r.left), right: Math.round(vw - r.right) } : null; };
        return { dock: box(".hub-dock"), composer: box(".composer"), input: box("#msgIn") }; });
      row.steps.working = { mark: await mark(), workBar: await p.getByText(c.lang === "en" ? "Notes is working on it" : "Notes 正在處理").count() > 0, ms: Date.now() - t0 };
      await shot(p, `${tag}-working`);
      if (!baseline) {
        check(row.steps.sending.drawn && row.steps.sending.mark === "tick-queued" && row.steps.sending.box === "", `${tag}: sending ${JSON.stringify(row.steps.sending)}`);
        check(row.steps.queued.mark === "tick-queued", `${tag}: queued ${row.steps.queued.mark}`);
        check(row.steps.delivered.mark === "tick-processing", `${tag}: delivered ${row.steps.delivered.mark}`);
        check(row.steps.working.mark === "tick-delivered" && row.steps.working.workBar, `${tag}: working ${JSON.stringify(row.steps.working)}`);
      }
      row.ok = true;
    } finally { await ctx.close(); }
  }
  if (!baseline) check(receipt.pageErrors.length === 0 && receipt.foreign.length === 0, "page errors or foreign requests");
} finally {
  writeFileSync(join(out, baseline ? "checks-baseline.json" : "checks.json"), JSON.stringify(receipt, null, 2));
  await browser.close(); server.close(); await rig.close();
}
console.log(JSON.stringify(receipt.cases.map((x: any) => [x.tag, x.steps]), null, 0));
