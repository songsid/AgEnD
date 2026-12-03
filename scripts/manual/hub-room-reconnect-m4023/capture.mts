/**
 * M-4023 real-app captures: an open Hub room whose stream drops while a message is sent.
 * The real Hub listener (tests/helpers/hub-s3b-rig.ts) serves the workspace shell over HTTPS on loopback; every /hub/v1/*
 * call is answered by the rooms fixture (tests/support/hub-rooms-fixture.ts) — no fleet, CLI or account.
 *
 * The room's stream is played as a phone loses it: the first connection ends at once (EventSource reconnects by itself).
 * Before the reconnect is answered, B is posted and its event is lost (nothing replays it), then C is posted; the
 * reconnect carries only C. "before" serves BASE_REF's hub-client.js and hub-room-thread.js (route.fulfill; nothing on disk
 * changes): the thread ends A…, C with B missing. "after" is this checkout: B is read when the stream opens again.
 * Writes PNGs and receipt.json (sourceHead, baseRef, every check, every PNG's sha256) to OUT.
 *   PW_DIR=<playwright-core root> OUT=<dir> [BASE_REF=origin/release/2.3.5-alpha] npx tsx scripts/manual/hub-room-reconnect-m4023/capture.mts
 */
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:https";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { s3bRig } from "../../../tests/helpers/hub-s3b-rig.js";
import { createHubRoomsFixture } from "../../../tests/support/hub-rooms-fixture.js";
import { provisionHubIdentity } from "../../../src/hub/tls.js";

const out = resolve(process.env.OUT ?? ".artifacts/hub-room-reconnect-m4023"), base = process.env.BASE_REF ?? "origin/release/2.3.5-alpha";
mkdirSync(out, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-c", "gc.auto=0", ...a], { encoding: "utf8", maxBuffer: 16 << 20 });
const OLD: Record<string, string> = { "hub-client.js": git("show", `${base}:src/ui/hub-client.js`), "hub-room-thread.js": git("show", `${base}:src/ui/hub-room-thread.js`) };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const receipt: any = { sourceHead: git("rev-parse", "HEAD").trim(), baseRef: git("rev-parse", base).trim(), dirty: git("status", "--porcelain", "--", "src").trim().split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };

// Obviously made-up names and texts.
const NAMES: Record<string, Record<string, string>> = {
  en: { "王經理": "Sam Sample", "陳主任": "Alex Sample", "吳小安": "Casey Sample", "林小華": "Jordan Sample", "周小明": "Riley Sample" },
  "zh-TW": { "王經理": "範例主管", "陳主任": "範例同事", "吳小安": "範例組員", "林小華": "範例夥伴", "周小明": "範例訪客" },
};
const sampleNames = (text: string, lang: string) => Object.entries(NAMES[lang]!).reduce((t, [from, to]) => t.split(from).join(to), text);
const TEXT: Record<string, { a: string; b: string; c: string }> = {
  en: { a: "A: sample message before the phone went away", b: "B: sample message sent while the stream was away", c: "C: sample message after it came back" },
  "zh-TW": { a: "A：手機離開前的範例訊息", b: "B：串流中斷時送出的範例訊息", c: "C：恢復連線後的範例訊息" },
};

const port = 49700 + Math.floor(Math.random() * 90), origin = `https://127.0.0.1:${port}`;
const rig = await s3bRig({ webOrigin: origin });
const keys = mkdtempSync(join(out, ".keys-"));
await provisionHubIdentity({ home: keys, memberOrigin: origin });
const tls = { key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) };
const web = createServer(tls, (req, res) => { if (!rig.http.handle(req, res)) { res.writeHead(404); res.end(); } });
await new Promise<void>((yes) => web.listen(port, "127.0.0.1", yes));

