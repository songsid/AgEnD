/**
 * S-327 PR B real-app captures (owned web fixture; no Fleet/CLI starts, accounts, npm or external services): Settings →
 * Advanced → Version and update → Go back, through the REAL routes (GET /ui/update, GET/POST /ui/update/go-back) and the
 * real FleetManager behind them. What a capture can't have here is stubbed: the offer (a real one needs a committed
 * update's journal and snapshot) is added to GET /ui/update's answer, the changes come from a stubbed webGoBackChanges,
 * and the start writes the fleet's real web receipt ("preparing", goBack) without launching anything.
 *   1 the row · 2 the confirm, the fold open · 3 the confirm, nothing changed · 4 the progress line (Going back to v…)
 * Desk light en and phone dark zh-TW.
 *   CHROME=<chromium> PW_DIR=<playwright-core> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/goback-button-s327/capture.mts
 */
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, caseName, matrix, mounted } from "../smoke-fixture/index.mts";

const OUT = process.env.OUT!, REPO = process.env.REPO!;
mkdirSync(OUT, { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-C", REPO, "-c", "gc.auto=0", ...a], { encoding: "utf8" }).trim();
const receipt: any = { sourceHead: git("rev-parse", "HEAD"), dirty: git("status", "--porcelain", "--", "src").split("\n").filter(Boolean), checks: [], pictures: [] };
const check = (name: string, ok: unknown, detail?: unknown) => { receipt.checks.push({ name, ok: !!ok, ...(ok ? {} : { detail }) }); console.log(`${ok ? "PASS" : "FAIL"} ${name}${ok ? "" : ` ${JSON.stringify(detail)}`}`); };
const shot = async (page: any, name: string) => {
  await page.waitForTimeout(400);
  const path = `s327-${name}.png`;
  const leaks = await page.evaluate(`(() => { const t = document.body.innerText; const y = [...document.querySelectorAll(".s-yaml")].map((e) => e.innerText).join("\\n"); return [...t.matchAll(/\\/tmp\\/[^\\s]*/g)].map((m) => m[0]).filter((x) => !y.includes(x)); })()`) as string[];
  check(`${name}: no host path outside the masked fleet.yaml`, leaks.length === 0, leaks);
  // The fleet.yaml preview shows the fixture's temporary folder: hidden in every frame (a mask would paint over a dialog).
  // (CSSOM, not a <style> tag: the page's CSP refuses inline style elements.)
  await page.evaluate(`document.querySelectorAll(".s-yaml").forEach((e) => e.style.setProperty("visibility", "hidden", "important"))`);
  await page.screenshot({ path: join(OUT, path) });
  receipt.pictures.push({ path, sha256: createHash("sha256").update(readFileSync(join(OUT, path))).digest("hex") });
};

const fx = await bootFixture({ port: 0, classic: false, host: true, roster: [
  { name: "general", general: true, backend: "claude-code", displayName: "General", status: "running" },
  { name: "dev", backend: "claude-code", displayName: "Example helper", status: "running" },
] });
const fm = fx.fm;
const launches: string[] = [];
fm.launchInstalledUpdate = async (origin: string) => { launches.push(origin); return null; };
fm.startWebUpdate = async () => { launches.push("web"); return { ok: false, status: 503, error: "capture_no_install" }; };

const current = fm.runningAgendVersion() as string;
// The version before this one: the patch less one, else the minor less one (x.y.0 → x.(y-1).0).
const FROM = (() => { const m = /^(\d+)\.(\d+)\.(\d+)/.exec(current)!; const [maj, min, pat] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return pat > 0 ? `${maj}.${min}.${pat - 1}` : `${maj}.${Math.max(0, min - 1)}.0`; })();
if (FROM === current) throw new Error(`no earlier version than ${current} to show`);
const ID = "20261205T091500Z-a1b2c3d4", COMMITTED = Date.parse("2026-12-05T09:15:00Z");
const OFFER = { eligible: { attemptId: ID, from: FROM, version: current, committedAt: COMMITTED, expiresAt: COMMITTED + 7 * 86_400_000 }, unavailable: null };
const CHANGED = ["fleet.yaml", "instances/dev/session-id", "schedules.db", "task-board.db", "web/settings.json"];
let changed = CHANGED;
fm.webGoBackChanges = (attemptId: string) => (attemptId === ID ? { ok: true, attemptId, from: FROM, committedAt: COMMITTED, changed } : { ok: false, status: 409, error: "go_back_unavailable" });
// The start: the fleet's own receipt, exactly as startWebGoBack writes it, and no launch.
const { beginUpdateProgress, clearUpdateMarker } = await import(REPO + "/src/update-marker.ts");
const { webUpdateTarget } = await import(REPO + "/src/web-update.ts");
const starts: string[] = [];
fm.startWebGoBack = async (_person: string, _still: () => boolean, attemptId: string, setAside: string[]) => {
  starts.push(attemptId);
  check(`the start carries the list the confirmation showed`, JSON.stringify(setAside) === JSON.stringify(changed), { setAside, changed });
  const at = Date.now();
  const ok = beginUpdateProgress(fx.dir, webUpdateTarget(at), at, { version: FROM });
  return ok ? { ok: true } : { ok: false, status: 503, error: "progress_not_recorded" };
};

const W = (zh: boolean, en: string, zhText: string) => (zh ? zhText : en);
const dialog = async (page: any) => page.evaluate(`(() => { const d = document.querySelector("dialog.dlg[open]"); if (!d) return null;
  const r = d.getBoundingClientRect();
  return { text: d.innerText, items: [...d.querySelectorAll(".confirm-more li")].map((l) => l.innerText), open: !!d.querySelector("details.confirm-more[open]"),
    buttons: [...d.querySelectorAll("button")].map((b) => ({ t: b.innerText.trim(), h: Math.round(b.getBoundingClientRect().height) })).filter((b) => b.t),
    bottom: Math.round(innerHeight - r.bottom), left: Math.round(r.left), right: Math.round(innerWidth - r.right), over: d.scrollWidth > d.clientWidth + 1 }; })()`);
const unsplit = async (page: any, word: string, root: string) => page.evaluate(`(() => { const w = ${JSON.stringify(word)};
  const walk = document.createTreeWalker(document.querySelector(${JSON.stringify(root)}), NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) { const i = n.data.indexOf(w); if (i < 0) continue;
    const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + w.length);
    return new Set([...r.getClientRects()].filter((b) => b.width).map((b) => Math.round(b.top))).size === 1; }
  return null; })()`);
const waitFor = async (page: any, expr: string, ms = 10000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await page.evaluate(expr)) return true; await page.waitForTimeout(100); } return false; };
const scroll = async (page: any) => page.evaluate(`({ w: innerWidth, s: document.documentElement.scrollWidth })`);
const posts: any[] = [];

