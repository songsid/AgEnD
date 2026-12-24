// M-5472: no label in the chat header is cut to a leftover ("Cla" for "Claude Code" at 1024 px). In a real headless Chrome on the shared fixture (scratch
// home, loopback only, made-up agents), at every 16th width from 1024 to 1440, zh-TW and English, with the usage panel closed and open, for each kind of
// agent whose header holds something else: a plain one, one with open sub-topics, a sub-topic, a Windows agent on another computer that is offline, one
// with an unverified CLI, one whose header has text instead of buttons, and sub-topics that are being archived, have their Discord sync paused, or
// belong to an offline computer. Counted per label, letter by letter as drawn: a cut one shows more than three letters, or it isn't there and
// its whole text is a tooltip or a name of something in the row that is drawn. No button is cut or missing (but the reasoning level's, which the page
// leaves out below 1440 px), and nothing overlaps.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> [KINDS=plain,child] npx tsx scripts/manual/smoke/smoke-m5472-header-labels.mts
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
import { publicRoster } from "../smoke-fixture/public-roster.mts";
const SMOKE = "smoke-m5472-header-labels", WIDTHS = Array.from({ length: 27 }, (_, i) => 1024 + 16 * i), roster = publicRoster(6), bad: string[] = [], me = roster[1]!.name;
(roster[1] as any).displayName = "Documentation and release notes"; const fx = await bootFixture({ port: 0, roster, instances: 6, classic: false }), at = () => new Date().toISOString();
const named = { model: "Opus 5.6 (claude-opus-5-6[1m])", model_source: "live", effort: "high", effort_source: "instance", effort_supported: true, context_pct: 41 };
const topic = (state: string, extra = {}) => ({ sub_topic: { title: "Check the release notes", state, folder: "main", started_by: "you", started_at: at(), ...extra } });
const KINDS: Record<string, (all: any[]) => void> = {
  plain: () => {}, long: (all) => { all.find((i) => i.name === me).model = "openrouter/example/some-long-model-name-2026-preview"; },
  parent: (all) => { for (const i of all.slice(2, 4)) Object.assign(i, { parent: me }, topic("open")); },
  child: (all) => { Object.assign(all.find((i) => i.name === me), { parent: roster[2]!.name }, topic("open", { keep_open: true })); },
  closing: (all) => { Object.assign(all.find((i) => i.name === me), { parent: roster[2]!.name }, topic("closing")); },
  paused: (all) => { Object.assign(all.find((i) => i.name === me), { parent: roster[2]!.name }, topic("open", { keep_open: true, discord_paused: true })); },
  winchild: (all) => { KINDS.windows!(all); KINDS.child!(all); },
  windows: (all) => { Object.assign(all.find((i) => i.name === me), { runtime: "windows", native_adapter: "pane", machine_id: "example-machine", machine_name: "Example meeting room PC", machine_status: "offline",
    capabilities: { chat: true, settings: true, pause: true, cancel: true, commands: true, effort: false, log: true, details: true } }); },
  unverified: (all) => { Object.assign(all.find((i) => i.name === me), { runtime: "windows", native_adapter: "pane", native_cli_verification: "unverified", native_cli_version: "2.9.9", capabilities: { chat: true, settings: true, commands: true, effort: false, log: true, details: true } }); },
  textonly: (all) => { Object.assign(all.find((i) => i.name === me), { capabilities: { chat: true, settings: true, commands: false, effort: true, log: true, details: true } }); },
};
let kind = "plain"; const real = fx.fm.getUiStatus.bind(fx.fm);
fx.fm.getUiStatus = () => { const s = structuredClone(real()), mine = s.instances.find((i: any) => i.name === me); Object.assign(mine, named); KINDS[kind]!(s.instances); return s; };
const LOOK = `(() => { const head = document.querySelector(".p-chat > .panel-head"), row = head.querySelector(".panel-sub"), clip = row.getBoundingClientRect(), bad = [], out = [], drawn = (e) => { const s = getComputedStyle(e); return s.display !== "none" && s.visibility !== "hidden"; };
  const names = [...row.querySelectorAll("*"), row].filter((e) => e.getBoundingClientRect().width > 0).map((e) => (e.title || "") + " " + (e.getAttribute("aria-label") || "")).join(" ¶ "), seenText = [];
  const leaves = []; const walk = (n) => { for (const c of n.childNodes) if (c.nodeType === 3) { if (c.data.trim().length > 1 || /[\\p{L}\\p{N}]/u.test(c.data)) leaves.push(c); } else if (c.nodeType === 1 && !c.closest("svg") && !c.matches(".menu-list, .menu-list *")) walk(c); }; walk(row);
  for (const n of leaves) { let e = n.parentElement; if (e.closest(".panel-sub > .hd-chip") && innerWidth < 1440) continue; let edge = { l: clip.left, r: clip.right }, hidden = false; for (let p = e; p && p !== row; p = p.parentElement) { if (!drawn(p)) hidden = true; if (getComputedStyle(p).overflowX !== "visible") { const b = p.getBoundingClientRect(); edge.l = Math.max(edge.l, b.left); edge.r = Math.min(edge.r, b.right); } }
    const text = n.data.trim(), letters = [...text].length; let seen = 0; if (!hidden) { const r = document.createRange(); for (let i = 0; i < n.data.length; i++) { if (!n.data[i].trim()) continue; r.setStart(n, i); r.setEnd(n, i + 1); const b = r.getBoundingClientRect(); if (b.width && b.left >= edge.l - 0.6 && b.right <= edge.r + 0.6) seen++; } }
    const all = [...text].filter((c) => c.trim()).length, short = e.closest("[data-short]"), asShort = !!short && !!e.closest('[data-fit="short"]'); if (seen === all || asShort) { out.push(text.slice(0, 14)); continue; }
    if (seen > 0 && seen <= 3) bad.push('"' + text.slice(0, 24) + '" cut to ' + seen + " letters"); else if (seen === 0 && !names.includes(text)) bad.push('"' + text.slice(0, 24) + '" gone, and in no tooltip or name'); else if (seen > 0 && !names.includes(text)) bad.push('"' + text.slice(0, 24) + '" cut, and in no tooltip or name'); out.push(text.slice(0, 14) + (seen ? " [" + seen + "/" + all + "]" : " [-]")); }
  for (const b of row.querySelectorAll("button")) { const q = b.getBoundingClientRect(), what = b.textContent.trim().slice(0, 20); if (!q.width && (b.matches(".chat-cli-model") || b.matches(".panel-sub > .hd-chip") && innerWidth < 1440)) continue; if (b.matches(".sub-topic-of > button") && ![...b.children].some((x) => x.getBoundingClientRect().width > 0)) { bad.push("the button " + JSON.stringify(what) + " is empty"); continue; } if (!q.width || q.right > clip.right + 0.6 || q.left < clip.left - 0.6) bad.push("the button " + JSON.stringify(what) + " isn't whole"); else if (b.matches(".sub-topic-hd") && b.scrollWidth > b.clientWidth) bad.push("the button " + JSON.stringify(what) + " is cut"); }
  const parts = [...row.querySelectorAll(":scope > *, .sub-topic-of > *, .chat-cli > *")].filter((e) => !e.matches(".sub-topic-of, .chat-cli") && e.getBoundingClientRect().width > 0).map((e) => [e, e.getBoundingClientRect()]).sort((x, y) => x[1].left - y[1].left); for (let i = 1; i < parts.length; i++) if (parts[i][1].left < parts[i - 1][1].right - 0.6) bad.push(JSON.stringify(parts[i - 1][0].textContent.trim().slice(0, 20)) + " lies on " + JSON.stringify(parts[i][0].textContent.trim().slice(0, 20)));
  const tabs = head.querySelector(".inst-switch")?.getBoundingClientRect(); if (tabs && clip.right > tabs.left + 0.5) bad.push("the row is under the tabs"); const right = Math.max(...parts.map((q) => q[1].right)), step = [row.dataset.note && "no note", row.querySelector(".chat-cli")?.dataset.fit, row.querySelector(".chat-cli")?.dataset.cli, row.dataset.names && "names " + row.dataset.names].filter(Boolean).join(", "); return { bad, out: out.join(" | ") + " (" + step + ")", room: Math.round(clip.right - right) }; })()`;