const pw = createRequire(resolve(process.env.PW_DIR!, "package.json"))("playwright-core");
const browser = await pw.chromium.launch({ args: ["--no-sandbox", "--no-proxy-server"] });
const ROOM = "room-rd";
try {
  for (const [device, lang, theme] of [["desk", "en", "light"], ["phone", "zh-TW", "dark"]] as const) {
    for (const when of ["before", "after"] as const) {
      const tag = `${device}-${lang}-${theme}-${when}`, errors: string[] = [];
      const fx = createHubRoomsFixture();
      const post = (text: string, key: string) => fx.handle({ method: "POST", path: `/hub/v1/rooms/${ROOM}/messages`, headers: { "x-agend-hub-csrf": fx.csrf }, body: { text, idempotencyKey: key } });
      post(TEXT[lang]!.a, "sample-a");
      const context = await browser.newContext({ viewport: device === "phone" ? { width: 390, height: 844 } : { width: 1366, height: 860 }, locale: lang === "en" ? "en-US" : "zh-TW", colorScheme: theme,
        ignoreHTTPSErrors: true, hasTouch: device === "phone", isMobile: device === "phone", reducedMotion: "reduce" });
      await context.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
      await context.addInitScript(({ lang, theme }) => {
        localStorage.setItem("agend_lang", lang); localStorage.setItem("agend_theme", theme); localStorage.setItem("agend_tour_done", "1"); localStorage.setItem("agend_firstrun_dismissed", "1");
      }, { lang, theme });
      // The stream, as a phone loses it. The fixture's own Playwright route collects what the fixture emits and answers a
      // stream request with it; its handler is borrowed for the stream. Connection 1 ends at once (retry 1.5 s). Before
      // connection 2 is answered, B is posted and what it emitted is drained unanswered (lost: nothing replays it), then C
      // is posted; connection 2 carries only C and then holds (a long retry).
      let fixtureStream: ((q: any) => Promise<unknown>) | null = null;
      await fx.route({ route: async (_glob: string, handler: (q: any) => Promise<unknown>) => { fixtureStream = handler; } });
      const named = (q: any) => ({ request: () => q.request(), fallback: () => q.fallback(),
        fulfill: (o: any) => q.fulfill({ ...o, ...(typeof o.body === "string" ? { body: sampleNames(o.body, lang) } : {}) }) });
      const drain = (q: any) => fixtureStream!({ request: () => q.request(), fallback: async () => {}, fulfill: async () => {} });
      let connections = 0;
      await context.route("**/hub/v1/**", async (q: any) => {
        const req = q.request(), u = new URL(req.url()), path = u.pathname + u.search;
        if (u.pathname === "/hub/v1/rooms/events") {
          connections++;
          if (connections === 1) { await drain(q); return q.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "retry: 1500\n\n" }); }
          if (connections === 2) {
            post(TEXT[lang]!.b, "sample-b");
            await drain(q);                                           // B's event never reaches this phone
            post(TEXT[lang]!.c, "sample-c");
          }
          return fixtureStream!(named(q));
        }
        const raw = req.postData(), answer = fx.handle({ method: req.method(), path, headers: req.headers(), body: raw ? JSON.parse(raw) : undefined });
        return q.fulfill({ status: answer?.status ?? 200, contentType: "application/json", body: sampleNames(JSON.stringify(answer?.body ?? {}), lang) });
      });
      if (when === "before") for (const name of Object.keys(OLD))
        await context.route(`**/ui/js/${name}*`, (route: any) => route.fulfill({ contentType: "text/javascript; charset=utf-8", body: OLD[name] }));
      const p = await context.newPage(); p.on("pageerror", (e: Error) => errors.push(e.message));
      const shot = async (name: string) => { const path = `m4023-${tag}-${name}.png`; await p.screenshot({ path: join(out, path) }); receipt.pictures.push({ path, sha256: sha(readFileSync(join(out, path))) }); };
      await p.goto(`${origin}/ui/hub?room=${ROOM}`);
      await p.locator(".hub-chat-main .msg").first().waitFor({ timeout: 15000 });
      const texts = () => p.evaluate(() => [...document.querySelectorAll(".hub-chat-main .msg")].map((m) => m.textContent || ""));
      const has = (all: string[], s: string) => all.filter((t) => t.includes(s)).length;
      await p.waitForFunction((c) => [...document.querySelectorAll(".hub-chat-main .msg")].some((m) => (m.textContent || "").includes(c)), TEXT[lang]!.c, { timeout: 15000 });
      await p.waitForTimeout(1200);
      const all = await texts();
      check(`${tag}: A and C shown once each`, has(all, TEXT[lang]!.a) === 1 && has(all, TEXT[lang]!.c) === 1, all.length);
      if (when === "before") check(`${tag}: B is missing (the bug)`, has(all, TEXT[lang]!.b) === 0, all.length);
      else {
        check(`${tag}: B is shown once`, has(all, TEXT[lang]!.b) === 1, all.length);
        const order = [TEXT[lang]!.a, TEXT[lang]!.b, TEXT[lang]!.c].map((s) => all.findIndex((t) => t.includes(s)));
        check(`${tag}: in the room's order A, B, C`, order[0]! < order[1]! && order[1]! < order[2]!, order);
      }
      check(`${tag}: the stream reconnected once`, connections === 2, connections);
      await p.locator(".hub-chat-main .msg").last().scrollIntoViewIfNeeded();
      await shot("thread");
      check(`${tag}: no page errors`, errors.length === 0, errors);
      await context.close();
    }
  }
} finally {
  await browser.close(); web.close(); await rig.close?.(); rmSync(keys, { recursive: true, force: true });
}
const failed = receipt.checks.filter((c: any) => !c.ok).length;
receipt.summary = `${receipt.checks.length - failed}/${receipt.checks.length}`;
writeFileSync(join(out, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
console.log(`checks ${receipt.summary}`);
process.exit(failed ? 1 : 0);
