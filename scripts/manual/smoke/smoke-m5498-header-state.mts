// M-5498: the chat header has no status dot and no "working" or "idle"; the sub-topics stand right after the name. In a real headless Chrome on the shared
// fixture (scratch home, loopback only, made-up agents), from 1024 to 1600 px and on a phone, zh-TW and English, for an agent with sub-topics (a short and
// a long name), over ACP too, a sub-topic, also while it is being archived, and an agent on a Windows computer, online and offline. Idle, working, stuck and waiting: no state in the header, the row at the message box says it,
// and nothing in the header moves. Queued, starting, paused, stopped and crashed: the header says so, whole and after the CLI, on a phone with the dot alone,
// and to a screen reader with the word; the name and the sub-topics stay in place unless the name itself had to give room. The word
// is there at every desktop width.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> [KINDS=short,child] npx tsx scripts/manual/smoke/smoke-m5498-header-state.mts
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
import { publicRoster } from "../smoke-fixture/public-roster.mts";
const SMOKE = "smoke-m5498-header-state", WIDTHS = [1600, 1440, 1366, 1200, 1024], roster = publicRoster(6), bad: string[] = [], me = roster[1]!.name; let looks = 0, moved = 0;
const fx = await bootFixture({ port: 0, roster, instances: 6, classic: false }), at = () => new Date().toISOString();
const topic = (extra = {}) => ({ sub_topic: { title: "Check the release notes", state: "open", folder: "main", started_by: "you", started_at: at(), ...extra } });
const kids = (all: any[]) => { for (const i of all.slice(2, 4)) Object.assign(i, { parent: me }, topic()); }, mine = (all: any[]) => all.find((i) => i.name === me);
const KINDS: Record<string, (all: any[]) => void> = {
  short: (all) => { mine(all).display_name = "Docs"; kids(all); }, long: (all) => { mine(all).display_name = "Documentation and release notes"; kids(all); },
  child: (all) => { Object.assign(mine(all), { display_name: "Docs", parent: roster[2]!.name }, topic()); },
  acp: (all) => { KINDS.long!(all); mine(all).cli_adapter = "acp"; }, closing: (all) => { KINDS.child!(all); mine(all).sub_topic.state = "closing"; },
  computer: (all) => { Object.assign(mine(all), { display_name: "Documentation and release notes", runtime: "windows", native_adapter: "pane", native_cli_verification: "unverified", native_cli_version: "2.9.9", machine_id: "example-machine", machine_name: "Example meeting room PC", machine_status: "online", capabilities: { chat: true, settings: true, pause: true, cancel: true, commands: true, effort: false, log: true, details: true } }); },
  offline: (all) => { KINDS.computer!(all); mine(all).machine_status = "offline"; },
};
type State = { exec?: string; awaiting?: string; inst?: Record<string, unknown> };
const QUIET: Array<[string, State]> = [["idle", {}], ["working", { exec: "working" }], ["stuck", { exec: "stuck" }], ["waiting", { exec: "working", awaiting: "Allow Bash: npm test?" }]];
const LOUD: Array<[string, State, RegExp]> = [["queued", { inst: { status: "stopped", startup_phase: "queued" } }, /^(queued|等待啟動)$/], ["starting", { inst: { startup_phase: "starting" } }, /^(starting|啟動中)$/], ["paused", { inst: { status: "paused" } }, /^(paused|已暫停)$/],
  ["stopped", { inst: { status: "stopped" } }, /^(stopped|已停止)$/], ["crashed", { inst: { status: "crashed" } }, /^(crashed|已當掉)$/]];
let kind = "short", state: State = {}; const real = fx.fm.getUiStatus.bind(fx.fm);
fx.fm.getUiStatus = () => { const s = structuredClone(real()); Object.assign(s.instances.find((i: any) => i.name === me), { model: "Opus 5.6 (claude-opus-5-6[1m])", model_source: "live", effort: "high", effort_source: "instance", effort_supported: true, context_pct: 41, execution_state: state.exec ?? "idle" }); KINDS[kind]!(s.instances); Object.assign(mine(s.instances), state.inst); return s; };
const LOOK = `(() => { const head = document.querySelector(".p-chat > .panel-head"), row = head.querySelector(".panel-sub"), h1 = head.querySelector("h1"), R = (e) => { const r = e?.getBoundingClientRect(); return r && r.width > 0.5 ? [r.left, r.right].map((x) => Math.round(x * 10) / 10) : null; };
  const status = head.querySelector(".status"), dot = status?.querySelector(".dot"), parts = [...row.children].filter((e) => R(e) && e.getBoundingClientRect().width > 1.5).sort((a, b) => R(a)[0] - R(b)[0]), work = [...document.querySelectorAll(".work-bar:not(.idle), .chat-meta")].filter((e) => R(e)).map((e) => e.textContent.trim()).join(" ");
  const clip = [Math.max(row.getBoundingClientRect().left, 0), Math.min(row.getBoundingClientRect().right, (head.querySelector(".inst-switch, .panel-actions")?.getBoundingClientRect() || { left: innerWidth }).left || innerWidth)];
  return { name: R(h1), whole: h1.scrollWidth <= h1.clientWidth, topic: R(row.querySelector(".sub-topic-of > a, .sub-topic-chip, .sub-topic-new")), first: parts[0]?.className ?? "", cli: R(row.querySelector(".chat-cli, .cli-badge")), status: R(status), word: status ? status.textContent.trim() : "", drawn: !!status && parseFloat(getComputedStyle(status).fontSize) > 4, dot: R(dot), state: row.dataset.state || "", inside: !status || (R(status)[0] >= clip[0] - 0.6 && R(status)[1] <= clip[1] + 0.6),
    over: parts.some((e, i) => i && R(e)[0] < R(parts[i - 1])[1] - 0.6), work }; })()`;
