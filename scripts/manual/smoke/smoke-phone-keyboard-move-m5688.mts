// M-5688 (the user, iPhone: the page moves after the keyboard, not with it): Settings → Look → Phone keyboard, a trial.
// A real browser on the shared fixture (in-process FleetManager, scratch home, loopback only, fake agents), a phone (390×844,
// touch). The keyboard is drawn by the test and only imitates iOS: it slides in at a text field's focus, and the visual viewport
// says so once it has come (350 ms), as recordings showed. Every frame is read: where each message is, the box, the keyboard.
//   1-choice  — the choice is made in Settings and kept after a reload.
//   2-box     — "Only the input box moves": no message moves on any frame, opening, typing a draft of three lines, adding a
//               file, closing; the box ends 8 px above the keyboard and stays there.
//   3-filter  — the sidebar's filter row the same: on the keyboard, no row of the list moves.
//   4-native  — "The phone moves the page": the app moves and resizes nothing.
//   5-push    — as ever, the control: there the messages do move, so the readings above can see it.
// PW_ENGINE=webkit runs it in WebKit (Safari's engine), as CI's keyboard-suite job does. A real iPhone is the last word.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [MATRIX=…] [PW_ENGINE=webkit] scripts/manual/smoke/run.sh smoke-phone-keyboard-move-m5688.mts
// ui-gate: {"name": "Phone keyboard: what moves (M-5688)", "hp": 19741}
import { bootFixture, caseName, freshPage, matrix, mounted, seedChat, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = process.env.SMOKE_NAME ?? "smoke-phone-keyboard-move-m5688", WEBKIT = process.env.PW_ENGINE === "webkit";
const KB = 364, TOP = 844 - KB;
const INIT = `(() => {
  const t = new EventTarget(); let shown = null;
  const vv = { get width() { return innerWidth; }, get height() { return shown ?? innerHeight; }, offsetTop: 0, offsetLeft: 0, pageTop: 0, scale: 1, addEventListener: t.addEventListener.bind(t), removeEventListener: t.removeEventListener.bind(t) };
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vv });
  let kb = null, timer = 0;
  const text = (el) => !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(checkbox|radio|file|button)$/.test(el.type)));
  const keyboard = (up) => {
    if (!kb) { kb = document.createElement("div"); kb.textContent = "imitated keyboard"; const s = kb.style;
      s.position = "fixed"; s.left = "0"; s.right = "0"; s.bottom = "0"; s.height = "${KB}px"; s.zIndex = "2147483000"; s.background = "#8a8f99"; s.color = "#fff"; s.font = "16px sans-serif"; s.textAlign = "center"; s.paddingTop = "150px"; s.boxSizing = "border-box"; s.pointerEvents = "none";
      s.transform = "translateY(100%)"; s.transition = "transform 250ms cubic-bezier(0.32, 0.72, 0, 1)"; document.body.appendChild(kb); kb.getBoundingClientRect(); }
    kb.style.transform = up ? "translateY(0)" : "translateY(100%)";
    clearTimeout(timer); timer = setTimeout(() => { shown = up ? ${TOP} : null; t.dispatchEvent(new Event("resize")); }, 350);
  };
  document.addEventListener("focusin", (e) => { if (text(e.target)) keyboard(true); }, true);
  document.addEventListener("focusout", (e) => { if (text(e.target) && !text(e.relatedTarget)) keyboard(false); }, true);
  let seen = [], on = false, from = 0;
  const px = (v) => Math.round(v * 2) / 2, box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [px(r.top), px(r.bottom)]; };
  const read = () => {
    const drawer = !!document.querySelector(".shell.sb-open"), rows = [...document.querySelectorAll(drawer ? "#instanceList [data-agent-row]" : ".thread .msg")].map(box);
    return { ms: Math.round(performance.now() - from), rows, shell: box(document.querySelector(".shell")), input: box(document.querySelector(drawer ? ".sidebar .v-filter" : ".composer-box")), kb: kb ? px(kb.getBoundingClientRect().top) : innerHeight, field: document.activeElement?.id || "" };
  };
  const look = () => { if (!on) return; seen.push(read()); requestAnimationFrame(look); };
  window.__read = read;
  window.__watch = () => { seen = []; on = true; from = performance.now(); requestAnimationFrame(look); };
  window.__seen = () => { on = false; return seen; };
})();`;
const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 49133), instances: 12 }), name = fx.instances[1]!.name;
await seedChat(fx, [name], 12);
const cases = matrix(process.env.MATRIX ?? "phone-light-en,phone-dark-zh-TW").filter((c) => c.device === "phone");
const results: Array<{ name: string; ok: boolean; failed: string[] }> = [], CHAT = `/ui/chat/${encodeURIComponent(name)}`;
try {
  for (const c of cases) {
    const failed: string[] = [], need = (ok: boolean, what: string) => { if (!ok) failed.push(what); };
    const p = await freshPage(fx, c, { account: "operator", path: "/ui/settings/look", beforeNavigate: async (ctx: any) => { await ctx.addInitScript({ content: "window.__name = (f) => f;" + INIT }); } }), page = p.page;
    const errs: string[] = []; page.on("pageerror", (e: any) => { const m = String(e); if (!(WEBKIT && /ResizeObserver loop completed/.test(m))) errs.push(m.slice(0, 200)); });
    const call = (fn: string) => page.evaluate((f: string) => (window as any)[f](), fn), shot = (n: string) => page.screenshot({ path: shotPath(SMOKE, caseName(c), n) });
    const open = async (path: string) => { await page.goto(fx.base + path); need(await mounted(page, 30000), `${path} mounted`); };
    /** What `act` does, frame by frame: how many frames had a row (a message, an agent) or the page itself elsewhere than before. */
    const during = async (act: () => Promise<unknown>, ms = 900) => {
      const before: any = await call("__read"); await call("__watch"); await act(); await page.waitForTimeout(ms);
      const seen: any[] = await call("__seen"), key = (r: any) => JSON.stringify([r.rows, r.shell]), off = seen.filter((r) => key(r) !== key(before));
      return { before, seen, off, last: seen.at(-1), say: `${off.length} of ${seen.length} frames, rows ${before.rows.length}, first ${JSON.stringify(off[0] && { ms: off[0].ms, shell: off[0].shell, was: before.rows.at(-1), is: off[0].rows.at(-1) })}` };
    };
    const still = (d: any, what: string) => need(d.before.rows.length > 1 && d.seen.length > 5 && d.off.length === 0, `${what}: nothing on the page moves (${d.say})`);
    const pick = async (mode: string) => { await open("/ui/settings/look"); await page.locator("#phone-keyboard").selectOption(mode); };
    const chat = async () => { await open(CHAT); await page.waitForSelector("#msgIn", { timeout: 20000 }); await page.waitForSelector(".thread .msg"); await page.waitForTimeout(900); };
    const leave = () => page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    try {
      // 1-choice
      need(await mounted(page, 30000), "Settings mounted"); await page.waitForSelector("#phone-keyboard", { timeout: 20000 });
      need(await page.locator("#phone-keyboard").inputValue() === "push", "1-choice: as ever unless chosen");
      await pick("box"); await page.locator("#phone-keyboard").scrollIntoViewIfNeeded(); await shot("1-choice"); await page.reload(); await page.waitForSelector("#phone-keyboard");
      need(await page.locator("#phone-keyboard").inputValue() === "box", "1-choice: kept after a reload");
      // 2-box
      await chat(); await shot("2-box-0-before");
      const up = await during(() => page.locator("#msgIn").tap()); await shot("2-box-1-open");
      still(up, "2-box opening"); need(up.last.field === "msgIn" && up.last.kb === TOP && up.last.input[1] === TOP - 8, `2-box: the box ends 8 px above the keyboard (${JSON.stringify([up.last.input, up.last.kb, up.last.field])})`);
      const off = up.seen.map((r) => Math.round(r.kb - 8 - r.input[1])).filter((_, i, a) => i > 0 && a.length > 1);
      console.log(`${caseName(c)}: 2-box, the box's distance from its place on the keyboard, per frame: ${off.slice(0, 40).join(" ")}`);
      const down = await during(leave); still(down, "2-box closing"); need(JSON.stringify(down.last.input) === JSON.stringify(up.before.input), `2-box: back in its own place (${JSON.stringify([down.last.input, up.before.input])})`);
      const again = await during(() => page.locator("#msgIn").tap()); still(again, "2-box opening again");
      const typed = await during(() => page.keyboard.type("one\ntwo\nthree")); await shot("2-box-2-draft");
      still(typed, "2-box typing"); need(typed.last.input[1] === TOP - 8 && typed.last.input[0] < again.last.input[0] - 30 && await page.locator("#msgIn").inputValue() === "one\ntwo\nthree", `2-box: a longer draft grows upwards (${JSON.stringify([again.last.input, typed.last.input])})`);
      const file = await during(() => page.locator('.dock input[type="file"]').first().setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") })); await shot("2-box-3-file");
      still(file, "2-box adding a file"); need(await page.locator(".composer-box .pending-files").count() === 1 && file.last.input[1] === TOP - 8, `2-box: the file is in the box above the keyboard (${JSON.stringify(file.last.input)})`);
      await leave(); await page.waitForTimeout(900); need(await page.locator("#msgIn").inputValue() === "one\ntwo\nthree" && await page.locator(".composer-box .pending-files").count() === 1, "2-box: draft and file still there with the keyboard gone");
      // 3-filter
      await open(CHAT); await page.waitForSelector("#sbOpen"); await page.waitForTimeout(600); await page.locator("#sbOpen").tap(); await page.waitForTimeout(700);
      const filter = await during(() => page.locator("#filterInput").tap()); await shot("3-filter");
      still(filter, "3-filter"); need(filter.last.input[1] === TOP && filter.last.field === "filterInput", `3-filter: the row is on the keyboard (${JSON.stringify([filter.last.input, filter.last.field])})`);
      await leave(); await page.waitForTimeout(500);
      // 4-native
      await pick("native"); await chat(); still(await during(() => page.locator("#msgIn").tap()), "4-native opening"); still(await during(leave), "4-native closing");
      // 5-push
      await pick("push"); await chat(); const push = await during(() => page.locator("#msgIn").tap()); await shot("5-push");
      need(push.off.length > 0 && push.last.shell[1] === TOP, `5-push: as ever, the page moves up (${push.say})`);
      console.log(`${caseName(c)}: moved frames — box ${up.off.length} of ${up.seen.length}, push ${push.off.length} of ${push.seen.length} (the first at ${push.off[0]?.ms} ms)`);
      need(errs.length === 0, `page errors: ${errs.join(" | ")}`);
    } catch (err) { failed.push(`threw: ${String(err).slice(0, 300)}`); await shot("error").catch(() => {}); }
    results.push({ name: caseName(c), ok: failed.length === 0, failed }); await p.ctx.close();
  }
} finally { for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.failed.length ? " — " + r.failed.join("; ") : ""}`); await fx.close(); }
process.exit(results.length === cases.length && results.every((r) => r.ok) ? 0 : 1);
