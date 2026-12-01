// M-4002 real-app captures: the AI usage panel's compact rows (the user's view) with the agents' ⓘ on every login, closed
// and open — desktop (the usage rail) and phone (the usage dialog), light and dark, en and zh-TW. Real web HTTP, sessions,
// status stream and DOM (scripts/manual/smoke-fixture), inert agents; the usage rows come from fake providers through the
// real providersForConfig/getUsageSnapshot path (no vendor call). Synthetic agent and profile names only.
//   PW_DIR=<dir with node_modules/playwright-core> REPO=<checkout> OUT=<dir> FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/usage-row-agents-m4002/capture.mts
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, matrix, shotPath } from "../smoke-fixture/index.mts";

const SMOKE = "usage-row-agents-m4002", REPO = process.env.REPO!, OUT = process.env.OUT!;
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };

// Fake providers (the real row expansion runs on them): a session and a weekly window each.
const { setUsageProvidersForTests } = await import(REPO + "/src/usage/providers.ts");
const H = 3_600_000, inH = (h: number) => new Date(Date.now() + h * H).toISOString();
const meters = (s: number, w: number) => ({ status: "ok", plan: null, metrics: [
  { type: "percent", label: "5-hour", used: s, windowMs: 5 * H, resetsAt: inH(3) },
  { type: "percent", label: "Weekly", used: w, windowMs: 168 * H, resetsAt: inH(70) }] });
let n = 0;
setUsageProvidersForTests([
  { id: "claude", name: "Claude", fetch: async () => meters(20 + (n++ % 5) * 9, 31 + (n % 4) * 14) },
  { id: "codex", name: "Codex", fetch: async () => meters(8, 44) },
  { id: "grok", name: "Grok", fetch: async () => ({ ...meters(0, 12), plan: "SuperGrok", metrics: [{ type: "percent", label: "Weekly", used: 12, windowMs: 168 * H, resetsAt: inH(90) }] }) },
] as any);

const EXTRA = ["delta", "gamma", "kappa", "omega", "sigma", "theta"];
const roster = [
  { name: "web-dev", displayName: "Web dev", backend: "claude-code" },
  { name: "reviewer", displayName: "Reviewer", backend: "claude-code", status: "paused" },
  { name: "planner", displayName: "Planner", backend: "claude-code" },
  { name: "general", displayName: "General", backend: "claude-code", general: true },
  { name: "codex-dev", displayName: "Codex dev", backend: "codex" },
  { name: "codex-ops", displayName: "Codex ops", backend: "codex", status: "stopped" },
  { name: "grok-scout", displayName: "Grok scout", backend: "grok" },
  // More Codex logins (one agent each), so the crowded one sits mid-list and its row can be scrolled to either edge.
  ...EXTRA.map((p) => ({ name: `codex-${p}`, displayName: `Codex ${p}`, backend: "codex" })),
  // Prism on #4659: a crowded login — fifteen agents with long names (twelve shown, then "and 3 more").
  ...Array.from({ length: 15 }, (_, i) => ({ name: `crowd-${String(i + 1).padStart(2, "0")}`, backend: "codex",
    displayName: `Customer escalations and refund requests reviewer ${String(i + 1).padStart(2, "0")}`, // Mixed states, out of name order: the bubble sorts running first, then paused, then stopped (the user, 12-01).
    ...(i % 4 === 1 ? { status: "paused" } : i % 5 === 3 ? { status: "stopped" } : {}) })),
];
const PROFILES: Record<string, [string, string]> = { "web-dev": ["claude-code", "team-a"], reviewer: ["claude-code", "team-a"], planner: ["claude-code", "team-b"],
  "codex-dev": ["codex", "alpha"], ...Object.fromEntries(EXTRA.map((p) => [`codex-${p}`, ["codex", p]])), ...Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`crowd-${String(i + 1).padStart(2, "0")}`, ["codex", "crowd"]])) };
