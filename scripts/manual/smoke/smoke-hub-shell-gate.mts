// The Hub shell gate (cid-hub-shell-parity; the user: 「agend 排得很好看, agend hub 醜到不行」) — beside the UI gate on the
// Hub pages (smoke-hub-ui-gate.mts: overflow at every width, button heights, tap targets), this one holds the Hub's shell to
// the fleet dashboard's (style guide rule 1), checked in a real headless Chrome on a REAL Hub web listener
// (createHubHttp's handle() behind node:https on 127.0.0.1, the shared S5 fakes of tests/helpers/hub-s3b-rig.ts, a fake
// directory; no fleet runs, no network), the administrator signed in. Per case:
//   - sidebar:  the dashboard's sidebar — a one-line brand ("AgEnD Hub", the Hub's name its tooltip); the nav as side-row
//               rows, each with its icon, one height, one left inset, exactly one marked current (on Settings, its foot row); Search (with its Ctrl K
//               hint on a wide screen) and New chat as side-rows (no bordered pill, no old Hub brand line); the conversation
//               list under its section label, its empty state one line; the foot (Settings, the session row) at the bottom;
//               no row with a count; the session menu opens on the screen (upward); Settings opens the Settings page with
//               Look's theme, language and text size on the screen (M-4221);
//   - pages:    Chats, the shared-agent pointer, Administration and Notices (the old address, now Settings → Notifications) — each page's own cards share one frame; one height per
//               button kind; nothing past the content column or the page; no coloured left edge on a rounded box; the
//               dashboard's page head (PanelHeader) on every page but the chat; the security notices card in the page's
//               column (the cards' own edges), never full-bleed above a chat;
//   - Hub-only: the page asks the Hub for nothing but /hub/v1/*, /assets/*, its own /ui/js modules and its pages;
//   - no page error, no CSP report.
// The Notices page needs a Hub that offers its security notices: the rig composes none, so the session's capability mark and
// the notices are answered in the browser (page.route), including on the combined rooms stream. The page itself is the product's.
// GATE=ci (the CI job): desk light en + phone dark zh-TW. GATE=full (local): desk/phone × light/dark × en/zh-TW.
// Pictures of every page land in OUT/smoke-hub-shell-gate (a failing CI run uploads them).
//   PW_DIR=<dir with playwright-core> (or node_modules) REPO=<checkout> OUT=<dir> [GATE=ci|full] [CHROME=<chrome binary>] \
//   FONTCONFIG_FILE=/etc/fonts/fonts.conf npx tsx scripts/manual/smoke/smoke-hub-shell-gate.mts
import { createRequire } from "node:module";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { caseName, matrix, shotPath, VIEWPORTS, type MatrixCase } from "../smoke-fixture/index.mts";
import { listenLoopback } from "../smoke-fixture/listen-loopback.mts";

