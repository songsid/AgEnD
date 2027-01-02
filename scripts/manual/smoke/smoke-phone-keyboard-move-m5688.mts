// M-5688 (the user, iPhone: the page moves after the keyboard, not with it): Settings → Look → Phone keyboard, a trial.
// A real browser on the shared fixture (in-process FleetManager, scratch home, loopback only, fake agents), a phone (390×844,
// touch). The keyboard is drawn by the test and only imitates iOS: it
// moves as the user's recordings showed: it starts 110 ms after the tap, on one spring curve, and the visual viewport says so
// 88 ms after that. Every frame is read: where each message is, the box, the keyboard.
//   1-choice  — the choice is made in Settings and kept after a reload.
//   2-box     — "Only the input box moves": a chat just opened has its box in place, though the app focuses it; no message moves on any frame, opening, typing a draft of three lines, adding a
//               file, closing; the box ends 8 px above the keyboard and stays there.
//   3-filter  — the sidebar's filter row the same: on the keyboard, no row of the list moves.
//   4-chat    — "The chat moves with the keyboard": the messages keep their distance to the box on every frame, the header stays;
//               in a chat with one short message, with room under it, only the box moves; a reply that comes in then stays in view. Reply, with
//               quick replies showing: the box ends on the keyboard with its reply bar, the newest message above it.
//   5-native  — "The phone moves the page": the app moves and resizes nothing.
//   6-push    — as ever, the control: there the messages do move, so the readings above can see it.
// PW_ENGINE=webkit runs it in WebKit (Safari's engine), as CI's keyboard-suite job does. A real iPhone is the last word.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> [MATRIX=…] [PW_ENGINE=webkit] [KB_TIGHT=1] scripts/manual/smoke/run.sh smoke-phone-keyboard-move-m5688.mts
// ui-gate: {"name": "Phone keyboard: what moves (M-5688)", "hp": 19741}
import { bootFixture, caseName, freshPage, matrix, mounted, seedChat, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = process.env.SMOKE_NAME ?? "smoke-phone-keyboard-move-m5688", WEBKIT = process.env.PW_ENGINE === "webkit";
const KB = 364, TOP = 844 - KB;
// How far off the keyboard's edge the box may be while both move, in px. A shared CI runner draws its frames unevenly, so CI
// (120: about two frames at the fastest) checks closely only what doesn't depend on speed: where everything ends, that the page
// keeps its size, that no message moves or is hidden. KB_TIGHT=1 (20) is for a run of one's own, before a push that changes it.
const TIGHT = process.env.KB_TIGHT === "1", MOST = TIGHT ? 20 : 120;
const INIT = `(() => {
  const t = new EventTarget(); let shown = null;
  const vv = { get width() { return innerWidth; }, get height() { return shown ?? innerHeight; }, get offsetTop() { return scrollY; }, offsetLeft: 0, get pageTop() { return scrollY; }, scale: 1, addEventListener: t.addEventListener.bind(t), removeEventListener: t.removeEventListener.bind(t) };
  Object.defineProperty(window, "visualViewport", { configurable: true, get: () => vv });
  let kb = null, timer = 0, focused = -1e9; const tap = {};
  const text = (el) => !!el && (el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && !/^(checkbox|radio|file|button)$/.test(el.type)));
  const keyboard = (up) => {
    if (!kb) { kb = document.createElement("div"); kb.textContent = "imitated keyboard"; const s = kb.style;
      s.position = "fixed"; s.left = "0"; s.right = "0"; s.bottom = "0"; s.height = "${KB}px"; s.zIndex = "2147483000"; s.background = "#8a8f99"; s.color = "#fff"; s.font = "16px sans-serif"; s.textAlign = "center"; s.paddingTop = "150px"; s.boxSizing = "border-box"; s.pointerEvents = "none";
      document.body.appendChild(kb); }
    // (1 + 24 t)·e^(−24 t) of its height still to go, t in seconds.
    const left = Array.from({ length: 36 }, (_, i) => i === 35 ? 0 : (1 + 0.24 * i) * Math.exp(-0.24 * i));
    kb.style.transform = up ? "translateY(0)" : "translateY(100%)";
    // Its start is a time, not "the next frame": on a slow computer that comes late, and the box seemed to be ahead. And it is
    // the focus's time, as on a phone: the click can come a frame after it.
    const from = up && performance.now() - focused < 200 ? focused : performance.now(), run = kb.animate(left.map((x) => ({ transform: "translateY(" + 100 * (up ? x : 1 - x) + "%)" })), { duration: 350, delay: up ? 110 : 0, fill: "backwards" });
    requestAnimationFrame(() => { run.startTime = document.timeline.currentTime - (performance.now() - from); });
    clearTimeout(timer); timer = setTimeout(() => { shown = up ? ${TOP} : null; t.dispatchEvent(new Event("resize")); }, up ? Math.max(0, 198 - (performance.now() - from)) : 100);
  };
  // As on a phone: a tap on a text field brings it, also on one that has the focus already; a focus the page sets itself does not.
  // Where the finger went down counts: the box may have moved from under it by the click.
  let there = false, finger = null;
  document.addEventListener("pointerdown", (e) => { finger = e.target; tap.down = performance.now(); }, true);
  document.addEventListener("focusin", (e) => { if (text(e.target)) tap.focus = focused = performance.now(); }, true);
  document.addEventListener("click", () => { tap.click = performance.now(); }, true);
  window.__tap = () => ({ focus: Math.round(tap.focus - tap.down), click: Math.round(tap.click - tap.down), from: Math.round(tap.down - from) });
  document.addEventListener("click", () => { if (!there && text(document.activeElement) && document.activeElement.closest(".dock, .v-filter")?.contains(finger)) { there = true; keyboard(true); } }, true);
  document.addEventListener("focusout", (e) => { if (there && text(e.target) && !text(e.relatedTarget)) { there = false; keyboard(false); } }, true);
  // Reply (its menu, a swipe, R): the page focuses the box in the person's own action, so the keyboard comes; and unless told
  // not to, an iPhone scrolls the page to the field (M-5877). __reply(true) from here on.
  let asked = false; window.__reply = (v) => { asked = v; if (document.body) document.body.style.height = v ? "1000px" : ""; };
  const plain = HTMLElement.prototype.focus;
  HTMLElement.prototype.focus = function (o) { plain.call(this, { preventScroll: true }); if (asked && text(this) && !there) { there = true; keyboard(true); if (!(o && o.preventScroll)) { scrollTo(0, 44); t.dispatchEvent(new Event("scroll")); } } };
  let seen = [], on = false, from = 0;
  const px = (v) => Math.round(v * 2) / 2, box = (el) => { if (!el) return null; const r = el.getBoundingClientRect(); return [px(r.top), px(r.bottom)]; };
  const read = () => {
    const drawer = !!document.querySelector(".shell.sb-open"), rows = [...document.querySelectorAll(drawer ? "#instanceList [data-agent-row]" : ".thread .msg")].map(box);
    return { ms: Math.round(performance.now() - from), rows, shell: box(document.querySelector(".shell")), head: box(document.querySelector(".p-chat .panel-head")), input: box(document.querySelector(drawer ? ".sidebar .v-filter" : ".composer-box")), kb: kb ? px(kb.getBoundingClientRect().top) : innerHeight, field: document.activeElement?.id || "" };
  };
  // Read once the frame is drawn (a message posted from it), so with everything the page did in that frame.
  const after = new MessageChannel(); after.port1.onmessage = () => { if (on) seen.push(read()); };
  const look = () => { if (!on) return; after.port2.postMessage(0); requestAnimationFrame(look); };
  window.__read = read;
  window.__watch = () => { seen = []; on = true; from = performance.now(); requestAnimationFrame(look); };
  window.__seen = () => { on = false; return seen; };
})();`;
const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 49133), instances: 12 }), name = fx.instances[1]!.name;
const cases = matrix(process.env.MATRIX ?? "phone-light-en,phone-dark-zh-TW").filter((c) => c.device === "phone");
// A short chat for each case: replies come in there, and one server serves them all.
const shorts = cases.map((_, i) => fx.instances[2 + i]!.name); await seedChat(fx, [name], 12); await seedChat(fx, shorts, 1);
const results: Array<{ name: string; ok: boolean; failed: string[] }> = [], CHAT = `/ui/chat/${encodeURIComponent(name)}`;
try {
  for (const [i, c] of cases.entries()) {
    const short = shorts[i]!, failed: string[] = [], need = (ok: boolean, what: string) => { if (!ok) failed.push(what); };
    const p = await freshPage(fx, c, { account: "operator", path: "/settings/look", beforeNavigate: async (ctx: any) => { await ctx.addInitScript({ content: "window.__name = (f) => f;" + INIT }); } }), page = p.page;
    // WebKit only: a ResizeObserver loop it settled itself; and, only while this check itself opens another page (`away`), a read
    // of the fixture's own server that this cuts short.
    let away = false; const CUT = new RegExp(`^\\S*:?\\s*(EventSource|Fetch API) cannot load http:\\s*/+${fx.base.replace(/^https?:\/+/, "").replace(/\./g, "\\.")}/\\S* due to access control checks\\.?$`);
    const errs: string[] = []; page.on("pageerror", (e: any) => { const m = String(e); if (!(WEBKIT && (/ResizeObserver loop completed/.test(m) || (away && CUT.test(m))))) errs.push(m.slice(0, 200)); });
    const call = (fn: string) => page.evaluate((f: string) => (window as any)[f](), fn), shot = (n: string) => page.screenshot({ path: shotPath(SMOKE, caseName(c), n) });
    const open = async (path: string) => { away = true; await page.goto(fx.base + path); need(await mounted(page, 30000), `${path} mounted`); away = false; };
    /** What `act` does, frame by frame: how many frames had a row (a message, an agent) or the page itself elsewhere than before. */
    const during = async (act: () => Promise<unknown>, ms = 900) => {
      const before: any = await call("__read"); await call("__watch"); await act(); await page.waitForTimeout(ms);
      const seen: any[] = await call("__seen"), key = (r: any) => JSON.stringify([r.rows, r.shell]), off = seen.filter((r) => key(r) !== key(before));
      return { before, seen, off, last: seen.at(-1), say: `${off.length} of ${seen.length} frames, rows ${before.rows.length}, first ${JSON.stringify(off[0] && { ms: off[0].ms, shell: off[0].shell, was: before.rows.at(-1), is: off[0].rows.at(-1) })}` };
    };
    const still = (d: any, what: string) => need(d.before.rows.length > 1 && d.seen.length > 5 && d.off.length === 0, `${what}: nothing on the page moves (${d.say})`);
    const pick = async (mode: string) => { await open("/settings/look"); await page.locator("#phone-keyboard").selectOption(mode); };
    const chat = async (path = CHAT) => { await open(path); await page.waitForSelector("#msgIn", { timeout: 20000 }); await page.waitForSelector(".thread .msg"); await page.waitForTimeout(900); };
    const leave = () => page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
    try {
      // 1-choice
      need(await mounted(page, 30000), "Settings mounted"); await page.waitForSelector("#phone-keyboard", { timeout: 20000 });
      need(await page.locator("#phone-keyboard").inputValue() === "push", "1-choice: as ever unless chosen");
      // The first opening of all, as ever: how long a cold browser takes for a frame, to compare the others with (no check).
      await chat(); const cold = await during(() => page.locator("#msgIn").tap());
      console.log(`${caseName(c)}: the very first opening, as ever: longest time between two frames ${Math.max(...cold.seen.map((r: any, i: number) => i ? r.ms - cold.seen[i - 1].ms : 0))} ms`);
      await pick("box"); await page.locator("#phone-keyboard").scrollIntoViewIfNeeded(); await shot("1-choice"); away = true; await page.reload(); await page.waitForSelector("#phone-keyboard"); away = false;
      need(await page.locator("#phone-keyboard").inputValue() === "box", "1-choice: kept after a reload");
      // 2-box
      await chat(); await shot("2-box-0-before");
      // The app focuses the box as the chat opens; no tap, no keyboard: it must not be lifted.
      const quiet: any = await call("__read"); need(quiet.kb === 844 && quiet.input[1] > 780, `2-box: a chat just opened has its box in its own place (${JSON.stringify([quiet.field, quiet.input, quiet.kb])})`);
      const up = await during(() => page.locator("#msgIn").tap()); await shot("2-box-1-open");
      still(up, "2-box opening"); need(up.last.field === "msgIn" && up.last.kb === TOP && Math.abs(up.last.input[1] - TOP) <= 1 && up.last.head[1] < up.before.head[1] && (up.last.input[1] - up.last.input[0]) <= 46, `2-box: slim header + flat box directly on keyboard (0 px gap, M-6009) (${JSON.stringify({ headBefore: up.before.head, headAfter: up.last.head, input: up.last.input, kb: up.last.kb, field: up.last.field })})`);
      // Where the keyboard would have the box: 0 px on its edge once that reaches it, else in its own place.
      // …and where the longest wait for a frame was, with the tap's own times: a hitch at the first lift is to be seen here (no check).
      const pace = async (d: any) => {
        const gaps = d.seen.map((r: any, i: number) => (i ? [r.ms - d.seen[i - 1].ms, d.seen[i - 1].ms] : [0, 0])).sort((a: number[], b: number[]) => b[0] - a[0]), t: any = await call("__tap");
        return `longest time between two frames ${gaps[0][0]} ms (from ${gaps[0][1]} ms on; the finger down at ${t.from}, focus ${t.focus} and click ${t.click} ms after it)`;
      };
      const glued = async (d: any, what: string) => {
        const off = d.seen.map((r: any) => Math.round(r.input[1] - Math.min(d.before.input[1], r.kb))), most = Math.max(...off.map(Math.abs));
        console.log(`${caseName(c)}: ${what}, ${await pace(d)}, px off the keyboard's edge on the frames it moved: ${off.filter((_: any, i: number) => i && d.seen[i].kb !== d.seen[i - 1].kb).join(" ") || "none"}`);
        need(Math.abs(off.at(-1)!) <= 1, `${what}: the box ends on the keyboard (${off.at(-1)} px off)`);
        need(most <= MOST, `${what}: the box goes with the keyboard's edge, ${MOST} px off at most while it moves (${most} px)`);
      };
      await glued(up, "2-box opening");
      const down = await during(leave); still(down, "2-box closing"); need(JSON.stringify([down.last.input, down.last.head]) === JSON.stringify([up.before.input, up.before.head]), `2-box: back in its own place (${JSON.stringify({ input: [down.last.input, up.before.input], head: [down.last.head, up.before.head] })})`);
      const again = await during(() => page.locator("#msgIn").tap()); still(again, "2-box opening again"); await glued(again, "2-box opening again");
      const typed = await during(() => page.keyboard.type("one\ntwo\nthree")); await shot("2-box-2-draft");
      still(typed, "2-box typing"); need(Math.abs(typed.last.input[1] - TOP) <= 1 && typed.last.input[0] < again.last.input[0] - 30 && await page.locator("#msgIn").inputValue() === "one\ntwo\nthree", `2-box: a longer draft grows upwards (${JSON.stringify([again.last.input, typed.last.input, again.last.field, await page.locator("#msgIn").inputValue()])})`);
      const file = await during(() => page.locator('.dock input[type="file"]').first().setInputFiles({ name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") })); await shot("2-box-3-file");
      still(file, "2-box adding a file"); need(await page.locator(".composer-box .pending-files").count() === 1 && Math.abs(file.last.input[1] - TOP) <= 1, `2-box: the file is in the box above the keyboard (${JSON.stringify(file.last.input)})`);
      await leave(); await page.waitForTimeout(900); need(await page.locator("#msgIn").inputValue() === "one\ntwo\nthree" && await page.locator(".composer-box .pending-files").count() === 1, "2-box: draft and file still there with the keyboard gone");
      // 3-filter
      await open(CHAT); await page.waitForSelector("#sbOpen"); await page.waitForTimeout(600); await page.locator("#sbOpen").tap(); await page.waitForTimeout(700);
      const filter = await during(() => page.locator("#filterInput").tap()); await shot("3-filter");
      still(filter, "3-filter"); need(Math.abs(filter.last.input[1] - TOP) <= 1 && filter.last.field === "filterInput", `3-filter: the row is on the keyboard (${JSON.stringify([filter.before.input, filter.last.input, filter.last.field, filter.last.kb])})`);
      await leave(); await page.waitForTimeout(500);
      // 4-chat (M-6009: thin header ~28 pt, model/quick-reply rows hidden, flat composer directly on keyboard, newest message above it; note CHAT still holds 2-box's 3-line draft)
      await pick("chat"); await chat(); const go = await during(() => page.locator("#msgIn").tap()); await shot("4-chat");
      need(JSON.stringify(go.last.shell) === JSON.stringify(go.before.shell) && go.last.head[1] < go.before.head[1] && Math.abs(go.last.input[1] - TOP) <= 1 && (go.last.input[1] - go.last.input[0]) < (go.before.input[1] - go.before.input[0]), `4-chat: slim header + flat composer on keyboard, page still (${JSON.stringify({ headBefore: go.before.head, headAfter: go.last.head, inputBefore: go.before.input, input: go.last.input, shell: go.last.shell })})`);
      await glued(go, "4-chat opening");
      need(go.last.rows.at(-1)[1] <= go.last.input[0] + 1, `4-chat: the newest message is above the box, not behind it (${JSON.stringify([go.last.rows.at(-1), go.last.input])})`);
      const covered = await page.evaluate(() => { const h = document.querySelector(".p-chat .panel-head")!.getBoundingClientRect(); return !!document.elementFromPoint(h.left + h.width / 2, h.bottom - 6)?.closest(".panel-head"); });
      need(covered, "4-chat: the messages go under the header, not over it");
      const back = await during(leave);
      console.log(`${caseName(c)}: 4-chat closing, ${await pace(back)}`);
      need(JSON.stringify([back.last.input, back.last.rows, back.last.head]) === JSON.stringify([go.before.input, go.before.rows, go.before.head]), "4-chat: all back in place");
      await chat(`/ui/chat/${encodeURIComponent(short)}`); const few = await during(() => page.locator("#msgIn").tap()); await shot("4-chat-short");
      need(few.last.rows.every((r: any) => r[0] >= few.last.head[1] - 1 && r[1] <= few.last.input[0]) && (few.last.input[1] - few.last.input[0]) <= 46, `4-chat, a short chat: its message is between the header and the flat box (${JSON.stringify([few.last.head, few.last.rows, few.last.input])})`);
      // A reply comes in while the keyboard stays up: first it uses the room, then it is longer than the view. Each time its end is above the box.
      const said = async (text: string) => { fx.fm.emitSseEvent("message", { instance: short, sender: short, role: "agent", text, ts: new Date().toISOString() }); await page.waitForTimeout(700); return await call("__read") as any; };
      for (const [n, text] of [["1", "One line.\n\nAnd another one.\n\n- a\n- b\n- c"], ["2", Array.from({ length: 24 }, (_, i) => `Line ${i + 1} of a longer reply.`).join("\n\n")]] as const) {
        const now = await said(text); await shot(`4-chat-reply-${n}`); const end = now.rows.at(-1);
        need(now.rows.length === few.last.rows.length + Number(n) && end[1] <= now.input[0] + 1 && (n === "1" || end[1] >= now.input[0] - 120) && Math.abs(now.input[1] - TOP) <= 1,
          `4-chat, reply ${n} at the same keyboard: its end is in view, above the box (${JSON.stringify([now.rows.length, end, now.input])})`);
      }
      // Reply with quick replies configured (M-5877 + M-6009): no tap on the box, the reply bar makes the dock higher, quick replies stay hidden while typing.
      fx.fm.webPrefs.updateReplies(`agent:${name}`, ["Looks good, publish it", "Show me the difference first", "Run all tests"]);
      await chat(); await page.waitForSelector(".dock .qr-chip");
      const places = async (what: string, bar: boolean) => {
        const at: any = await page.evaluate(() => { const b = (q: string) => { const e = document.querySelector(q); if (!e) return null; const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; };
          return { dock: b(".dock"), box: b(".composer-box"), bar: b(".reply-bar"), chips: b(".dock .qr-chip"), head: b(".p-chat .panel-head"), last: [...document.querySelectorAll(".thread .msg")].map((e) => Math.round(e.getBoundingClientRect().bottom)).at(-1), scrolled: scrollY, field: document.activeElement?.id }; });
        const chipsHidden = !at.chips || at.chips[1] - at.chips[0] === 0;
        need(at.field === "msgIn" && at.scrolled === 0 && Math.abs(at.box[1] - TOP) <= 1 && at.last <= at.dock[0] + 1 && chipsHidden && !!at.bar === bar && (!bar || (at.bar[0] >= at.box[0] && at.bar[1] <= at.box[1])), `4-chat, ${what}: the box on the keyboard, quick replies hidden, newest message above it (${JSON.stringify(at)})`);
      };
      await leave(); await page.evaluate(() => (window as any).__reply(true)); await page.locator(".thread .msg[data-key]").last().focus(); await page.keyboard.press("r"); await page.waitForTimeout(1200);
      await shot("4-chat-reply-bar"); await places("Reply", true);
      await page.keyboard.type("one\ntwo\nthree"); await page.waitForTimeout(400); await shot("4-chat-reply-bar-draft"); await places("Reply with a longer draft", true);
      await page.locator(".reply-cancel").tap(); await page.waitForTimeout(500); await places("the reply taken back", false);
      await page.evaluate(() => (window as any).__reply(false)); await leave(); await page.waitForTimeout(500);
      // 5-native (M-6009: shell is never resized by the app; header slims and flat composer sits at the foot, returning on close)
      await pick("native"); await chat(); const natOpen = await during(() => page.locator("#msgIn").tap());
      need(JSON.stringify(natOpen.last.shell) === JSON.stringify(natOpen.before.shell) && natOpen.last.head[1] < natOpen.before.head[1] && (natOpen.last.input[1] - natOpen.last.input[0]) < (natOpen.before.input[1] - natOpen.before.input[0]), `5-native opening: shell kept, header slimmed, flat composer (${JSON.stringify({ shell: [natOpen.before.shell, natOpen.last.shell], head: [natOpen.before.head, natOpen.last.head], inputBefore: natOpen.before.input, input: natOpen.last.input })})`);
      const natClose = await during(leave);
      need(JSON.stringify([natClose.last.shell, natClose.last.head, natClose.last.input, natClose.last.rows]) === JSON.stringify([natOpen.before.shell, natOpen.before.head, natOpen.before.input, natOpen.before.rows]), `5-native closing: all back in place`);
      // 6-push (M-6009: page moves up, thin header, flat composer directly on keyboard)
      await pick("push"); await chat(); const push = await during(() => page.locator("#msgIn").tap()); await shot("6-push");
      console.log(`${caseName(c)}: 6-push opening, ${await pace(push)}`);
      need(push.off.length > 0 && push.last.shell[1] === TOP && push.last.head[1] < push.before.head[1] && Math.abs(push.last.input[1] - TOP) <= 1 && (push.last.input[1] - push.last.input[0]) < (push.before.input[1] - push.before.input[0]), `6-push: page moves up with thin header + flat composer on keyboard (${JSON.stringify({ say: push.say, head: [push.before.head, push.last.head], inputBefore: push.before.input, input: push.last.input })})`);
      console.log(`${caseName(c)}: moved frames — box ${up.off.length} of ${up.seen.length}, push ${push.off.length} of ${push.seen.length} (the first at ${push.off[0]?.ms} ms)`);
      need(errs.length === 0, `page errors: ${errs.join(" | ")}`);
    } catch (err) { failed.push(`threw: ${String(err).slice(0, 300)}`); await shot("error").catch(() => {}); }
    results.push({ name: caseName(c), ok: failed.length === 0, failed }); await p.ctx.close();
    // The quick replies above are the server's: the next case starts from the defaults again (an empty list would still be a set key).
    fx.fm.webPrefs.write("operator", new Map<string, unknown>([["chat.quickReplies", null]]));
  }
} finally { for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"} ${r.name}${r.failed.length ? " — " + r.failed.join("; ") : ""}`); await fx.close(); }
process.exit(results.length === cases.length && results.every((r) => r.ok) ? 0 : 1);
