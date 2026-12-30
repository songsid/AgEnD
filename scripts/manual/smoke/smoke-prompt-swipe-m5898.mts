// ui-gate: {"name": "Two question cards: a swipe on the first reaches the next (M-5898)", "hp": 48898}
// M-5898 (Prism, #6163): with the keyboard open a long question card fills the list above the message box. A swipe that starts on it must go on from the
// question to the card's answers and then to the next card; with one card it stops there, and is never handed to the page (M-4764).
// The repo's page fixture: no agent, CLI or account. Touch input is the browser's own (CDP), so Chromium only; the wheel runs in every engine.
//   PW_DIR=<dir with playwright> REPO=<checkout> npx tsx scripts/manual/smoke/smoke-prompt-swipe-m5898.mts
import { bootFixture, mounted } from "../smoke-fixture/index.mts";

const fx = await bootFixture({ port: 0, oldPort: Number(process.env.HP ?? 48898), instances: 2, classic: false }), fm = fx.fm as any;
const failed: string[] = [], check = (name: string, ok: boolean, got: unknown) => { console.log(`${ok ? "ok  " : "FAIL"} ${name} ${JSON.stringify(got)}`); if (!ok) failed.push(name); };
try {
  const agent = fx.instances[1]!.name, command = ["orders", "invoices", "refunds", "stores"].map((x) => `node scripts/export.mjs --table ${x} --from 2026-12-01`).join(" && ");
  const options = ["Allow once", "Allow this command for the rest of the session", "Deny"].map((title, i) => ({ n: i + 1, title, recommended: i === 0, description: null }));
  await fm.postRemoteCard(agent, { kind: "question", identity: "m5898", title: "Permission", question: "Permission request: Execute `" + command + "`", page: "options", options,
    freeText: false, cursor: null, typed: null, rowWidth: 0, noSkip: true, webOnly: true, acpPermission: true });
  const first = [...fm.pendingNonceButtons].find(([, e]: any) => e.instanceName === agent && e.web);
  if (!first) throw new Error("the question card is not on the dashboard");
  const LOOK = `(() => { const list = document.querySelector(".prompts"), cards = [...list.querySelectorAll(":scope > .prompt")], box = list.getBoundingClientRect();
    const seen = (b) => { const r = b.getBoundingClientRect(); return r.top >= box.top - 1 && r.bottom <= box.bottom + 1; }, keeps = (e) => getComputedStyle(e).overscrollBehaviorY === "contain";
    const card = cards[0], q = card.querySelector(".prompt-q"), last = [...card.querySelectorAll(".acts .btn")].at(-1), next = cards[1]?.querySelector(".prompt-q");
    return { cards: cards.length, question: q.scrollTop, card: card.scrollTop, list: list.scrollTop, cardOver: card.scrollHeight - card.clientHeight, page: scrollY, lastSeen: seen(last), nextTop: next ? Math.round(next.getBoundingClientRect().top - box.top) : null,
      room: Math.round(box.height), keeps: { question: keeps(q), card: keeps(card), list: keeps(list) }, at: { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + 26) } }; })()`;
  const touch = !process.env.PW_ENGINE || process.env.PW_ENGINE === "chromium";
  for (const how of touch ? ["touch", "wheel"] : ["wheel"]) for (const count of [2, 1]) {
    fm.pendingNonceButtons.delete("m5898-second"); if (count === 2) fm.pendingNonceButtons.set("m5898-second", { ...first[1], nonce: "m5898-second", web: { ...first[1].web } });
    const { page, ctx } = await fx.page({ device: how === "touch" ? "phone" : "desk", theme: "light", lang: "en" }, { path: "/ui/chat/" + agent }), errors: string[] = [];
    page.on("pageerror", (e: Error) => errors.push(e.message)); page.setDefaultTimeout(10_000);
    await page.setViewportSize({ width: 390, height: 412 }); await page.reload(); await mounted(page, 20_000);
    await page.locator(`.prompts > .prompt:nth-child(${count}) .acts .btn`).first().waitFor();   // both cards are there, or the check fails
    await page.evaluate(`document.querySelector(".shell").classList.add("kb-open")`); await page.waitForTimeout(400);
    const cdp = how === "touch" ? await ctx.newCDPSession(page) : null, start = await page.evaluate(LOOK) as any, { x, y } = start.at;
    // One swipe up from the same place, on the first card's question. A browser gives a whole swipe to one scroller, so the next one needs a new swipe.
    const swipe = async () => {
      if (cdp) {
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
        for (let d = 20; d <= 160; d += 20) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y - d }] }); await page.waitForTimeout(16); }
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] }); await page.waitForTimeout(350);
      } else { await page.mouse.move(x, y); await page.mouse.wheel(0, 160); await page.waitForTimeout(750); }
    };
    let now = start, lastSeen = false, swipes = 0;
    const there = () => count === 2 ? now.nextTop !== null && now.nextTop < now.room - 30 : now.lastSeen;
    while (swipes < 10 && !there()) { await swipe(); swipes++; now = await page.evaluate(LOOK); lastSeen ||= now.lastSeen; }
    const name = `${how}, ${count === 2 ? "two cards" : "one card"}`;
    check(`${name}: the first card is taller than the list`, start.cards === count && start.cardOver > 1 && start.list === 0 && !start.lastSeen, start);
    check(`${name}: swipes on the question reach ${count === 2 ? "the next card" : "its last answer"}`, there(), { swipes, ...now });
    if (count === 1) {
      await swipe(); const end = await page.evaluate(LOOK) as any;
      check(`${name}: the card keeps a swipe at its end`, end.page === 0 && end.keeps.card && !end.keeps.question, end);
      await page.evaluate(`document.querySelector(".shell").classList.remove("kb-open")`); await page.setViewportSize({ width: 390, height: 664 }); await page.waitForTimeout(600);
      const tall = await page.evaluate(LOOK) as any;
      check(`${name}, keyboard closed: only the question scrolls, and it keeps the swipe`, tall.cardOver <= 1 && tall.keeps.question, tall);
    }
    check(`${name}: no page errors`, errors.length === 0, errors);
    await ctx.close();
  }
} finally { await fx.close(); }
console.log(failed.length ? `FAILED: ${failed.length}` : "PASS"); process.exit(failed.length ? 1 : 0);
