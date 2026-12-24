// M-5467 (Lumen, at 1100 px): the agent's tabs covered the edge of the chat header's last chip. In a real headless Chrome on the shared fixture (scratch
// home, loopback only, made-up agents), an agent's chat at every 8th width from 1024 to 1440, in both languages, with a short and a long name, with
// normal and large text, and with the usage panel closed and open: no two visible parts of the header overlap, none runs past its edge, the name keeps a
// few letters, and the sub-topic chip is whole. Run it on the base too: it must fail there.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/smoke/smoke-m5467-header-fit.mts
import { bootFixture, matrix, caseName, shotPath } from "../smoke-fixture/index.mts";
import { publicRoster } from "../smoke-fixture/public-roster.mts";
const SMOKE = "smoke-m5467-header-fit", WIDTHS = Array.from({ length: 53 }, (_, i) => 1024 + 8 * i), roster = publicRoster(4), bad: string[] = []; let looked = 0;
(roster[1] as any).displayName = "Docs"; (roster[2] as any).displayName = "Documentation and release notes"; const fx = await bootFixture({ port: 0, roster, instances: 4, classic: false }), at = () => new Date().toISOString();
for (const i of [1, 2]) Object.assign(fx.fm.fleetConfig.instances[roster[i]!.name], { effort: "high", backend: "claude-code", model: "claude-opus-5-6[1m]" });
const { setUsageFetcherForTests } = await import(process.env.REPO + "/src/usage/usage-api.ts");
setUsageFetcherForTests(async () => ({ fetchedAt: at(), refreshing: false, providers: [{ id: "claude:login1", name: "Claude (login1)", profile: "login1", backend: "claude-code", status: "ok", metrics: [{ type: "percent", label: "Weekly", used: 30 }], read: { source: "service", requestedAt: at(), serviceAt: at(), recordedAt: at() } }] }) as any); fx.fm.getActiveUsageProviderIds = () => null;
const LOOK = `(() => { const head = document.querySelector(".p-chat > .panel-head"), sub = head.querySelector(".panel-sub"), clip = sub.getBoundingClientRect(), parts = [], bad = [];
  const add = (what, e, c) => { if (!e) return; const r = e.getBoundingClientRect(); if (!r.width || !r.height) return; const l = c ? Math.max(r.left, c.left) : r.left, x = c ? Math.min(r.right, c.right) : r.right; if (x - l > 0.5) parts.push({ what, l, r: x }); };
  add("name", head.querySelector("h1")); for (const k of sub.children) add(k.className.split(" ").at(-1) || k.tagName, k, clip); add("tabs", head.querySelector(".inst-switch")); add("tools", head.querySelector(".panel-actions"));
  const h = head.getBoundingClientRect(); parts.forEach((a, i) => { if (a.r > h.right + 0.5 || a.l < h.left - 0.5) bad.push(a.what + " past the edge"); for (const b of parts.slice(i + 1)) { const x = Math.min(a.r, b.r) - Math.max(a.l, b.l); if (x > 0.5) bad.push(a.what + " under " + b.what + " by " + x.toFixed(1)); } });
  const chip = head.querySelector(".sub-topic-hd"), c = chip?.getBoundingClientRect(); if (!c?.width) bad.push("no sub-topic chip"); else if (c.right > clip.right + 0.5) bad.push("the sub-topic chip is cut by " + (c.right - clip.right).toFixed(1));
  const name = head.querySelector("h1").getBoundingClientRect().width; if (name < 34) bad.push("the name is " + Math.round(name) + " px"); return { bad, name: Math.round(name), order: parts.map((p) => p.what + " " + Math.round(p.l) + "-" + Math.round(p.r)) }; })()`;
for (const c of matrix("desk-light-zh-TW,desk-dark-en")) for (const [who, i] of [["short", 1], ["long", 2]] as const) for (const size of ["m", "l"]) for (const open of [false, true]) {
  const key = `${caseName(c)}-${who}-name-text-${size}-${open ? "panel-open" : "panel-closed"}`, { ctx, page, csp } = await fx.page(c, { path: `/ui/chat/${roster[i]!.name}`, storage: { agend_usage_rail: open ? "1" : "0", agend_text_size: size } }), errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  try {
    await page.setViewportSize({ width: 1440, height: 800 }); await page.locator(".p-chat > .panel-head .sub-topic-hd").waitFor({ state: "attached" }); await page.waitForTimeout(300); const seen: string[] = []; let least = 1e9;
    for (const w of WIDTHS) {
      await page.setViewportSize({ width: w, height: 800 }); await page.waitForTimeout(60); const m: any = await page.evaluate(LOOK); looked++; least = Math.min(least, m.name); if (m.bad.length) seen.push(`${w}: ${m.bad.join(", ")}`);
      if (size === "m" && [1024, 1104, 1200, 1400].includes(w)) await page.screenshot({ path: shotPath(SMOKE, c, `${who}-${open ? "open" : "closed"}-${w}`), clip: { x: 0, y: 0, width: w, height: 120 } });
      if (w === 1104) console.log("    ", key, "1104:", m.order.join(" | "));
    }
    const said = [...errors, ...(await csp())]; if (said.length) seen.push(said.join(" | ")); console.log(seen.length ? "FAIL" : "ok  ", key, seen.length ? `${seen.length} of ${WIDTHS.length} widths; first: ${seen.slice(0, 3).join("; ")}; last: ${seen.at(-1)}` : `${WIDTHS.length} widths, the name at least ${least} px`); if (seen.length) bad.push(key);
  } catch (e) { bad.push(key); console.log("BROKE", key, String(e).split("\n").slice(0, 2).join(" | ")); }
  await ctx.close();
}
console.log(bad.length ? `FAILED ${bad.length} of 16 cases, ${looked} looks` : `all ok, 16 cases, ${looked} looks`); await fx.close(); process.exit(bad.length ? 1 : 0);
