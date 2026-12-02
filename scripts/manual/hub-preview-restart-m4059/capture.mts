/**
 * M-4059 real-app captures: Preview on an agent's HTML attachment in a Hub 1:1 chat, in a tab opened before the Hub restarted.
 * The real Hub listener (tests/helpers/hub-s3b-rig.ts) serves the workspace shell and its modules over HTTPS on loopback. The
 * Hub's own preview listener (src/hub/preview.ts createHubPreviewHandler) serves /frame on the next port. Every /hub/v1/*
 * call is answered by the rooms fixture (tests/support/hub-rooms-fixture.ts). Its 1:1 chat with an agent ends with that
 * agent's answer carrying a ~128 KB .html file, as in the report. No fleet, CLI or account.
 *
 * A Hub restart, as the listeners see it: a running Hub makes a new preview boot id each time it starts. The shell and
 * /frame both name the id of the generation now running. The rig switches both, after the page has loaded and before
 * Preview is pressed. The tab keeps the id it loaded with.
 *   restart: the shell and /frame both name the new id → the bug's report (before); the page runs (after).
 *   foreign: /frame answers with an id the shell does not name (something else on the port) → refused, nothing sent, the
 *            Hub's own words (after).
 * "before" serves BASE_REF's /assets/preview.js and /ui/js/hub-preview.js (route.fulfill; nothing on disk changes);
 * "after" is this checkout. This browser has allowed previews for this Hub and read the banner.
 * Writes PNGs and receipt.json (sourceHead, baseRef, dirty, every check, every PNG's sha256) to OUT.
 *   PW_DIR=<playwright-core root> OUT=<dir> [BASE_REF=origin/release/2.3.5-alpha] npx tsx scripts/manual/hub-preview-restart-m4059/capture.mts
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:https";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { s3bRig } from "../../../tests/helpers/hub-s3b-rig.js";
import { createHubRoomsFixture } from "../../../tests/support/hub-rooms-fixture.js";
import { provisionHubIdentity } from "../../../src/hub/tls.js";
import { createHubPreviewHandler } from "../../../src/hub/preview.js";

const out = resolve(process.env.OUT ?? ".artifacts/hub-preview-restart-m4059"), base = process.env.BASE_REF ?? "origin/release/2.3.5-alpha";
mkdirSync(out, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-c", "gc.auto=0", ...a], { encoding: "utf8", maxBuffer: 16 << 20 });
const OLD: Record<string, string> = { "/assets/preview.js": git("show", `${base}:src/ui/shared/preview.js`), "/ui/js/hub-preview.js": git("show", `${base}:src/ui/hub-preview.js`) };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const receipt: any = { sourceHead: git("rev-parse", "HEAD").trim(), baseRef: git("rev-parse", base).trim(), dirty: git("status", "--porcelain", "--", "src").trim().split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };

// The report's page was about 128 KB: the same size here, its bulk a made-up table.
const rows = Array.from({ length: 1400 }, (_v, i) => `<tr><td>Item ${i + 1}</td><td>${(i * 37) % 1000}</td><td>${(i * 53) % 100}%</td></tr>`).join("\n");
const PAGE = `<!doctype html><meta charset="utf-8"><title>Q3 report</title>
<style>body{font:15px system-ui,sans-serif;margin:0;padding:20px;background:#f6f8fb;color:#172033}h1{margin:0 0 4px;font-size:20px}p{margin:0 0 14px;color:#4a5568}
.bars{display:flex;gap:12px;align-items:flex-end;height:150px;padding:12px;background:#fff;border-radius:12px;box-shadow:0 1px 3px #0002}
.bar{flex:1;background:#3b82f6;border-radius:6px 6px 0 0;color:#fff;font-size:12px;text-align:center;padding-top:4px}.a{height:55%}.b{height:72%}.c{height:90%}
table{margin-top:16px;border-collapse:collapse;font-size:12px}td{padding:2px 8px;border-bottom:1px solid #d6dbe4}
@media (prefers-color-scheme:dark){body{background:#1b1f27;color:#e6e9ef}p{color:#a9b1c1}.bars{background:#262c37;box-shadow:none}td{border-color:#394150}}</style>
<h1>Q3 report / 第三季報告</h1><p>Sales by month (made-up numbers). 每月銷售（虛構數字）。</p>
<div class="bars"><div class="bar a">Jul</div><div class="bar b">Aug</div><div class="bar c">Sep</div></div>
<table>${rows}</table>`;
const NAMES: Record<string, Record<string, string>> = {
  en: { "王經理": "Sam Sample", "陳主任": "Alex Sample", "吳小安": "Casey Sample", "林小華": "Jordan Sample", "周小明": "Riley Sample" },
  "zh-TW": { "王經理": "範例主管", "陳主任": "範例同事", "吳小安": "範例組員", "林小華": "範例夥伴", "周小明": "範例訪客" },
};
const sampleNames = (text: string, lang: string) => Object.entries(NAMES[lang]!).reduce((t, [from, to]) => t.split(from).join(to), text);
const ROOM = "room-helper", FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1", FILE_URL = `/hub/v1/rooms/${ROOM}/files/${FILE_ID}`;

const port = 49800 + Math.floor(Math.random() * 90), origin = `https://127.0.0.1:${port}`, previewOrigin = `https://127.0.0.1:${port + 1}`;
const settings = { host: "127.0.0.1", port: port + 1, origin: previewOrigin };
const newBoot = () => randomBytes(16).toString("hex");
// What the running Hub generation names (the shell's data-preview-boot) and what its /frame answers with.
let shellBoot = newBoot(), frameBoot = shellBoot;
const view = Object.freeze({ dashboardOrigin: origin, previewOrigin, get bootId() { return shellBoot; } });
const rig = await s3bRig({ webOrigin: origin, preview: view as never });
const keys = mkdtempSync(join(out, ".keys-"));
await provisionHubIdentity({ home: keys, memberOrigin: origin });
const tls = { key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) };
const web = createServer(tls, (req, res) => { if (!rig.http.handle(req, res)) { res.writeHead(404); res.end(); } });
const frames = new Map<string, ReturnType<typeof createHubPreviewHandler>>();
const preview = createServer(tls, (req, res) => {
  let h = frames.get(frameBoot);
  if (!h) { h = createHubPreviewHandler(settings, origin, frameBoot, () => true); frames.set(frameBoot, h); }
  h(req, res);
});
await new Promise<void>((yes) => web.listen(port, "127.0.0.1", yes));
await new Promise<void>((yes) => preview.listen(port + 1, "127.0.0.1", yes));

const pw = createRequire(resolve(process.env.PW_DIR!, "package.json"))("playwright-core");
const browser = await pw.chromium.launch({ args: ["--no-sandbox", "--no-proxy-server"] });
try {
  for (const [device, lang, theme] of [["desk", "en", "light"], ["desk", "zh-TW", "dark"], ["phone", "en", "light"], ["phone", "zh-TW", "dark"]] as const) {
    for (const [when, kind] of [["before", "restart"], ["after", "restart"], ["after", "foreign"]] as const) {
      const tag = `${device}-${lang}-${theme}-${when}-${kind}`, errors: string[] = [], shellReads: string[] = [];
      shellBoot = newBoot(); frameBoot = shellBoot;   // the Hub generation the tab loads under
      const loaded = shellBoot;
      const fx = createHubRoomsFixture(), room = fx.rooms.find((x: any) => x.id === ROOM) as any;
      const agent = room.members.find((m: any) => m.kind === "agent");
      room.messages.push({ id: "msg-9001", roomId: room.id, at: (room.messages.at(-1)?.at ?? Date.now()) + 60_000, author: { kind: "agent", id: agent.id, name: agent.name, owner: agent.owner },
        text: lang === "en" ? "Here is the Q3 report as a page." : "第三季報告做成網頁了。", mentions: [], stage: "answered",
        files: [{ id: FILE_ID, name: "q3-report.html", size: Buffer.byteLength(PAGE), mime: "text/html", url: FILE_URL }] });
      const context = await browser.newContext({ viewport: device === "phone" ? { width: 390, height: 844 } : { width: 1366, height: 860 }, locale: lang === "en" ? "en-US" : "zh-TW", colorScheme: theme,
        ignoreHTTPSErrors: true, hasTouch: device === "phone", isMobile: device === "phone", reducedMotion: "reduce" });
      await context.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
      await context.addInitScript(({ lang, theme }) => {
        if (window !== window.top) return;
        localStorage.setItem("agend_lang", lang); localStorage.setItem("agend_theme", theme); localStorage.setItem("agend_tour_done", "1"); localStorage.setItem("agend_firstrun_dismissed", "1");
        localStorage.setItem("agend_html_preview", "on"); sessionStorage.setItem("agend_html_preview_banner_ack", "1");
      }, { lang, theme });
      await context.route("**/hub/v1/**", async (q: any) => {
        const req = q.request(), u = new URL(req.url()), path = u.pathname + u.search;
        if (u.pathname.endsWith("/events")) return q.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "retry: 600000\n\n" });
        if (u.pathname === FILE_URL) return q.fulfill({ status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="q3-report.html"' }, body: PAGE });
        const raw = req.postData(), answer = fx.handle({ method: req.method(), path, headers: req.headers(), body: raw ? JSON.parse(raw) : undefined });
        return q.fulfill({ status: answer?.status ?? 200, contentType: "application/json", body: sampleNames(JSON.stringify(answer?.body ?? {}), lang) });
      });
      if (when === "before") await context.route(/\/(assets\/preview|ui\/js\/hub-preview)\.js$/, (route: any) => {
        const path = new URL(route.request().url()).pathname;
        return OLD[path] ? route.fulfill({ contentType: "text/javascript", body: OLD[path] }) : route.continue();
      });
      const p = await context.newPage(); p.on("pageerror", (e: Error) => errors.push(e.message));
      p.on("request", (q: any) => { const u = new URL(q.url()); if (u.origin === origin && u.pathname === "/ui/hub") shellReads.push(q.resourceType()); });
      const shot = async (name: string) => { const path = `m4059-${tag}-${name}.png`; await p.waitForTimeout(300); await p.screenshot({ path: join(out, path) }); receipt.pictures.push({ path, sha256: sha(readFileSync(join(out, path))) }); };
      await p.goto(`${origin}/ui/hub?room=${ROOM}`);
      const card = p.locator(".msg .html-card").first();
      await card.waitFor({ timeout: 15000 }).catch(async (e: Error) => { await p.screenshot({ path: join(out, `debug-${tag}.png`) }); console.log(errors); throw e; });
      const pageBoot = await p.evaluate(() => document.body.dataset.previewBoot);
      check(`${tag}: the tab loaded under the Hub generation then running`, pageBoot === loaded, { pageBoot, loaded });
      await card.scrollIntoViewIfNeeded(); await shot("1-card");
      // The Hub restarts (or something else takes the port) while the tab stays open.
      if (kind === "restart") { shellBoot = newBoot(); frameBoot = shellBoot; } else { frameBoot = newBoot(); }
      await card.locator(".pv-run").click();
      const inline = card.locator("iframe");
      const note = card.locator(".pv-note");
      const settled = async () => {
        for (let i = 0; i < 60; i++) {
          const ran = await inline.count() ? await (async () => { const child = await (await inline.elementHandle())?.contentFrame(); return child ? /Q3 report/.test(await child.locator("h1").innerText().catch(() => "")) : false; })() : false;
          if (ran) return { ran, note: "" };
          const said = (await note.allTextContents().catch(() => [])).join(" ");
          if (/unavailable|無法預覽/.test(said)) return { ran, note: said };
          await p.waitForTimeout(250);
        }
        return { ran: false, note: (await note.allTextContents().catch(() => [])).join(" ") };
      };
      const result = await settled();
      if (when === "before") {
        check(`${tag}: the bug — the stale tab refuses the Hub's own listener`, !result.ran && /something else answered|回應的不是這個 Fleet/.test(result.note), result);
      } else if (kind === "restart") {
        check(`${tag}: the page runs from the Hub's preview listener (sandbox allow-scripts)`, result.ran && (await inline.getAttribute("sandbox")) === "allow-scripts" && (await inline.getAttribute("src")) === `${previewOrigin}/frame`, result);
        check(`${tag}: the page asked the Hub's shell again, once`, shellReads.filter((t) => t === "fetch").length === 1, shellReads);
        // The page is tall (~128 KB): show the card from its top, the page's heading and chart under it.
        if (result.ran) await card.evaluate((el: Element) => el.scrollIntoView({ block: "start" }));
      } else {
        check(`${tag}: something else on the port is refused, in the Hub's words`, !result.ran && (await inline.count()) === 0
          && (lang === "en" ? /something other than this Hub answered on its preview port\. Reload the page/ : /回應的不是這個 Hub。請重新整理頁面再試/).test(result.note), result);
      }
      await shot("2-preview");
      check(`${tag}: no page errors`, errors.length === 0, errors);
      await context.close();
    }
  }
} finally {
  await browser.close();
  writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt, null, 2));
  web.close(); preview.close(); rmSync(keys, { recursive: true, force: true });
}
const failed = receipt.checks.filter((c: any) => !c.ok);
console.log(`${receipt.checks.length - failed.length}/${receipt.checks.length} checks passed`);
process.exit(failed.length ? 1 : 0);
