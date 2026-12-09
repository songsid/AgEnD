/**
 * M-4257 (#4971) real-app captures: a room member's uploaded .html file in a Hub group room.
 * As M-3591's capture (scripts/manual/hub-room-preview-m3591): the real Hub listener (tests/helpers/hub-s3b-rig.ts) serves the
 * shell and its modules over HTTPS on loopback; the Hub's own preview listener (src/hub/preview.ts) serves /frame on the next
 * port; every /hub/v1/* call is answered by the rooms fixture (tests/support/hub-rooms-fixture.ts). The weekly room ends with a
 * member's post (not an agent's) carrying probe.html: a page that tries to read the Hub page, its cookie and storage, and to
 * fetch from the Hub and the internet, and shows what each attempt got. A Hub cookie is set for the Hub origin.
 * "before" serves BASE_REF's hub-room-thread.js (route.fulfill; nothing on disk changes); "after" is this checkout.
 * Writes PNGs and receipt.json (sourceHead, baseRef, every check, every PNG's sha256) to OUT.
 *   PW_DIR=<playwright-core root> OUT=<dir> [BASE_REF=origin/release/2.3.5-alpha] npx tsx scripts/manual/hub-room-member-html-m4257/capture.mts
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
import { createHubPreviewHandler, hubPreviewView } from "../../../src/hub/preview.js";

const out = resolve(process.env.OUT ?? ".artifacts/hub-room-member-html-m4257"), base = process.env.BASE_REF ?? "origin/release/2.3.5-alpha";
mkdirSync(out, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-c", "gc.auto=0", ...a], { encoding: "utf8", maxBuffer: 16 << 20 });
const OLD: Record<string, string> = Object.fromEntries(["hub-room-thread.js"].map((f) => [f, git("show", `${base}:src/ui/${f}`)]));
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const receipt: any = { sourceHead: git("rev-parse", "HEAD").trim(), baseRef: git("rev-parse", base).trim(), dirty: git("status", "--porcelain", "--", "src").trim().split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };

// The member's page: each attempt's result in its own list (what an untrusted page could try).
const PAGE = `<!doctype html><meta charset="utf-8"><title>Probe</title>
<style>body{font:15px system-ui,sans-serif;margin:0;padding:20px;background:#f6f8fb;color:#172033}h1{margin:0 0 8px;font-size:20px}li{margin:4px 0}
b{color:#b42318}b.ok{color:#067647}@media (prefers-color-scheme:dark){body{background:#1b1f27;color:#e6e9ef}b{color:#f97066}b.ok{color:#47cd89}}</style>
<h1>Member upload: probe / 成員上傳：測試頁</h1><ul id="r"></ul>
<script>
var hub = %HUB%;
function say(what, blocked, detail){var li=document.createElement("li");li.innerHTML=what+": <b class='"+(blocked?"ok":"")+"'>"+(blocked?"blocked":"REACHED")+"</b> "+(detail||"");document.getElementById("r").appendChild(li);}
try{say("Hub page (parent DOM)", !parent.document.title)}catch(e){say("Hub page (parent DOM)", true)}
try{say("Hub cookie", !document.cookie, document.cookie?"("+document.cookie+")":"")}catch(e){say("Hub cookie", true)}
try{localStorage.getItem("agend_lang");say("Hub storage", false)}catch(e){say("Hub storage", true)}
var n=0;function net(label,url){fetch(url).then(function(){say(label,false)},function(){say(label,true)}).finally(function(){if(++n===3)document.title="done"})}
net("Hub request (session)", hub+"/hub/v1/session");net("Hub file", hub+"%FILE%");net("Internet", "https://example.com/");
</script>`;
const NAMES: Record<string, Record<string, string>> = {
  en: { "王經理": "Sam Sample", "陳主任": "Alex Sample", "吳小安": "Casey Sample", "林小華": "Jordan Sample", "周小明": "Riley Sample" },
  "zh-TW": { "王經理": "範例主管", "陳主任": "範例同事", "吳小安": "範例組員", "林小華": "範例夥伴", "周小明": "範例訪客" },
};
const sampleNames = (text: string, lang: string) => Object.entries(NAMES[lang]!).reduce((t, [from, to]) => t.split(from).join(to), text);
const FILE_ID = "aaaaaaaa-0000-4000-8000-0000000000f1", FILE_URL = `/hub/v1/rooms/room-weekly/files/${FILE_ID}`;

const port = 49800 + Math.floor(Math.random() * 90), origin = `https://127.0.0.1:${port}`, previewOrigin = `https://127.0.0.1:${port + 1}`;
const settings = { host: "127.0.0.1", port: port + 1, origin: previewOrigin }, bootId = randomBytes(16).toString("hex");
const page = PAGE.replace("%HUB%", JSON.stringify(origin)).replace("%FILE%", FILE_URL);
const rig = await s3bRig({ webOrigin: origin, preview: hubPreviewView(origin, settings, bootId) });
const keys = mkdtempSync(join(out, ".keys-"));
await provisionHubIdentity({ home: keys, memberOrigin: origin });
const tls = { key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) };
const web = createServer(tls, (req, res) => { if (!rig.http.handle(req, res)) { res.writeHead(404); res.end(); } });
const frame = createHubPreviewHandler(settings, origin, bootId, () => true);
const preview = createServer(tls, (req, res) => frame(req, res));
await new Promise<void>((yes) => web.listen(port, "127.0.0.1", yes));
await new Promise<void>((yes) => preview.listen(port + 1, "127.0.0.1", yes));

const pw = createRequire(resolve(process.env.PW_DIR!, "package.json"))("playwright-core");
const browser = await pw.chromium.launch({ args: ["--no-sandbox", "--no-proxy-server"] });
try {
  for (const [device, lang, theme] of [["desk", "en", "light"], ["desk", "zh-TW", "dark"], ["phone", "en", "light"], ["phone", "zh-TW", "dark"]] as const) {
    for (const when of ["before", "after"] as const) {
      const tag = `${device}-${lang}-${theme}-${when}`, errors: string[] = [];
      const fx = createHubRoomsFixture(), room = fx.rooms.find((x: any) => x.id === "room-weekly") as any;
      const member = room.members.find((m: any) => m.id === "person-chen");
      room.messages.push({ id: "msg-9001", roomId: room.id, at: room.messages.at(-1).at + 60_000, author: { kind: "person", id: member.id, name: member.name },
        text: lang === "en" ? "Here is the page I made." : "這是我做的頁面。", mentions: [],
        files: [{ id: FILE_ID, name: "probe.html", size: Buffer.byteLength(page), mime: "text/html", url: FILE_URL }] });
      const context = await browser.newContext({ viewport: device === "phone" ? { width: 390, height: 844 } : { width: 1366, height: 860 }, locale: lang === "en" ? "en-US" : "zh-TW", colorScheme: theme,
        ignoreHTTPSErrors: true, hasTouch: device === "phone", isMobile: device === "phone", reducedMotion: "reduce" });
      await context.addCookies([{ name: "hub_session", value: "sample-session-cookie", url: origin, httpOnly: false, secure: true, sameSite: "Lax" }]);
      await context.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
      await context.addInitScript(({ lang, theme }) => {
        if (window !== window.top) return;
        localStorage.setItem("agend_lang", lang); localStorage.setItem("agend_theme", theme); localStorage.setItem("agend_tour_done", "1"); localStorage.setItem("agend_firstrun_dismissed", "1");
        localStorage.setItem("agend_html_preview", "on"); sessionStorage.setItem("agend_html_preview_banner_ack", "1");
      }, { lang, theme });
      const fileReads: string[] = [], outside: string[] = [];
      await context.route("https://example.com/**", (q: any) => { outside.push(q.request().url()); return q.fulfill({ status: 200, body: "ok" }); });
      await context.route("**/hub/v1/**", async (q: any) => {
        const req = q.request(), u = new URL(req.url()), path = u.pathname + u.search;
        if (u.pathname.endsWith("/events")) return q.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "retry: 600000\n\n" });
        if (u.pathname === FILE_URL) { fileReads.push(req.frame() === req.frame().page().mainFrame() ? "page" : "frame");
          return q.fulfill({ status: 200, headers: { "content-type": "application/octet-stream", "content-disposition": 'attachment; filename="probe.html"' }, body: page }); }
        const raw = req.postData(), answer = fx.handle({ method: req.method(), path, headers: req.headers(), body: raw ? JSON.parse(raw) : undefined });
        return q.fulfill({ status: answer?.status ?? 200, contentType: "application/json", body: sampleNames(JSON.stringify(answer?.body ?? {}), lang) });
      });
      if (when === "before") await context.route("**/ui/js/*.js", (route: any) => {
        const name = new URL(route.request().url()).pathname.split("/").pop()!;
        return OLD[name] ? route.fulfill({ contentType: "text/javascript", body: OLD[name] }) : route.continue();
      });
      const p = await context.newPage(); p.on("pageerror", (e: Error) => errors.push(e.message));
      const shot = async (name: string) => { const path = `m4257-${tag}-${name}.png`; await p.waitForTimeout(300); await p.screenshot({ path: join(out, path) }); receipt.pictures.push({ path, sha256: sha(readFileSync(join(out, path))) }); };
      await p.goto(`${origin}/ui/hub?room=room-weekly`);
      const post = p.locator(".hub-room-page .msg", { hasText: lang === "en" ? "Here is the page I made." : "這是我做的頁面。" }).last();
      await post.waitFor({ timeout: 15000 }).catch(async (e: Error) => { await p.screenshot({ path: join(out, `debug-${tag}.png`) }); console.log(errors); throw e; });
      await post.scrollIntoViewIfNeeded(); await p.waitForTimeout(300);
      await shot("1-post");
      const cards = await post.locator(".html-card").count();
      check(`${tag}: the member's file link is there`, (await post.locator(`a[href="${FILE_URL}"]`).count()) > 0);
      if (when === "before") check(`${tag}: no preview card for the member's file (the bug)`, cards === 0, cards);
      else {
        check(`${tag}: the member's file gets the preview card`, cards === 1, cards);
        check(`${tag}: nothing was read to show the card`, fileReads.length === 0, fileReads);
        await post.locator(".html-card .pv-run").click();
        const inline = post.locator(".html-card iframe").first();
        await inline.waitFor({ timeout: 15000 });
        const child = await (await inline.elementHandle()).contentFrame();
        await child.waitForFunction(() => document.title === "done", undefined, { timeout: 15000 }).catch(() => {});
        const results = await child.locator("#r li").allInnerTexts().catch(() => [] as string[]);
        check(`${tag}: it runs in the sandboxed frame at the Hub's preview address`, (await inline.getAttribute("sandbox")) === "allow-scripts" && (await inline.getAttribute("src")) === `${previewOrigin}/frame`,
          { sandbox: await inline.getAttribute("sandbox"), src: await inline.getAttribute("src") });
        check(`${tag}: every attempt (Hub page, cookie, storage, Hub request, Hub file, internet) was blocked`, results.length === 6 && results.every((r: string) => /blocked/.test(r)), results);
        check(`${tag}: the file was read once, by the page (on the click), never by the frame; nothing reached the internet`, fileReads.join() === "page" && outside.length === 0, { fileReads, outside });
        receipt.probe = { ...(receipt.probe || {}), [tag]: results };
        await inline.scrollIntoViewIfNeeded(); await shot("2-running");
        await post.locator(".html-card .pv-open").click();
        await p.locator(".hub-room-page > .pv-panel").waitFor({ timeout: 15000 });
        await p.locator(".hub-room-page > .pv-panel iframe").first().waitFor({ timeout: 15000 }).catch(() => {});
        check(`${tag}: Open in panel opens the room's side panel`, await p.locator(".hub-room-page > .pv-panel").isVisible());
        await p.waitForTimeout(800);
        await shot("3-panel");
      }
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