const SMOKE = "smoke-hub-shell-gate";
const REPO = process.env.REPO ?? process.cwd();
const PW = process.env.PW_DIR ?? REPO;
const GATE = process.env.GATE === "full" ? "full" : "ci";
const OUT = join(process.env.OUT ?? "/tmp/smoke-out", SMOKE);
mkdirSync(OUT, { recursive: true });
const CASES: MatrixCase[] = process.env.CASES ? matrix(process.env.CASES) : GATE === "full" ? matrix("full") : matrix("desk-light-en,phone-dark-zh-TW");
const r: Record<string, unknown> = { gate: GATE };
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => { r[name] = ok ? "PASS" : { FAIL: detail ?? true }; if (!ok) fail.push(name); };
const { s3bRig } = await import(REPO + "/tests/helpers/hub-s3b-rig.ts");
const { provisionHubIdentity } = await import(REPO + "/src/hub/tls.ts");
// What the Hub's own listener serves under /ui/js (the authority — the page may ask for nothing else there).
const { HUB_UI_MODULES } = await import(REPO + "/src/hub/http/compose.ts") as { HUB_UI_MODULES: readonly string[] };
/** M-3092: whether this Hub offers rooms (its session lists rooms-v1): the sidebar then adds 「新房間」. */
let roomsOffered = false;
const allowed = (path: string) => {
  if (/^\/(hub\/v1\/|assets\/|ui\/hub|favicon)/.test(path)) return true;
  const m = /^\/ui\/js\/(?:v-[0-9a-f]{12}\/)?([^/]+)$/.exec(path);
  return !!m && HUB_UI_MODULES.includes(m[1]!);
};
async function startListener() {
  const server = createServer();
  const keys = mkdtempSync(join(OUT, "keys-")); chmodSync(keys, 0o700);
  let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
  try {
    const port = await listenLoopback(server), origin = `https://127.0.0.1:${port}`;
    // Keep port 0's reservation through certificate provisioning and Hub composition.
    await provisionHubIdentity({ home: keys, memberOrigin: origin });
    server.setSecureContext({ key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) });
    rig = await s3bRig({ webOrigin: origin });
    const http = rig.http;
    server.on("request", (req, res) => { if (!http.handle(req, res)) { res.writeHead(404, { "Content-Type": "text/plain" }); res.end("not found"); } });
    console.log(`Hub shell gate listener: ${origin}`);
    return { server, origin, keys, rig };
  } catch (error) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await rig?.close(); rmSync(keys, { recursive: true, force: true });
    throw error;
  }
}
const { server, origin, keys, rig } = await startListener();
const http = rig.http;
// The world: olivia's fleet publishes two agents (the administrator sees them in Administration).
const olivia = rig.addPerson("olivia", "Olivia Chen");
const fleetId = randomUUID(), link = rig.link(fleetId, olivia);
const exposure = (id: string, name: string) => ({ id, fleetId, owner: olivia, displayName: name, revision: 1, state: "published", dataViewId: "agent", allowedTools: [], policyDigest: "b".repeat(64) });
await http.receive(rig.frame("exposure.snapshot", { revision: 1, exposures: [exposure(randomUUID(), "Sales numbers"), exposure(randomUUID(), "Design guide")] }, link) as never, link);
// One retained security notice for the Notices page (the DTO the Hub's notice stream sends).
const NOTICE = { id: randomUUID(), label: "Olivia's laptop", at: Date.now() - 3_600_000, fleetId, generation: 1, revoked: false };

/** The sidebar as drawn (the drawer open on a phone). */
const SIDEBAR = `(() => {
  const sb = document.querySelector("#sidebar");
  if (!sb) return { missing: true };
  const vis = (el) => { const s = getComputedStyle(el), b = el.getBoundingClientRect(); return s.visibility !== "hidden" && s.display !== "none" && b.width > 0 && b.height > 0; };
  const brand = sb.querySelector(".side-head .brand");
  const bs = brand && getComputedStyle(brand);
  const rows = [...sb.querySelectorAll(".side-nav > .side-row")].filter(vis).map((el) => {
    const b = el.getBoundingClientRect(), icon = el.querySelector("svg.icon"), ib = icon && icon.getBoundingClientRect();
    return { text: (el.querySelector(".grow")?.textContent || "").trim(), h: Math.round(b.height), iconX: ib ? Math.round(ib.left - b.left) : null,
      current: el.matches(".active"), count: !!el.querySelector(".nav-count"), kbd: (el.querySelector("kbd")?.textContent || "").trim(), cls: el.className };
  });
  const foot = sb.querySelector(".side-foot"), fb = foot && foot.getBoundingClientRect();
  const footRows = foot ? [...foot.querySelectorAll(".side-row")].filter(vis).map((el) => Math.round(el.getBoundingClientRect().height)) : [];
  const label = sb.querySelector(".hub-side-rooms .inst-head .side-label");
  const empty = sb.querySelector(".hub-side-rooms .side-empty");
  const lines = (el) => { const rg = document.createRange(); rg.selectNodeContents(el); return new Set([...rg.getClientRects()].filter((x) => x.width > 0).map((x) => Math.round(x.top))).size; };
  return {
    brand: brand ? { text: brand.textContent.trim(), title: brand.getAttribute("title"), lines: lines(brand), weight: bs.fontWeight,
      name: (sb.querySelector(".side-head .side-brand-name")?.textContent || "").trim() || null } : null,
    // M-3190 (Argon): 新聊天 / 新房間 head the conversation list (S-296: 聊天, one verb for chatting with agents).
    listNew: [...sb.querySelectorAll(
      ".hub-side-rooms > .side-section > .hub-list-actions > .side-new, .hub-side-rooms > .side-section > .side-new",
    )].filter(vis).map((el) => ({ text: (el.querySelector(".grow")?.textContent || "").trim(), cls: el.className })),
    rows, foot: fb ? { bottomGap: Math.round(sb.getBoundingClientRect().bottom - fb.bottom), rows: footRows, settings: !!foot.querySelector("a.hub-settings-row"), settingsCurrent: !!foot.querySelector("a.hub-settings-row.active"), session: !!foot.querySelector(".hub-session-row") } : null,
    label: label ? label.textContent.trim() : null, empty: empty ? { text: empty.textContent.trim(), lines: lines(empty) } : null,
    legacy: [...sb.querySelectorAll(".hub-new, .hub-brand-name, .empty-hint, .hub-list-empty")].filter(vis).map((el) => el.className),
  };
})()`;

