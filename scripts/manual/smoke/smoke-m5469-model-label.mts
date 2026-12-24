// M-5469 (Lumen, at 1104 px in English): beside "Claude Code ·" the chat header's model was cut to a lone ")". In a real headless Chrome on the shared
// fixture (scratch home, loopback only, made-up agents), at every 8th width from 1024 to 1440, zh-TW and English, with a model that isn't known yet, one
// with a short name, and a long ID without one, each also as the text a guest or an agent without commands has: the model is shown whole, by its short name, by at least 64 px of an ID's end, or not at all; where it
// isn't, the CLI's tooltip and name have it; nothing in the header overlaps. Run it on the base too: it must fail there.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/smoke/smoke-m5469-model-label.mts
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
import { publicRoster } from "../smoke-fixture/public-roster.mts";
const SMOKE = "smoke-m5469-model-label", WIDTHS = Array.from({ length: 53 }, (_, i) => 1024 + 8 * i), roster = publicRoster(4), bad: string[] = [];
const MODELS = { unknown: { model: "default", source: "unresolved", display: "default (detected when it starts)" }, named: { model: "claude-opus-5-6[1m]", source: "instance", display: "Opus 5.6 (claude-opus-5-6[1m])" }, id: { model: "openrouter/example/some-long-model-name-2026-preview", source: "instance", display: "openrouter/example/some-long-model-name-2026-preview" } } as const;
(roster[1] as any).displayName = "Documentation and release notes"; const fx = await bootFixture({ port: 0, roster, instances: 4, classic: false }); let now: keyof typeof MODELS = "unknown", text = false; const real = fx.fm.resolveInstanceModel.bind(fx.fm);
fx.fm.resolveInstanceModel = (n: string) => (n === roster[1]!.name ? { ...MODELS[now] } : real(n));
const status = fx.fm.getUiStatus.bind(fx.fm); fx.fm.getUiStatus = () => { const s = structuredClone(status()); if (text) s.instances.find((i: any) => i.name === roster[1]!.name).capabilities = { chat: true, settings: true, commands: false, effort: true, log: true, details: true }; return s; };
const LOOK = `(() => { const head = document.querySelector(".p-chat > .panel-head"), strip = head.querySelector(".chat-cli"), all = strip.querySelectorAll(".chat-model-entry"), button = all.length > 0, cli = all[0] || strip, m = strip.querySelector(".chat-cli-model") || all[1], fit = strip.getAttribute("data-fit") || "(before)", bad = [];
  const whole = m.querySelector("bdi").textContent, short = m.getAttribute("data-short"), shown = m.getBoundingClientRect().width > 0 && getComputedStyle(m).display !== "none", cut = m.scrollWidth > m.clientWidth, seen = Math.min(m.getBoundingClientRect().right, strip.getBoundingClientRect().right) - m.getBoundingClientRect().left;
  if (shown && cut && (short || fit === "(before)" || seen < 64)) bad.push("cut to " + Math.round(seen) + " of " + m.scrollWidth + " px"); if (!shown && !(cli.title.includes(whole) && (!button || cli.getAttribute("aria-label").includes(whole)))) bad.push("hidden, and not on the CLI");
  // Which end is seen: the last letters of a cut ID, not its first.
  if (shown && cut && !short) { const n = m.querySelector("bdi").firstChild, at = (i) => { const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(), v = m.getBoundingClientRect(); return b.width > 0 && b.left >= v.left - 1 && b.right <= v.right + 1; }; if (!at(whole.length - 1) || at(0)) bad.push("its end isn't what is seen"); } if (shown && !m.title.includes(whole)) bad.push("not in its tooltip");
  if (!shown && getComputedStyle(strip.querySelector(".chat-cli-dot")).display !== "none") bad.push("a dot with nothing after it"); const sub = head.querySelector(".panel-sub").getBoundingClientRect(), tabs = head.querySelector(".inst-switch").getBoundingClientRect(), chip = head.querySelector(".sub-topic-hd").getBoundingClientRect(); if (Math.min(sub.right, chip.right) > tabs.left + 0.5) bad.push("under the tabs"); if (chip.right > sub.right + 0.5) bad.push("the sub-topic chip is cut");
  return { bad, how: shown ? (cut ? "end" : fit === "short" ? "short" : "whole") : "hidden" }; })()`;
for (const c of matrix("desk-light-zh-TW,desk-dark-en")) for (const asText of [false, true]) for (const kind of Object.keys(MODELS) as Array<keyof typeof MODELS>) {
  now = kind; text = asText; const key = `${caseName(c)}-${kind}${asText ? "-text" : ""}`, { ctx, page, csp } = await fx.page(c, { path: `/ui/chat/${roster[1]!.name}` }), errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    await page.setViewportSize({ width: 1440, height: 800 }); await page.locator(".p-chat > .panel-head .chat-cli bdi").waitFor({ state: "attached" }); await page.waitForTimeout(300); const seen: string[] = [], how: string[] = [];
    // Down and up again: what is shown must depend on the width alone, not on the way there.
    const down: Record<number, string> = {};
    for (const w of [...WIDTHS].reverse().concat(WIDTHS)) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(50); const m: any = await page.evaluate(LOOK); if (m.bad.length) seen.push(`${w}: ${m.bad.join(", ")}`);
      if (down[w] === undefined) { down[w] = m.how; continue; } if (down[w] !== m.how) seen.push(`${w}: ${down[w]} when narrowing, ${m.how} when widening`); if (how.at(-1)?.split(" ")[0] !== m.how) how.push(`${m.how} from ${w}`);
      if ([1024, 1104, 1200, 1400].includes(w)) await page.screenshot({ path: shotPath(SMOKE, c, `${kind}${asText ? "-text" : ""}-${w}`), clip: { x: 0, y: 0, width: w, height: 60 } }); }
    const said = [...errors, ...(await csp())]; if (said.length) seen.push(said.join(" | ")); console.log(seen.length ? "FAIL" : "ok  ", key, `(${how.join(", ")})`, seen.length ? `${seen.length} times; first: ${seen.slice(0, 3).join("; ")}` : ""); if (seen.length) bad.push(key);
  } catch (e) { bad.push(key); console.log("BROKE", key, String(e).split("\n").slice(0, 2).join(" | ")); }
  await ctx.close();
}
console.log(bad.length ? `FAILED ${bad.length} of 12 cases` : "all ok, 12 cases"); await fx.close(); process.exit(bad.length ? 1 : 0);