for (const c of matrix("desk-light-zh-TW,desk-dark-en,phone-dark-zh-TW,phone-light-en")) for (const k of (process.env.KINDS ?? Object.keys(KINDS).join(",")).split(",")) {
  kind = k; state = {}; const phone = c.device === "phone", key = `${caseName(c)}-${k}`, wrong: string[] = [], { ctx, page, csp } = await fx.page(c, { path: `/ui/chat/${me}` }); page.on("pageerror", (e: Error) => wrong.push(e.message)); page.setDefaultTimeout(8000);
  const set = async (s: State) => { state = s; await page.evaluate(async ([n, st, all]: any) => { const m: any = await import("/assets/app-store.js"); m.appStore.set((v: any) => { const aw = { ...v.awaiting }; if (st.awaiting) aw[n] = st.awaiting; else delete aw[n]; return { ...v, instances: all, exec: { ...v.exec, [n]: st.exec ?? "idle" }, awaiting: aw }; }); }, [me, s, fx.fm.getUiStatus().instances]); await page.waitForTimeout(90); };
  try {
    await page.locator(".p-chat > .panel-head .panel-sub").waitFor({ state: "attached" }); if (k !== "closing") await page.locator(".composer-box textarea").waitFor(); await page.waitForTimeout(500);   // a sub-topic being archived has no message box
    for (const w of phone ? [0] : WIDTHS) {
      if (w) { await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(120); } const say = (name: string, what: string) => wrong.push(`${w || "phone"} ${name}: ${what}`); let idle: any = null;
      const same = (m: any) => JSON.stringify([m.name, m.topic, m.cli]);
      for (const [name, s] of [...QUIET, ["idle again", {}] as [string, State]]) { await set(s); const m: any = await page.evaluate(LOOK); looks++; idle ??= m;
        if (m.status || m.dot) say(name, `the header still says "${m.word}"`); if (same(m) !== same(idle)) say(name, `moved ${same(idle)} → ${same(m)}`); if (m.over) say(name, "parts overlap");
        if (!phone && !["computer", "offline"].includes(k) && (!m.topic || !/sub-topic/.test(m.first) || m.topic[0] - m.name[1] > 20 || m.topic[0] < m.name[1])) say(name, `the sub-topics aren't right after the name (${m.first}, ${JSON.stringify([m.name, m.topic])})`);
        if (s.exec && k !== "closing" && !m.work) say(name, "the row at the message box says nothing"); if (name === "working" || name === "idle") await page.screenshot({ path: shotPath(SMOKE, c, `${k}-${w || "phone"}-${name}`), ...(phone ? {} : { clip: { x: 0, y: 0, width: w, height: 60 } }) }); }
      for (const [name, s, word] of LOUD) { await set(s); const m: any = await page.evaluate(LOOK); looks++; const heard = await page.locator(".p-chat > .panel-head .panel-sub").ariaSnapshot();
        if (!m.status || !m.dot || !word.test(m.word)) { say(name, `no such state in the header ("${m.word}")`); continue; } if (!heard.includes(m.word)) say(name, "a screen reader doesn't get the word"); if (m.drawn === phone) say(name, phone ? "the word shows on a phone" : "the word isn't drawn");
        if (m.cli && m.status[0] < m.cli[1] - 0.6) say(name, "it stands before the CLI"); if (!m.inside) say(name, "cut or under the tabs"); if (m.over) say(name, "parts overlap"); if (m.name[0] !== idle.name[0]) say(name, "the name moved");
        const shift = Math.abs((m.topic?.[0] ?? 0) - (idle.topic?.[0] ?? 0)); if (shift && m.whole) say(name, `the sub-topics moved ${shift} px though the name is whole`); moved = Math.max(moved, shift);
        if (name === "crashed") await page.screenshot({ path: shotPath(SMOKE, c, `${k}-${w || "phone"}-${name}`), ...(phone ? {} : { clip: { x: 0, y: 0, width: w, height: 60 } }) }); }
    }
    wrong.push(...(await csp()));
  } catch (e) { wrong.push(`BROKE ${String(e).split("\n").slice(0, 2).join(" | ")}`); }
  console.log(wrong.length ? "FAIL" : "ok  ", key, wrong.length ? `${wrong.length}: ${wrong.slice(0, 4).join("; ").slice(0, 700)}` : ""); if (wrong.length) bad.push(key); await ctx.close();
}
console.log(bad.length ? `FAILED ${bad.length}` : `all ok, ${looks} looks; where a long name had to give room to an exception, the sub-topics moved at most ${Math.round(moved)} px`); await fx.close(); process.exit(bad.length ? 1 : 0);
