/**
 * M-4027 / M-4037 real-app captures: Retry after a lost answer, and an IME composing over the @ menu.
 * The real Hub listener (tests/helpers/hub-s3b-rig.ts) serves the workspace shell over HTTPS on loopback; every /hub/v1/*
 * call is answered by the rooms fixture (tests/support/hub-rooms-fixture.ts) — no fleet, CLI or account.
 *
 * M-4027: the first POST of a message is stored by the Hub, but its answer never reaches the page (the request fails);
 * then 「Retry」. "before" (BASE_REF's composer): the room holds the message twice. "after": once.
 * M-4037: with the @ menu open, an IME composes: ArrowDown and a keyCode-229 Enter. "before": the menu moved and picked a
 * member; "after": the box still holds "@" with the menu open, and the first member still highlighted.
 * "before" serves BASE_REF's hub-room-composer.js and hub-room-thread.js (route.fulfill; nothing on disk changes).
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

const out = resolve(process.env.OUT ?? ".artifacts/hub-room-composer-m4027"), base = process.env.BASE_REF ?? "origin/release/2.3.5-alpha";
mkdirSync(out, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-c", "gc.auto=0", ...a], { encoding: "utf8", maxBuffer: 16 << 20 });
const OLD: Record<string, string> = { "hub-room-composer.js": git("show", `${base}:src/ui/hub-room-composer.js`), "hub-room-thread.js": git("show", `${base}:src/ui/hub-room-thread.js`) };
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const receipt: any = { sourceHead: git("rev-parse", "HEAD").trim(), baseRef: git("rev-parse", base).trim(), dirty: git("status", "--porcelain", "--", "src").trim().split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };

// Obviously made-up names and texts.
const NAMES: Record<string, Record<string, string>> = {
  en: { "王經理": "Sam Sample", "陳主任": "Alex Sample", "吳小安": "Casey Sample", "林小華": "Jordan Sample", "周小明": "Riley Sample" },
  "zh-TW": { "王經理": "範例主管", "陳主任": "範例同事", "吳小安": "範例組員", "林小華": "範例夥伴", "周小明": "範例訪客" },
};
const sampleNames = (text: string, lang: string) => Object.entries(NAMES[lang]!).reduce((t, [from, to]) => t.split(from).join(to), text);
const TEXT: Record<string, string> = { en: "Sample report is ready for review", "zh-TW": "範例報告已可審閱" };

const port = 49800 + Math.floor(Math.random() * 90), origin = `https://127.0.0.1:${port}`;
const rig = await s3bRig({ webOrigin: origin });
const keys = mkdtempSync(join(out, ".keys-"));
await provisionHubIdentity({ home: keys, memberOrigin: origin });
const tls = { key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) };
const web = createServer(tls, (req, res) => { if (!rig.http.handle(req, res)) { res.writeHead(404); res.end(); } });
await new Promise<void>((yes) => web.listen(port, "127.0.0.1", yes));

const pw = createRequire(resolve(process.env.PW_DIR!, "package.json"))("playwright-core");
const browser = await pw.chromium.launch({ args: ["--no-sandbox", "--no-proxy-server"] });
try {
  for (const [device, lang, theme] of [["desk", "en", "light"], ["phone", "zh-TW", "dark"]] as const) {
    for (const when of ["before", "after"] as const) {
      const tag = `${device}-${lang}-${theme}-${when}`, errors: string[] = [];
      const fx = createHubRoomsFixture();
      const context = await browser.newContext({ viewport: device === "phone" ? { width: 390, height: 844 } : { width: 1366, height: 860 }, locale: lang === "en" ? "en-US" : "zh-TW", colorScheme: theme,
        ignoreHTTPSErrors: true, hasTouch: device === "phone", isMobile: device === "phone", reducedMotion: "reduce" });
      await context.addInitScript({ content: "globalThis.__name = (fn) => fn;" });
      await context.addInitScript(({ lang, theme }) => {
        localStorage.setItem("agend_lang", lang); localStorage.setItem("agend_theme", theme); localStorage.setItem("agend_tour_done", "1"); localStorage.setItem("agend_firstrun_dismissed", "1");
      }, { lang, theme });
      let loseNext = true; const sentKeys: string[] = [];
      await context.route("**/hub/v1/**", async (q: any) => {
        const req = q.request(), u = new URL(req.url()), path = u.pathname + u.search;
        if (u.pathname.endsWith("/events")) return q.fulfill({ status: 200, headers: { "content-type": "text/event-stream" }, body: "retry: 600000\n\n" });
        const raw = req.postData(), body = raw ? JSON.parse(raw) : undefined;
        const answer = fx.handle({ method: req.method(), path, headers: req.headers(), body });
        if (req.method() === "POST" && /\/rooms\/room-rd\/messages$/.test(u.pathname)) {
          sentKeys.push(String(body?.idempotencyKey));
          if (loseNext) { loseNext = false; return q.abort("failed"); }   // stored above; the answer is lost
        }
        return q.fulfill({ status: answer?.status ?? 200, contentType: "application/json", body: sampleNames(JSON.stringify(answer?.body ?? {}), lang) });
      });
      if (when === "before") for (const name of Object.keys(OLD))
        await context.route(`**/ui/js/${name}*`, (route: any) => route.fulfill({ contentType: "text/javascript; charset=utf-8", body: OLD[name] }));
      const p = await context.newPage(); p.on("pageerror", (e: Error) => errors.push(e.message));
      const shot = async (name: string) => { const path = `m4027-${tag}-${name}.png`; await p.screenshot({ path: join(out, path) }); receipt.pictures.push({ path, sha256: sha(readFileSync(join(out, path))) }); };
      // M-4027: send, the answer is lost, Retry.
      await p.goto(`${origin}/ui/hub?room=room-rd`);
      const box = p.locator(".hub-room-page textarea").first();
      await box.waitFor({ timeout: 15000 });
      await box.fill(TEXT[lang]!);
      await p.locator(".hub-room-page #sendBtn").click();
      await p.locator(".hub-room-page p.err button").waitFor({ timeout: 15000 });
      await p.locator(".hub-room-page p.err button").click();
      await p.waitForFunction(() => !document.querySelector(".hub-room-page p.err"), undefined, { timeout: 15000 });
      await p.waitForTimeout(800);
      // Reopen the room: the thread then shows what the Hub stored (twice, before the fix).
      await p.reload();
      await p.locator(".hub-chat-main .msg").first().waitFor({ timeout: 15000 });
      await p.waitForTimeout(800);
      const stored = fx.rooms.find((r: any) => r.id === "room-rd")!.messages.filter((m: any) => m.text === TEXT[lang]).length;
      const shown = await p.evaluate((t) => [...document.querySelectorAll(".hub-chat-main .msg")].filter((m) => (m.textContent || "").includes(t)).length, TEXT[lang]!);
      if (when === "before") check(`${tag}: Retry stored the post again, and the reopened room shows it twice (the bug)`, stored === 2 && sentKeys[0] !== sentKeys[1] && shown === 2, { stored, sentKeys, shown });
      else {
        check(`${tag}: Retry reused the key; the Hub holds the post once`, stored === 1 && sentKeys.length === 2 && sentKeys[0] === sentKeys[1], { stored, sentKeys });
        check(`${tag}: …and the room shows it once`, shown === 1, shown);
      }
      await p.locator(".hub-chat-main .msg").last().scrollIntoViewIfNeeded();
      await shot("1-retry");
      // M-4037: the @ menu, then a real IME composition over it (Chromium's Input.imeSetComposition): the composing text
      // stays in the box underlined while the IME's candidates are up. The IME's ArrowDown goes through CDP during the
      // composition; the commit Enter some engines report as keyCode 229 with isComposing false is dispatched as such.
      // The composed text is a sample member's first letters (the fixture's names are sampled in these pictures).
      // A colleague's name: the menu narrows to them (and the agents they own); the intended member is the one it then
      // highlights.
      const COMPOSE: Record<string, { text: string }> = { en: { text: "Alex" }, "zh-TW": { text: "同事" } };
      const comp = COMPOSE[lang]!;
      await p.goto(`${origin}/ui/hub?room=room-weekly`);
      const box2 = p.locator(".hub-room-page textarea").first();
      await box2.waitFor({ timeout: 15000 });
      await box2.click(); await box2.fill("@");
      await p.locator(".hub-room-page .cmd-palette").waitFor({ timeout: 15000 });
      const chosen = () => p.evaluate(() => document.querySelector('.hub-room-page .cmd-palette li[aria-selected="true"] .cmd-name')?.textContent?.trim() ?? null);
      const first = await chosen();
      const cdp = await context.newCDPSession(p);
      await cdp.send("Input.imeSetComposition", { text: comp.text, selectionStart: comp.text.length, selectionEnd: comp.text.length });
      await p.waitForTimeout(200);
      await cdp.send("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40, nativeVirtualKeyCode: 40 });
      await p.waitForTimeout(250);
      const afterArrow = await chosen();
      await shot("2-ime-arrowdown");                               // the IME's ArrowDown: before, the menu's highlight moves
      await p.evaluate(() => {
        const el = document.querySelector(".hub-room-page textarea") as HTMLTextAreaElement;
        el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, isComposing: false, bubbles: true, cancelable: true }));
      });
      await p.waitForTimeout(300);
      const during = { value: await box2.inputValue(), now: await chosen() };
      if (when === "before") check(`${tag}: the IME's ArrowDown or 229 Enter moved the highlight or picked a member (the bug)`, afterArrow !== first || during.now !== first, { first, afterArrow, during });
      else check(`${tag}: composing "${comp.text}": the text stays and ${first} stays highlighted through the IME's keys`, afterArrow === first && during.now === first && during.value.includes(comp.text), { first, afterArrow, during });
      await shot("3-ime-229-enter");
      if (when === "after") {
        // The IME commits; the menu now narrows to the member, and a plain Enter picks the one intended.
        await cdp.send("Input.insertText", { text: comp.text });
        await p.waitForTimeout(300);
        const menu = await p.evaluate(() => ({ names: [...document.querySelectorAll(".hub-room-page .cmd-palette .cmd-name")].map((x) => x.textContent?.trim()),
          on: document.querySelector('.hub-room-page .cmd-palette li[aria-selected="true"] .cmd-name')?.textContent?.trim(), value: (document.querySelector(".hub-room-page textarea") as HTMLTextAreaElement).value,
          caret: (document.querySelector(".hub-room-page textarea") as HTMLTextAreaElement).selectionStart }));
        check(`${tag}: after the composition the menu narrows to "${comp.text}" (${menu.names.length} shown)`, menu.value === `@${comp.text}` && menu.names.length > 0 && menu.names.every((n) => !!n), menu);
        await p.keyboard.press("Enter");
        await p.waitForTimeout(300);
        const picked = await box2.inputValue();
        check(`${tag}: …and Enter picks the member it highlights (${menu.on})`, picked === `${menu.on} `, { picked, menu });
        await shot("4-picked");
      }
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