async function walk(c: any) {
  const tag = caseName(c), zh = c.lang === "zh-TW", phone = c.device === "phone";
  const BTN = W(zh, `Go back to v${FROM}`, `退回 v${FROM}`), GO = W(zh, "Go back and restart", "退回並重新啟動"), CANCEL = W(zh, "Cancel", "取消");
  clearUpdateMarker(fx.dir); changed = CHANGED;
  const { page, ctx } = await fx.page(c, { path: "/settings/advanced" });
  const errors: string[] = []; page.on("pageerror", (e: Error) => errors.push(e.message));
  page.on("request", (r: any) => { if (r.method() === "POST" && r.url().endsWith("/ui/update/go-back")) posts.push({ tag, body: r.postDataJSON(), key: r.headers()["idempotency-key"] ?? null }); });
  // The offer, added to the real answer (no committed update exists in a fixture home).
  await page.route("**/ui/update", async (route: any) => {
    if (route.request().method() !== "GET") return route.continue();
    const res = await route.fetch(); const body = await res.json();
    return route.fulfill({ response: res, json: { ...body, goBack: OFFER } });
  });
  const open = async () => {
    await page.goto(fx.base + "/settings/advanced"); await mounted(page, 30000);
    await page.waitForSelector("#settings-update .s-goback", { timeout: 20000 }); await page.waitForTimeout(600);
    await page.evaluate(`document.querySelector("#settings-update .s-goback")?.scrollIntoView({ block: "center" })`);
  };
  const press = async () => { await page.locator("#settings-update button", { hasText: BTN }).click(); await waitFor(page, `!!document.querySelector("dialog.dlg[open]")`); await page.waitForTimeout(400); };
  try {
    // 1 the row
    await open();
    const row = await page.evaluate(`document.querySelector("#settings-update .s-goback").innerText`) as string;
    check(`${tag} 1: the row names the version and until when`, row.includes(W(zh, "Go back", "退回")) && row.includes(W(zh, `You can go back to v${FROM} until `, `前可以退回 v${FROM}。`)), row);
    const b = await page.evaluate(`[...document.querySelectorAll("#settings-update button")].filter((x) => x.innerText.trim() === ${JSON.stringify(BTN)}).map((x) => ({ h: Math.round(x.getBoundingClientRect().height), disabled: x.disabled }))`) as any[];
    check(`${tag} 1: one button, ${BTN}, pressable`, b.length === 1 && !b[0].disabled, b);
    if (phone) check(`${tag} 1: the button is 44 px`, b.every((x) => x.h >= 44), b);
    const cols = await page.evaluate(`(() => { const x = (q) => { const e = document.querySelector(q); return e ? Math.round(e.getBoundingClientRect().left) : null; };
      return { card: x("#settings-update > dl dd"), goBack: x("#settings-update .s-goback dd") }; })()`) as { card: number | null; goBack: number | null };
    check(`${tag} 1: Go back's value lines up with the card's values (one label column)`, cols.card !== null && cols.card === cols.goBack, cols);
    let sc = await scroll(page);
    check(`${tag} 1: no sideways scroll`, sc.s <= sc.w, sc);
    await shot(page, `${tag}-1-row`);
    // 2 the confirm, the fold open
    await press();
    await page.locator("dialog.dlg[open] details.confirm-more summary").click(); await page.waitForTimeout(300);
    let d = await dialog(page);
    check(`${tag} 2: the title, the body naming both versions, the restart, the fold`, !!d && d.text.includes(W(zh, `Go back to v${FROM}?`, `退回 v${FROM}？`))
      && d.text.includes(W(zh, `AgEnD returns to v${FROM}, and its data returns to how it was on `, `AgEnD 會回到 v${FROM}，資料也會回到 `))
      && d.text.includes(W(zh, `just before v${current} was installed. Changes made since then are moved aside, and AgEnD stops using them.`, `安裝 v${current} 之前的樣子。之後的變更會移到一旁，AgEnD 不再使用。`))
      && d.text.includes(W(zh, "AgEnD restarts. Every Agent stops briefly and comes back on its own.", "AgEnD 會重新啟動，所有 Agent 會短暫停下，之後自動回來。"))
      && d.text.includes(W(zh, `Moved aside (${CHANGED.length})`, `移到一旁的項目（${CHANGED.length}）`)) && !d.text.includes(W(zh, "Nothing has changed", "沒有變更")), d);
    check(`${tag} 2: the fold is open and lists every item`, !!d && d.open && JSON.stringify(d.items) === JSON.stringify(CHANGED), d);
    check(`${tag} 2: Go back and restart, and Cancel`, !!d && [GO, CANCEL].every((t) => d.buttons.some((x: any) => x.t === t)), d);
    check(`${tag} 2: nothing sent yet`, posts.filter((p) => p.tag === tag).length === 0, posts);
    if (zh) for (const w of ["重新啟動", "移到一旁", "自動回來"]) check(`${tag} 2: 「${w}」 kept whole`, await unsplit(page, w, "dialog.dlg[open]") === true, await unsplit(page, w, "dialog.dlg[open]"));
    if (phone) check(`${tag} 2: a bottom sheet with 44 px buttons`, !!d && d.bottom <= 1 && d.left <= 1 && d.right <= 1 && d.buttons.every((x: any) => x.h >= 44), d);
    check(`${tag} 2: nothing wider than the dialog`, !!d && !d.over, d);
    await shot(page, `${tag}-2-confirm-fold`);
    await page.locator("dialog.dlg[open] button", { hasText: CANCEL }).click(); await page.waitForTimeout(400);
    check(`${tag} 2: Cancel sends nothing`, posts.filter((p) => p.tag === tag).length === 0 && starts.length === (tag.startsWith("desk") ? 0 : 1), { posts, starts });
    // 3 the confirm, nothing changed
    changed = [];
    await press();
    d = await dialog(page);
    check(`${tag} 3: says nothing has changed, and no fold, and no "moved aside" sentence`, !!d && d.text.includes(W(zh, "Nothing has changed in AgEnD's data since then.", "在那之後，AgEnD 的資料都沒有變更。")) && d.items.length === 0
      && !d.text.includes(W(zh, "moved aside, and", "之後的變更會移到一旁"))
      && !d.text.includes(W(zh, "Moved aside (", "移到一旁的項目（")), d);
    if (phone) check(`${tag} 3: a bottom sheet with 44 px buttons`, !!d && d.bottom <= 1 && d.buttons.every((x: any) => x.h >= 44), d);
    await shot(page, `${tag}-3-confirm-none`);
    // 4 go: one POST with the literal, the attempt and a key; the update line says Going back
    await page.locator("dialog.dlg[open] button", { hasText: GO }).click();
    const said = await waitFor(page, `[...document.querySelectorAll(".update-line .update-text")].some((e) => e.innerText.includes(${JSON.stringify(W(zh, `Going back to v${FROM}…`, `正在退回 v${FROM}…`))}))`, 15000);
    const mine = posts.filter((p) => p.tag === tag);
    check(`${tag} 4: one POST: the literal, the attempt, the list shown (none), a key`, mine.length === 1 && JSON.stringify(mine[0].body) === JSON.stringify({ confirm: "go-back-agend", attemptId: ID, setAside: [] }) && /^go-back-/.test(mine[0].key ?? ""), mine);
    const line = await page.evaluate(`(document.querySelector(".update-line") || {}).innerText || ""`) as string;
    check(`${tag} 4: the update line says Going back, not an update's stage`, said && !line.includes(W(zh, "Preparing the update", "正在準備更新")), line);
    sc = await scroll(page);
    check(`${tag} 4: no sideways scroll`, sc.s <= sc.w, sc);
    const gone = await waitFor(page, `document.querySelectorAll(".toasts .toast").length === 0`, 20000); check(`${tag} 4: the toast has gone before the frame`, gone);
    await page.evaluate(`window.scrollTo(0, 0)`);
    await shot(page, `${tag}-4-progress`);
    check(`${tag}: no page errors`, errors.length === 0, errors);
  } finally { await ctx.close(); clearUpdateMarker(fx.dir); }
}

try {
  for (const c of matrix("desk-light-en,phone-dark-zh-TW")) await walk(c);
  check("nothing launched", launches.length === 0, launches);
  check("one start per case, only once confirmed", JSON.stringify(starts) === JSON.stringify([ID, ID]), starts);
} finally {
  await fx.close();
  const failed = receipt.checks.filter((x: any) => !x.ok).length;
  receipt.summary = `${receipt.checks.length - failed}/${receipt.checks.length}`;
  writeFileSync(join(OUT, "receipt.json"), JSON.stringify(receipt, null, 2) + "\n");
  console.log(`checks ${receipt.summary}`);
  process.exitCode = failed ? 1 : 0;
}