/** The page as drawn: its head, overflow, its cards' frames, its buttons, left accents (as the Settings gate measures). */
const PAGE = `(() => {
  const panel = document.querySelector("main .p-hub") || document.querySelector(".p-hub");
  const body = panel && panel.querySelector(".panel-body");
  if (!body) return { missing: true };
  const cb = body.getBoundingClientRect();
  const vis = (el) => { const s = getComputedStyle(el), b = el.getBoundingClientRect(); return s.visibility !== "hidden" && s.display !== "none" && b.width > 0 && b.height > 0 && !el.closest("[hidden]"); };
  const name = (el) => el.tagName.toLowerCase() + (el.id ? "#" + el.id : "") + (typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/).slice(0, 2).join(".") : "");
  const path = (el) => { const p = []; for (let e = el; e && e !== body && p.length < 3; e = e.parentElement) p.unshift(name(e)); return p.join(" > "); };
  const over = [];
  for (const el of body.querySelectorAll("*")) {
    if (!vis(el)) continue;
    const b = el.getBoundingClientRect();
    let clipped = false;
    for (let a = el.parentElement; a && a !== body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o !== "visible") { clipped = a.getBoundingClientRect().right <= cb.right + 1; break; } }
    if (!clipped && b.right > cb.right + 1) over.push(path(el) + " +" + Math.round(b.right - cb.right));
  }
  const inBox = (el) => !!el.parentElement.closest("details, dialog");
  const cards = [...body.querySelectorAll(".card")].filter((el) => vis(el) && !inBox(el))
    .map((el) => { const s = getComputedStyle(el); return { el: path(el), frame: [s.paddingTop, s.paddingRight, s.paddingBottom, s.paddingLeft, s.borderTopWidth, s.borderTopStyle, s.borderTopLeftRadius].join(" ") }; });
  const kinds = {};
  for (const el of body.querySelectorAll("button, a.btn")) {
    if (!vis(el) || el.closest("nav, [role=tablist], .s-row, dialog, .hub-composer")) continue;
    const cls = String(el.className || "").split(/\\s+/).filter((c) => /^(btn|icon-btn)/.test(c)).sort().join(".");
    if (!cls) continue;
    const h = Math.round(el.getBoundingClientRect().height);
    const row = el.parentElement, peers = row ? [...row.querySelectorAll(":scope > select, :scope > input, :scope > label select, :scope > label input")] : [];
    if (peers.some((f) => vis(f) && Math.abs(Math.round(f.getBoundingClientRect().height) - h) <= 1)) continue;
    (kinds[cls] ||= {})[h] = (el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 24);
  }
  const painted = (c) => { if (!c || c === "transparent") return false; let m = /\\/\\s*([\\d.]+)(%?)\\s*\\)$/.exec(c); if (!m && c.startsWith("rgba(")) m = /,\\s*([\\d.]+)(%?)\\s*\\)$/.exec(c); return !m || parseFloat(m[1]) / (m[2] ? 100 : 1) > 0; };
  const accents = [];
  for (const el of body.querySelectorAll("*")) {
    if (!vis(el)) continue;
    const s = getComputedStyle(el), lw = parseFloat(s.borderLeftWidth) || 0;
    if (lw < 2 || s.borderLeftStyle === "none" || !painted(s.borderLeftColor)) continue;
    const edge = lw > (parseFloat(s.borderTopWidth) || 0) || s.borderLeftColor !== s.borderTopColor;
    const round = (parseFloat(s.borderTopLeftRadius) || 0) > 0 || (parseFloat(s.borderBottomLeftRadius) || 0) > 0;
    if (edge && round) accents.push(path(el) + " " + s.borderLeftWidth + " r" + s.borderTopLeftRadius);
  }
  // The security notices card: in the page's column (the cards' own edges) on a page; inset from the edges above a chat.
  const align = [];
  for (const n of body.querySelectorAll(".hub-security-notices")) {
    if (!vis(n)) continue;
    const nb = n.getBoundingClientRect();
    const col = [...body.querySelectorAll(":scope > .col")].find((c) => !c.contains(n) && vis(c));
    if (col) { const s = getComputedStyle(col), b = col.getBoundingClientRect(), l = b.left + parseFloat(s.paddingLeft), r = b.right - parseFloat(s.paddingRight);
      if (Math.abs(nb.left - l) > 1 || Math.abs(nb.right - r) > 1) align.push("off the column " + [Math.round(nb.left - l), Math.round(nb.right - r)]); }
    else if (nb.left < cb.left + 8 || nb.right > cb.right - 8) align.push("full-bleed " + [Math.round(nb.left - cb.left), Math.round(cb.right - nb.right)]);
  }
  const head = panel.querySelector(":scope > header.panel-head h1");
  const hb = panel.querySelector(":scope > header.panel-head")?.getBoundingClientRect();
  // cid-hub-ux-fixes (Argon's review): one title per page (the header's, not again as the page's own heading); the notices
  // never above the header; the page body is the only gutter (no column padding on top of it).
  const again = [...panel.querySelectorAll(".s-page-head h2")].filter((x) => vis(x) && head && x.textContent.trim() === head.textContent.trim()).map((x) => x.textContent.trim());
  const notices = [...document.querySelectorAll(".hub-security-notices")].filter(vis).map((n) => ({ above: !hb || n.getBoundingClientRect().top < hb.bottom - 1 }));
  const col = body.querySelector(":scope > .col");
  const gutter = col ? { left: Math.round(col.getBoundingClientRect().left - cb.left), padLeft: parseFloat(getComputedStyle(col).paddingLeft) || 0, bodyPad: parseFloat(getComputedStyle(body).paddingLeft) || 0 } : null;
  // A phone's chats home draws the sidebar's own roster, not the pre-parity list (Argon #9).
  const oldList = [...document.querySelectorAll(".hub-home-list .hub-nav, .hub-home-list .hub-new, .hub-home-list .hub-search, .hub-home-list .hub-list-empty")].filter(vis).map((x) => x.className);
  return { align, again, notices, gutter, oldList, title: document.title, head: head ? head.textContent.trim() : null, over: over.slice(0, 8), overCount: over.length, cards, kinds, accents: accents.slice(0, 8),
    pageX: document.documentElement.scrollWidth - innerWidth };
})()`;