for (const c of matrix("desk-light-zh-TW,desk-dark-en")) for (const k of (process.env.KINDS ?? Object.keys(KINDS).join(",")).split(",")) for (const open of [false, true]) {
  if (open && !["plain", "child", "textonly"].includes(k)) continue; kind = k; const key = `${caseName(c)}-${k}${open ? "-panel-open" : ""}`, { ctx, page, csp } = await fx.page(c, { path: `/ui/chat/${me}`, storage: { agend_usage_rail: open ? "1" : "0" } }), errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    await page.setViewportSize({ width: 1440, height: 800 }); await page.locator(".p-chat > .panel-head .panel-sub").waitFor({ state: "attached" }); await page.waitForTimeout(400); const seen: string[] = []; let last = "";
    for (const w of [...WIDTHS].reverse()) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(60); const m: any = await page.evaluate(LOOK); if (m.bad.length) seen.push(`${w}: ${m.bad.join("; ")}`); if (process.env.ROWS === "1" && (m.out !== last || w === 1024)) { console.log(`      ${key} ${w}: ${m.out} ${m.room} px left`); last = m.out; }
      if (!open && [1024, 1104, 1200, 1392].includes(w)) await page.screenshot({ path: shotPath(SMOKE, c, `${k}-${w}`), clip: { x: 0, y: 0, width: w, height: 60 } }); }
    const said = [...errors, ...(await csp())]; if (said.length) seen.push(said.join(" | ")); console.log(seen.length ? "FAIL" : "ok  ", key, seen.length ? `${seen.length} of ${WIDTHS.length} widths; first: ${seen[0]}; last: ${seen.at(-1)}` : ""); if (seen.length) bad.push(key);
  } catch (e) { bad.push(key); console.log("BROKE", key, String(e).split("\n").slice(0, 2).join(" | ")); }
  await ctx.close();
}
console.log(bad.length ? `FAILED ${bad.length}` : "all ok"); await fx.close(); process.exit(bad.length ? 1 : 0);