const fx = await bootFixture({ port: 0, roster: roster as any, classic: true, host: true });
const fm = fx.fm as any;
// Each agent's account, in fleet.yaml as Settings writes it (backend_options.<cli>.credential_profile), and loaded again.
const yamlPath = join(fx.dir, "fleet.yaml");
let yaml = readFileSync(yamlPath, "utf8");
for (const [name, [cli, profile]] of Object.entries(PROFILES)) {
  yaml = yaml.replace(new RegExp(`(  "${name}":\\n(?:    .*\\n)*?    backend: ${cli}\\n)`), `$1    backend_options:\n      ${cli}:\n        credential_profile: ${profile}\n`);
}
writeFileSync(yamlPath, yaml); fm.loadConfig(yamlPath);
const frame = (fm.getUiStatus() as any).instances.map((i: any) => [i.name, i.backend, i.credential_profile ?? "(none)"]);
console.log("status frame accounts:", JSON.stringify(frame));
receipt.frame = frame;
check("every profile written", Object.entries(PROFILES).every(([name, [cli, p]]) => fm.credentialProfileLabel(name, cli) === p),
  Object.keys(PROFILES).map(name => fm.credentialProfileLabel(name)));

const WORDS = { en: { title: "Running 1 / 2", none: "No agents" }, "zh-TW": { title: "執行中 1 / 共 2", none: "沒有 Agent" } } as const;
const PAUSED_CROWD = Array.from({ length: 15 }, (_, i) => i).filter((i) => i % 4 === 1).length;
const STOPPED_CROWD = Array.from({ length: 15 }, (_, i) => i).filter((i) => i % 4 !== 1 && i % 5 === 3).length;
const RANK: Record<string, number> = { running: 0, paused: 1, stopped: 2, crashed: 3 };
try {
  for (const c of matrix()) {
    const desk = c.device === "desk";
    // Desktop: the usage rail beside the chat (as the user keeps it); a phone: the agent's ⋯ sheet → Usage.
    const { ctx, page, csp } = await fx.page(c, { path: "/ui/chat/web-dev", prefs: { "usage.compact": true }, storage: { agend_usage_rail: desk ? "1" : "0" } });
    const name = (s: string) => shotPath(SMOKE, c, s);
    // Close an open bubble as the device would: Escape on a desktop; on a phone a tap elsewhere in the panel (a key press
    // would put Chromium in keyboard modality, and the next tap's focus would draw the keyboard's ring — never on a phone).
    const closeTip = async () => { if (desk) await page.keyboard.press("Escape"); else await page.locator("dialog[open] .dlg-title").first().tap(); await page.waitForTimeout(150); };
    if (!desk) {
      await page.locator(".chat-sheet-more").first().tap();
      await page.locator(".chat-sheet-tile", { hasText: c.lang === "en" ? "Usage" : "用量" }).tap();
    }
    await page.waitForSelector(".u-crow .u-crow-name", { timeout: 15000 });
    await page.waitForTimeout(600);
    const facts = await page.evaluate(() => [...document.querySelectorAll(".u-crow")].map((r) => {
      const head = r.querySelector(".u-crow-head")!, tip = r.querySelector(".u-agents-tip .info-tip-btn") as HTMLElement | null, mark = tip?.querySelector("svg") ?? null, nm = r.querySelector(".u-crow-name") as HTMLElement;
      const hr = head.getBoundingClientRect(), tr = tip?.getBoundingClientRect(), mr = mark?.getBoundingClientRect(), nr = nm.getBoundingClientRect(), row = r.getBoundingClientRect();
      return { name: nm.textContent, tip: !!tip, label: tip?.getAttribute("aria-label") ?? null, headH: Math.round(hr.height), rowW: Math.round(row.width),
        // The ⓘ as drawn (a phone's 44 px tap box reaches past it by negative margins, as info-tip.js intends).
        tipInRow: !!mr && mr.right <= row.right + 0.5 && mr.left >= nr.right - 0.5, tapW: tr ? Math.round(tr.width) : 0, tapH: tr ? Math.round(tr.height) : 0 };
    }));
    receipt.pictures.push({ case: c, rows: facts });
    // Twelve logins: Claude's default sign-in, team-a, team-b; Codex alpha, crowd and six more (its shared row has no running
    // agent: hidden); Grok.
    check(`${c.device}-${c.theme}-${c.lang}: every login row has the ⓘ`, facts.length === 12 && facts.every(f => f.tip), facts.map(f => [f.name, f.tip]));
    check(`${c.device}-${c.theme}-${c.lang}: the ⓘ sits after the name, inside the row, the head one line`, facts.every(f => f.tipInRow && f.headH <= 24), facts);
    if (!desk) check(`phone-${c.theme}-${c.lang}: the ⓘ's tap box is 44 px`, facts.every(f => f.tapW >= 44 && f.tapH >= 44), facts.map(f => [f.tapW, f.tapH]));
    await page.screenshot({ path: name("closed"), fullPage: false });
    // Open the team-a row's bubble: a hover on the desktop, a tap on a phone.
    const row = page.locator(".u-crow", { has: page.locator(".u-crow-name", { hasText: /^team-a$/ }) });
    const btn = row.locator(".u-agents-tip .info-tip-btn");
    if (desk) await btn.hover(); else await btn.tap();
    await page.waitForTimeout(300);
    const bubble = row.locator(".info-tip-body");
    const text = await bubble.textContent();
    check(`${c.device}-${c.theme}-${c.lang}: team-a lists Reviewer (paused) and Web dev (running)`, (await bubble.isVisible()) && text!.includes(WORDS[c.lang].title) && text!.includes("Reviewer") && text!.includes("Web dev"), text);
    const inView = await bubble.evaluate((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; });
    check(`${c.device}-${c.theme}-${c.lang}: the bubble is inside the window`, inView);
    // It opens under the row (or over it, near the window's foot), never on the row's own meters and percents.
    const clear = await row.evaluate((r) => { const a = r.getBoundingClientRect(), b = r.querySelector(".info-tip-body")!.getBoundingClientRect(); return b.top >= a.bottom - 0.5 || b.bottom <= a.top + 0.5; });
    check(`${c.device}-${c.theme}-${c.lang}: the bubble leaves its row's figures in view`, clear);
    check(`${c.device}-${c.theme}-${c.lang}: the ⓘ opened no card`, (await page.locator(".u-provider").count()) === 0);
    await page.screenshot({ path: name("open"), fullPage: false });
    {
      // The default sign-in's row (General and the ClassicBot rooms) and an unused one.
      await closeTip();
      const def = page.locator(".u-crow", { has: page.locator(".u-crow-name", { hasText: c.lang === "en" ? /^default$/ : /^預設$/ }) }).first();
      const dbtn = def.locator(".u-agents-tip .info-tip-btn");
      if (desk) await dbtn.hover(); else await dbtn.tap();
      await page.waitForTimeout(300);
      const dtext = await def.locator(".info-tip-body").textContent();
      // The fixture loads no ClassicBot rooms into the fleet (its rooms' accounts are list_instances' rule, unit-tested).
      check(`${c.device}-${c.lang}: the default row lists General (the shared sign-in)`, dtext!.includes("General") && !dtext!.includes("Web dev"), dtext);
      await page.screenshot({ path: name("default-open"), fullPage: false });
    }
    // The crowded login with its row near the window's foot, then near its top, in a shorter window (the list scrolls): the
    // bubble opens (visibly) above the row at the foot and below it at the top, stays in the window, and — when its side
    // is too short — is bounded there with a fade at its foot that goes once it is scrolled to its end; a scroll inside
    // it keeps it open.
    // The crowded login's bubble in the full window: running first, then paused, then stopped, by name in each; the title
    // counts the running of all fifteen.
    {
      await closeTip(); if (desk) await page.mouse.move(1, 1);
      const crowd = page.locator(".u-crow", { has: page.locator(".u-crow-name", { hasText: /^crowd$/ }) }).first();
      await crowd.evaluate((r) => r.scrollIntoView({ block: "center" })); await page.waitForTimeout(250);
      const sbtn = crowd.locator(".u-agents-tip .info-tip-btn");
      if (desk) await sbtn.hover(); else await sbtn.tap();
      await page.waitForTimeout(400);
      const sorted = await crowd.evaluate((row) => { const b = row.querySelector(".info-tip-body") as HTMLElement, r = b.getBoundingClientRect();
        return { shown: !b.hidden && r.height > 0, title: b.querySelector(".u-agents-title")?.textContent ?? "",
          states: [...b.querySelectorAll(".u-agents-state")].map((x) => (x.className.match(/is-(\w+)/) ?? [])[1] ?? ""),
          names: [...b.querySelectorAll(".u-agents-name")].map((x) => x.textContent) }; });
      const ranks = sorted.states.map((st: string) => RANK[st] ?? 9);
      const inOrder = ranks.every((r: number, i: number) => i === 0 || ranks[i - 1] < r || (ranks[i - 1] === r && sorted.names[i - 1]!.localeCompare(sorted.names[i]!) <= 0));
      const running = 15 - PAUSED_CROWD - STOPPED_CROWD;
      check(`${c.device}-${c.theme}-${c.lang}: crowd sorted — running, paused, stopped, by name; title ${running} of 15`,
        sorted.shown && inOrder && sorted.title === (c.lang === "en" ? `Running ${running} / 15` : `執行中 ${running} / 共 15`), sorted);
      await page.screenshot({ path: name("crowd-sorted"), fullPage: false });
    }
    const full = page.viewportSize()!;
    await page.setViewportSize({ width: full.width, height: desk ? 460 : 560 }); await page.waitForTimeout(300);
    for (const edge of ["end", "start"] as const) {
      await closeTip(); if (desk) await page.mouse.move(1, 1);   // the pointer off every ⓘ: the next hover is a new one
      const crowd = page.locator(".u-crow", { has: page.locator(".u-crow-name", { hasText: /^crowd$/ }) }).first();
      await crowd.evaluate((r, block) => r.scrollIntoView({ block }), edge); await page.waitForTimeout(250);
      const cbtn = crowd.locator(".u-agents-tip .info-tip-btn");
      if (desk) await cbtn.hover(); else await cbtn.tap();
      await page.waitForTimeout(400);
      const cb = crowd.locator(".info-tip-body");
      const fit = await crowd.evaluate((row) => {
        const b = row.querySelector(".info-tip-body") as HTMLElement, r = b.getBoundingClientRect(), a = row.getBoundingClientRect();
        const btn = row.querySelector(".info-tip-btn") as HTMLElement;
        return { shown: !b.hidden && r.height > 0, inView: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth,
          side: r.bottom <= a.top + 0.5 ? "above" : r.top >= a.bottom - 0.5 ? "below" : "over", rowTop: Math.round(a.top), rowBottom: Math.round(a.bottom),
          rows: b.querySelectorAll(".u-agents-row").length, more: b.querySelector(".u-agents-more")?.textContent ?? "", capped: b.classList.contains("is-capped"),
          bounded: b.scrollHeight > b.clientHeight + 1, fade: getComputedStyle(b, "::after").display !== "none" && b.classList.contains("is-capped"),
          h: Math.round(r.height), vh: innerHeight, focusVisible: btn.matches(":focus-visible") };
      });
      receipt.pictures.push({ case: c, crowd: edge, fit });
      const nearEdge = edge === "end" ? fit.rowBottom >= fit.vh - 140 : fit.rowTop <= 170;
      check(`${c.device}-${c.theme}-${c.lang}: crowd (${edge}): its row near the window's ${edge === "end" ? "foot" : "top"}`, nearEdge, fit);
      check(`${c.device}-${c.theme}-${c.lang}: crowd (${edge}): the bubble is shown, ${edge === "end" ? "above" : "below"} the row, inside the window`,
        fit.shown && fit.inView && fit.side === (edge === "end" ? "above" : "below"), fit);
      check(`${c.device}-${c.theme}-${c.lang}: crowd (${edge}): twelve names and "3 more"`, fit.rows === 12 && /3/.test(fit.more), fit);
      if (!desk) check(`${c.device}-${c.theme}-${c.lang}: crowd (${edge}): a tap draws no keyboard focus ring`, !fit.focusVisible, fit);
      check(`${c.device}-${c.theme}-${c.lang}: crowd (${edge}): bounded ⇔ the fade cue`, fit.capped === fit.bounded && fit.fade === fit.bounded, fit);
      await page.screenshot({ path: name(`crowd-${edge === "end" ? "bottom" : "top"}-open`), fullPage: false });
      if (fit.bounded) {
        await cb.evaluate((b) => { b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event("scroll")); }); await page.waitForTimeout(300);
        const after = await cb.evaluate((b) => ({ open: !(b as HTMLElement).hidden, scrolled: b.scrollTop > 0, fade: getComputedStyle(b, "::after").display !== "none" }));
        check(`${c.device}-${c.theme}-${c.lang}: crowd (${edge}): scrolls inside and stays open; the fade goes at its end`, after.open && after.scrolled && !after.fade, after);
        await page.screenshot({ path: name(`crowd-${edge === "end" ? "bottom" : "top"}-scrolled`), fullPage: false });
      }
    }
    await page.setViewportSize(full);
    check(`${c.device}-${c.theme}-${c.lang}: no CSP violation`, (await csp()).length === 0, await csp());
    await ctx.close();
  }
} finally {
  writeFileSync(join(OUT, SMOKE, "receipt.json"), JSON.stringify(receipt, null, 2));
  await fx.close();
}
const failed = receipt.checks.filter((c: any) => !c.ok).length;
console.log(`${receipt.checks.length - failed}/${receipt.checks.length} checks`);
process.exit(failed ? 1 : 0);