const pw = createRequire(PW + "/")("playwright-core");
const browser = await pw.chromium.launch({ headless: true, ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}), args: ["--no-sandbox"] });
const started = Date.now();
const PAGES = [
  { key: "chats", path: "/ui/hub", current: { en: "Chats", "zh-TW": "聊天" }, head: false },
  { key: "pointer", path: "/ui/hub/exposures", current: { en: "My agents", "zh-TW": "我的 Agent" }, head: true },
  { key: "admin", path: "/ui/hub/admin", current: { en: "Administration", "zh-TW": "管理" }, head: true },
  // M-4221: Notices are Settings → Notifications; the old address leads there (redirect), the page is named Settings.
  { key: "notices", path: "/ui/hub?view=notices", current: { en: "Settings", "zh-TW": "設定" }, head: true },
] as const;
try {
  for (const c of CASES) {
    const cn = caseName(c), phone = c.device === "phone", teamLead = c.theme === "light";
    let teamPerson = "";
    const ctx = await browser.newContext({ viewport: VIEWPORTS[c.device], colorScheme: c.theme, locale: c.lang === "zh-TW" ? "zh-TW" : "en-US", ignoreHTTPSErrors: true,
      isMobile: phone, hasTouch: phone, deviceScaleFactor: Number(process.env.PW_DPR ?? 1) });
    await ctx.addInitScript({ content: `try { localStorage.setItem("agend_lang", ${JSON.stringify(c.lang)}); localStorage.setItem("agend_tour_done", "1"); } catch {}
      window.__csp = []; document.addEventListener("securitypolicyviolation", e => window.__csp.push(e.violatedDirective + " " + (e.blockedURI || "")));` });
    // The Hub offers its security notices (the rig composes no notice routes): the session's mark and one retained notice.
    await ctx.route(/\/hub\/v1\/(?:session|bootstrap)(?:\?.*)?$/, async (route: any) => {
      if (route.request().method() !== "GET") return route.continue();
      const res = await route.fetch(); const json = await res.json().catch(() => null);
      const isBootstrap = new URL(route.request().url()).pathname === "/hub/v1/bootstrap";
      const s = isBootstrap ? json?.session : json;
      if (s && s.signedIn) {
        s.features = [...new Set([...(s.features ?? []), "quick-pairing-v1", "teams-v1"])];
        teamPerson = `${s.person?.realm}/${s.person?.objectId}`;
        roomsOffered = (s.features ?? []).includes("rooms-v1");
      }
      await route.fulfill({ response: res, json });
    });
    // Team service is not mounted in this shell rig: light cases lead one team, dark cases lead none.
    // T2 exposes the team directory to both; lead authority still controls roster mutation.
    await ctx.route(/\/hub\/v1\/teams$/, (route: any) => route.fulfill({ status: 200, json: { teams: [{ id: "shell-team", name: "Research", departmentName: "Engineering", lead: teamLead ? teamPerson : "corp/other", members: [teamPerson], canManage: true, isLead: teamLead }] } }));
    const noticeStreams: string[] = [];
    // rooms-v1 moves notices onto the tab's one rooms stream. Match its version query as well as the older notices URL;
    // otherwise the real rooms stream opens with no composed notice service and this fixture's notice never arrives.
    await ctx.route(/\/hub\/v1\/(?:rooms|notices)\/events(?:\?.*)?$/, (route: any) => {
      const url = new URL(route.request().url()); noticeStreams.push(url.pathname + url.search);
      return route.fulfill({ status: 200, headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
        body: `event: notices\ndata: ${JSON.stringify({ notices: [NOTICE] })}\n\n` });
    });
    await ctx.route(/\/hub\/v1\/notices(\/[^/]+\/ack)?(?:\?.*)?$/, (route: any) => route.fulfill({ status: 200, json: route.request().method() === "GET" ? { notices: [NOTICE] } : {} }));
    const page = await ctx.newPage();
    const errs: string[] = [], foreign: string[] = [];
    page.on("pageerror", (e: any) => errs.push(String(e).slice(0, 200)));
    page.on("request", (q: any) => { const u = new URL(q.url()); if (u.origin === origin && !allowed(u.pathname)) foreign.push(u.pathname); });
    await page.goto(origin + "/ui/hub");
    await page.waitForSelector("#hubLogin", { timeout: 15000 });
    await page.fill("#hubLogin", "admin"); await page.fill("#hubPassword", "pw-admin");
    await page.click(".hub-signin button[type=submit]");
    await page.waitForSelector("#sidebar .side-foot", { timeout: 15000, state: "attached" });
    for (const p of PAGES) {
      const tag = `${cn}:${p.key}`;
      await page.goto(origin + p.path);
      await page.waitForSelector("#sidebar .side-foot", { timeout: 15000, state: "attached" });
      // A page that never draws (an older build has no Notices page) fails here and the run goes on — one run, every verdict.
      const ready = await page.waitForSelector(p.key === "notices" ? ".p-hub-settings .hub-security-notices" : ".p-hub .panel-body", { timeout: 15000 }).then(() => true, () => false);
      await page.waitForTimeout(900);
      if (!ready) { await page.screenshot({ path: shotPath(SMOKE, cn, p.key) }); check(`${tag}:drawn`, false, "the page never drew"); continue; }
      if (p.key === "notices") check(`${tag}:redirect`, await page.evaluate("location.search") === "?view=settings&section=notifications", await page.evaluate("location.search"));
      if (p.key === "notices") check(`${tag}:notice-record`, await page.locator(`[data-pairing-notice="${NOTICE.id}"]`).count() === 1,
        "the retained notice must render, not just an empty or retry card");
      const drawn = await page.evaluate(PAGE) as any;
      await page.screenshot({ path: shotPath(SMOKE, cn, p.key) });
      if (drawn.missing) { check(`${tag}:drawn`, false, "no Hub page body"); continue; }
      check(`${tag}:head`, p.head ? drawn.head === p.current[c.lang] : true, { head: drawn.head });
      const frames = [...new Set((drawn.cards as any[]).map((x) => x.frame))];
      check(`${tag}:frame`, frames.length <= 1, drawn.cards);
      const mixed = Object.entries(drawn.kinds as Record<string, Record<string, string>>).filter(([, hs]) => Object.keys(hs).length > 1);
      check(`${tag}:buttons`, mixed.length === 0, mixed);
      check(`${tag}:overflow`, drawn.overCount === 0 && drawn.pageX <= 0, { over: drawn.over, pageX: drawn.pageX });
      check(`${tag}:left-accent`, drawn.accents.length === 0, drawn.accents);
      check(`${tag}:notice-in-column`, drawn.align.length === 0, drawn.align);
      // Argon #7 / #17 / #1 / #5 / #11, held mechanically:
      check(`${tag}:one-title`, drawn.again.length === 0, drawn.again);
      check(`${tag}:tab-title`, drawn.title === `${p.current[c.lang]} · AgEnD`, drawn.title);
      check(`${tag}:notices-place`, p.key === "notices" ? drawn.notices.length >= 1 && drawn.notices.every((n: any) => !n.above) : drawn.notices.length === 0, drawn.notices);
      check(`${tag}:home-roster`, drawn.oldList.length === 0, drawn.oldList);
      check(`${tag}:one-gutter`, !drawn.gutter || (drawn.gutter.padLeft === 0 && (!phone || drawn.gutter.left === drawn.gutter.bodyPad)), drawn.gutter);
      // M-4221: a Settings section on a phone has ← back to the section list where the ☰ is (the Fleet's Settings too): back first.
      if (phone && await page.locator("a#sbOpen.sb-back").count()) { await page.click("#sbOpen"); await page.waitForSelector('.p-hub-settings[data-view="index"]', { timeout: 15000 }); }
      if (phone) { await page.click("#sbOpen"); await page.waitForTimeout(600); await page.screenshot({ path: shotPath(SMOKE, cn, `${p.key}-drawer`) }); }
      const sb = await page.evaluate(SIDEBAR) as any;
      if (sb.missing) { check(`${tag}:sidebar`, false, "no #sidebar"); continue; }
      // M-3092: a Hub with rooms adds 「新房間」 for someone who may open rooms (the administrator, by default).
      // M-3190 (Argon): the primary rows only; 新聊天 (and 「新房間」 for someone who may open rooms — M-3092) head the conversation list.
      // M-4221: Notices and Invitations moved to the Settings page (the foot's Settings row); the nav keeps navigation.
      const want = c.lang === "zh-TW" ? ["聊天", "我的 Agent", "團隊", "管理", "搜尋"] : ["Chats", "My agents", "Teams", "Administration", "Search"];
      const wantNew = [c.lang === "zh-TW" ? "新聊天" : "New chat", ...(roomsOffered ? [c.lang === "zh-TW" ? "新房間" : "New room"] : [])];
      const rows = sb.rows as any[];
      check(`${tag}:sidebar:brand`, !!sb.brand && sb.brand.text === "AgEnD Hub" && sb.brand.title === null && sb.brand.lines === 1 && sb.brand.name === "Team Hub", sb.brand);   // M-3190: the name under it
      check(`${tag}:sidebar:rows`, JSON.stringify(rows.map((x) => x.text)) === JSON.stringify(want), rows.map((x) => x.text));
      check(`${tag}:sidebar:row-shape`, new Set(rows.map((x) => x.h)).size === 1 && new Set(rows.map((x) => x.iconX)).size === 1 && rows.every((x) => x.iconX !== null), rows.map((x) => [x.text, x.h, x.iconX]));
      check(`${tag}:sidebar:current`, rows.filter((x) => x.current).map((x) => x.text).join() === (p.key === "notices" ? "" : p.current[c.lang]) && sb.foot?.settingsCurrent === (p.key === "notices"),
        { rows: rows.filter((x) => x.current).map((x) => x.text), settings: sb.foot?.settingsCurrent });
      check(`${tag}:sidebar:notices-no-count`, rows.every((x) => !x.count), rows.filter((x) => x.count).map((x) => x.text));
      const search = rows[want.length - 1];   // the last primary row
      check(`${tag}:sidebar:search`, /side-search/.test(search?.cls ?? "") && (phone || /K$/.test(search?.kbd ?? "")), search);
      check(`${tag}:sidebar:new`, JSON.stringify(sb.listNew.map((x: any) => x.text)) === JSON.stringify(wantNew) && sb.listNew.every((x: any) => /side-new/.test(x.cls)) && sb.legacy.length === 0, { listNew: sb.listNew, legacy: sb.legacy });
      // No chat yet: one line in the list — except on the chats' home, where the page itself says it (Argon #19).
      check(`${tag}:sidebar:list`, sb.label === (c.lang === "zh-TW" ? "聊天" : "Chats") && (p.key === "chats" ? !sb.empty : !!sb.empty && sb.empty.lines === 1), { label: sb.label, empty: sb.empty });
      if (p.key === "chats") try {   // the session menu, opened: every item shown — inside the screen and topmost at its centre
        await page.click("#sidebar .hub-session-row button", { timeout: 5000 }); await page.waitForTimeout(300);
        // …and inside the sidebar (a phone's drawer: Argon #3 — the menu ran 68 px past its edge).
        const menu = await page.evaluate(`(() => { const sbr = document.querySelector("#sidebar").getBoundingClientRect();
          return [...document.querySelectorAll("#sidebar .hub-session-row [role=menuitem]")].map((x) => { const b = x.getBoundingClientRect();
          return { t: x.textContent.trim(), shown: b.height > 0 && b.top >= 0 && b.bottom <= innerHeight && b.left >= sbr.left - 1 && b.right <= sbr.right + 1
            && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest("[role=menuitem]") === x }; }); })()`) as { t: string; shown: boolean }[];
        await page.screenshot({ path: shotPath(SMOKE, cn, "session-menu") });
        await page.keyboard.press("Escape"); await page.waitForTimeout(200);
        // The person (name and sign-in name), then Sign out — the nav's rows aren't repeated (Argon #10).
        check(`${tag}:sidebar:session-menu`, menu.length === 2 && menu[0]!.t.includes("(admin)") && menu.every((m) => m.shown), menu);
        // M-4221: Settings opens the Settings page: on a desk Look beside the section list; on a phone the list, then Look.
        await page.click("#sidebar a.hub-settings-row", { timeout: 5000 });
        await page.waitForSelector(".p-hub-settings .s-nav", { timeout: 15000 });
        if (phone) { await page.click('.p-hub-settings [data-hub-settings="look"]', { timeout: 5000 }); }
        await page.waitForSelector(".p-hub-settings #pref-theme", { timeout: 15000 }); await page.waitForTimeout(300);
        const prefs = await page.evaluate(`["#pref-theme", "#pref-lang", "#hub-pref-text-size"].map((id) => { const x = document.querySelector(".p-hub-settings " + id); if (!x) return false; x.scrollIntoView({ block: "center" }); const b = x.getBoundingClientRect();
          return b.height > 0 && b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === x; })`) as boolean[];
        await page.screenshot({ path: shotPath(SMOKE, cn, "settings-look") });
        check(`${tag}:settings-look`, prefs.length === 3 && prefs.every(Boolean), prefs);
      } catch (e) { check(`${tag}:sidebar:menus`, false, String(e).slice(0, 200)); }
      check(`${tag}:sidebar:foot`, !!sb.foot && sb.foot.settings && sb.foot.session && sb.foot.bottomGap <= 2 && sb.foot.rows.every((h: number) => h === rows[0]?.h), sb.foot);
    }
    // Signed out (Argon #2): the sign-in page alone — no "Signed in" row and no failed list beside it.
    try {
      await page.goto(origin + "/ui/hub"); await page.waitForSelector("#sidebar .hub-session-row button", { timeout: 15000, state: "attached" });
      if (phone) { await page.click("#sbOpen"); await page.waitForTimeout(500); }
      await page.click("#sidebar .hub-session-row button"); await page.waitForTimeout(300);
      await page.click("#sidebar .hub-session-row [role=menuitem]:last-child"); await page.waitForSelector("#hubLogin", { timeout: 15000 });
      await page.waitForTimeout(800);
      const out = await page.evaluate(`(() => { const sb = document.querySelector("#sidebar"); const vis = (el) => { const s = getComputedStyle(el), b = el.getBoundingClientRect(); return s.visibility !== "hidden" && s.display !== "none" && b.width > 0 && b.height > 0; };
        return { session: !!sb && [...sb.querySelectorAll(".hub-session-row, .dot.ok")].some(vis), failed: [...document.querySelectorAll(".error-state")].some(vis), signin: !!document.querySelector("#hubLogin") }; })()`) as any;
      await page.screenshot({ path: shotPath(SMOKE, cn, "signed-out") });
      check(`${cn}:signed-out`, out.signin && !out.session && !out.failed, out);
    } catch (e) { check(`${cn}:signed-out`, false, String(e).slice(0, 200)); }
    check(`${cn}:notice-stream`, noticeStreams.length > 0 && noticeStreams.every(path => path === "/hub/v1/rooms/events?notices=2&postUnread=1&build=1"), noticeStreams);
    const csp = await page.evaluate("window.__csp || []") as string[];
    check(`${cn}:hub-only`, foreign.length === 0, foreign);
    check(`${cn}:no-errors`, errs.length === 0 && csp.length === 0, { errs, csp });
    await ctx.close();
  }
} catch (e) {
  fail.push("error"); r.error = String((e as Error).stack ?? e).slice(0, 1500);
} finally {
  r.seconds = Math.round((Date.now() - started) / 1000);
  writeFileSync(join(OUT, "result.json"), JSON.stringify(r, null, 1));
  for (const f of fail.slice(0, 30)) console.log(`FAIL ${f}: ${JSON.stringify((r[f] as any)?.FAIL ?? r.error ?? "").slice(0, 600)}`);
  console.log(fail.length ? `Hub shell gate FAILED (${fail.length}) in ${r.seconds}s — pictures and result.json in ${OUT}` : `Hub shell gate passed in ${r.seconds}s (${Object.keys(r).length - 2} checks)`);
  await browser.close(); await new Promise<void>(resolve => server.close(() => resolve())); await rig.close?.(); rmSync(keys, { recursive: true, force: true });
  process.exit(fail.length ? 1 : 0);
}
