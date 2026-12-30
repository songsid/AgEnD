// M-5444: the encrypted copy of recent chats, in a real browser: IndexedDB and WebCrypto are simulated in the unit tests, here they are the browser's own.
// It walks a copy's whole life on the shared fixture (scratch home, loopback only, made-up messages): kept, locked, shown before the server answers and
// replaced by the answer, "couldn't update", another tab, off and on in Preferences, "Delete saved chats", sign-out, and `web.chat_copy: false`.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir for the pictures> npx tsx scripts/manual/smoke/smoke-m5444-chat-copy.mts
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { bootFixture, matrix, seedChat } from "../smoke-fixture/index.mts";
const OUT = process.env.OUT!; mkdirSync(OUT, { recursive: true });
const fx = await bootFixture({ port: 0, instances: 8 }), A = fx.instances[1]!.name, B = fx.instances[2]!.name, enc = encodeURIComponent;
let bad = 0; const ok = (what: string, pass: boolean, seen?: unknown) => { if (!pass) bad++; console.log(`${pass ? "ok  " : "FAIL"} ${what}${pass && seen === undefined ? "" : ` — ${JSON.stringify(seen)}`}`); };
await seedChat(fx, [A, B] as any, 60);

/** What the browser holds, read without creating it: null where there is no database. */
const held = (page: any) => page.evaluate(async () => {
  if (!(await indexedDB.databases()).some((d) => d.name === "agend-chat-copy")) return null;
  const db: IDBDatabase = await new Promise((y, n) => { const r = indexedDB.open("agend-chat-copy"); r.onsuccess = () => y(r.result); r.onerror = () => n(r.error); });
  const all = (s: string, keys = false): Promise<any[]> => new Promise((y, n) => { const o = db.transaction(s).objectStore(s), r = keys ? o.getAllKeys() : o.getAll(); r.onsuccess = () => y(r.result); r.onerror = () => n(r.error); });
  try {
    const chats = await all("chats"), meta = await all("meta"), ids = await all("chats", true), dec = new TextDecoder("latin1"), utf = new TextDecoder();
    const raw = [...chats, ...meta].map((v) => (typeof v === "string" ? v : dec.decode(v.data) + utf.decode(v.data))).join("") + ids.join("");
    return { chats: chats.length, ids, raw };
  } finally { db.close(); }
}) as Promise<{ chats: number; ids: string[]; raw: string } | null>;
const until = async (test: () => Promise<boolean>, ms = 12_000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await test()) return true; } catch { /* the page is moving on */ } await new Promise((r) => setTimeout(r, 100)); } return false; };
const line = (page: any) => page.evaluate(() => document.querySelector(".kept-line")?.textContent?.trim() ?? null) as Promise<string | null>;
const rows = (page: any) => page.evaluate(() => document.querySelectorAll(".p-chat .msg[data-key]").length) as Promise<number>;
const acts = (page: any) => page.evaluate(() => document.querySelectorAll('.p-chat .msg[data-key] :is([data-act="reply"], [data-act="copyMsg"])').length) as Promise<number>;
/** The history read held, refused or let through, as a busy or unreachable server would. */
type Mode = "through" | "hold" | "refuse"; const modes = new WeakMap<object, { mode: Mode; go: Array<() => void> }>();
const govern = async (ctx: any) => { const m = { mode: "through" as Mode, go: [] as Array<() => void> }; modes.set(ctx, m);
  await ctx.route((u: URL) => u.pathname === "/ui/history", async (r: any) => { try { if (m.mode === "hold") await new Promise<void>((y) => m.go.push(y)); if (m.mode === "refuse") await r.abort(); else await r.continue(); } catch { /* the page left */ } }); return m; };
const release = (m: { mode: Mode; go: Array<() => void> }, mode: Mode = "through") => { m.mode = mode; for (const g of m.go.splice(0)) g(); };

for (const c of matrix("phone-light-en,phone-dark-en,phone-dark-zh-TW,desk-dark-zh-TW")) {
  const tag = `${c.device}-${c.theme}-${c.lang}`, { ctx, page, csp } = await fx.page(c, { path: `/ui/chat/${enc(A)}` }), m = await govern(ctx); console.log(`\n== ${tag}`);
  const helper = "globalThis.__name ??= (f) => f;"; await ctx.addInitScript({ content: helper }); await page.evaluate(helper);   // tsx names the functions it sends into the page
  const shot = (name: string) => page.screenshot({ path: join(OUT, `${tag}-${name}.png`) });
  // Kept, and locked.
  await page.waitForSelector(".p-chat .msg[data-key]", { timeout: 20_000 });
  ok("the key is off the page", await page.evaluate(() => !Object.keys(document.body.dataset).some((k) => k.startsWith("chatCopy")) && !document.documentElement.outerHTML.includes("data-chat-copy-key=\"")));
  ok("the chat is kept a few seconds after it was opened", await until(async () => (await held(page))?.chats === 1));
  const h1 = (await held(page))!, plain = [A, "normalizeCjk", "benchmark", "請幫我整理", '"role"', '"saved"'].filter((x) => h1.raw.includes(x)); ok("nothing readable in the database, record names included", plain.length === 0 && h1.ids.every((i) => /^[0-9a-f]{64}$/.test(i)), { found: plain, bytes: h1.raw.length });
  // Shown before the server answers; replaced by the answer.
  // Soon, not only at some point: the page's first read brings the agents too, and the copy waits for neither (the read gives up after 4 s).
  m.mode = "hold"; await page.reload({ waitUntil: "commit" });
  const shown = await until(async () => (await rows(page)) > 5 && !!(await line(page))), after0 = Math.round(await page.evaluate(() => performance.now())); ok("a new page shows the copy while the answer is held, within 2.5 s", shown && after0 < 2_500, { ms: after0 });
  const early = await page.evaluate(() => ({ composer: !!document.querySelector(".p-chat textarea"), top: Math.round([...document.querySelectorAll(".p-chat .msg[data-key]")].at(-1)!.getBoundingClientRect().top) }));
  await shot("0-kept-first"); ok("the whole chat takes over", await until(async () => await page.evaluate(() => !!document.querySelector(".p-chat textarea")))); await page.waitForTimeout(300);
  const late = await page.evaluate(() => Math.round([...document.querySelectorAll(".p-chat .msg[data-key]")].at(-1)!.getBoundingClientRect().top)); ok("and the messages stay where they were", !early.composer && Math.abs(late - early.top) <= 2, { before: early, after: late }); await page.waitForTimeout(400);
  ok("it says so, and offers nothing to act on", /updating…$|更新中…$/.test((await line(page)) ?? "") && (await acts(page)) === 0, { line: await line(page), actions: await acts(page) }); await shot("1-kept");
  const at = () => page.evaluate(() => { const l = [...document.querySelectorAll(".p-chat .msg[data-key]")].at(-1) as HTMLElement; return { key: l.dataset.key, top: Math.round(l.getBoundingClientRect().top) }; }) as Promise<{ key: string; top: number }>;
  const before = await at(); release(m); ok("the answer takes its place", await until(async () => (await line(page)) === null && (await acts(page)) > 0)); await page.waitForTimeout(400); const after = await at();
  console.log(`     newest message before ${JSON.stringify(before)}, after ${JSON.stringify(after)} (reported, not judged)`); await shot("2-answered");
  // The server can't be reached.
  m.mode = "refuse"; await page.reload({ waitUntil: "commit" }); ok("no answer: the copy stays and says it couldn't update", await until(async () => /Try again$|再試一次$/.test((await line(page)) ?? ""), 20_000), await line(page)); await shot("3-failed");
  release(m); await page.click(".kept-line button"); ok("Try again brings the server's", await until(async () => (await line(page)) === null && (await rows(page)) > 5));
  // Preferences: said, deleted, off in every tab, on again.
  const other = await ctx.newPage(); await other.goto(`${fx.base}/ui/chat/${enc(B)}`); await other.waitForSelector(".p-chat .msg[data-key]"); ok("a second chat is kept too", await until(async () => (await held(other))?.chats === 2));
  const prefs = await ctx.newPage(); await prefs.goto(`${fx.base}/settings/preferences`); await prefs.waitForSelector("#pref-chat-copy", { timeout: 20_000 }); await prefs.locator("#pref-chat-copy").scrollIntoViewIfNeeded(); await prefs.waitForTimeout(300);
  const lefts = await prefs.evaluate(() => ["#pref-previews", "#pref-chat-copy"].map((s) => Math.round(document.querySelector(s)!.getBoundingClientRect().left))); ok("the switch is on, in line with the one above it", (await prefs.isChecked("#pref-chat-copy")) && lefts[0] === lefts[1], lefts); await prefs.screenshot({ path: join(OUT, `${tag}-4-preferences.png`) });
  await prefs.click("#chatCopyDrop"); ok("Delete saved chats: every chat is gone", await until(async () => { const h = await held(prefs); return h === null || h.chats === 0; })); await prefs.waitForTimeout(200); await prefs.screenshot({ path: join(OUT, `${tag}-5-deleted.png`) });
  await prefs.locator("#pref-chat-copy").setChecked(false, { force: true }); ok("off: the database is gone", await until(async () => (await held(prefs)) === null));
  fx.fm.emitSseEvent("message", { instance: B, sender: B, role: "agent", text: "A new answer after it was turned off.", ts: new Date().toISOString() }); await other.waitForTimeout(4_000);
  ok("a tab that was open before writes nothing after that", (await held(other)) === null);
  await page.reload(); await page.waitForSelector(".p-chat .msg[data-key]"); await page.waitForTimeout(4_000); ok("off stays off on a new page", (await held(page)) === null);
  await prefs.locator("#pref-chat-copy").setChecked(true, { force: true }); await prefs.waitForTimeout(500); await page.reload(); ok("on again: kept again", await until(async () => (await held(page))?.chats === 1));
  // A copy from yesterday, with a message that had two files: written with the page's own module and this sign-in's key, dated a day back. For the pictures.
  const wrote = await page.evaluate(async (name) => {
    const a = await (await fetch("/ui/chat-copy", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: true }) })).json();
    const m = await import("/assets/chat-copy.js" as string), day = Date.now() - 86_400_000, c = await m.openChatCopy({ on: true, key: a.key, mark: a.mark }, { now: () => day }), at = new Date(day).toISOString();
    const ok = await c.write(name, [{ boot: "b0", id: 1, role: "user", sender: "Alex 林", text: "Please send me yesterday's two reports.", ts: at }, { boot: "b0", id: 2, role: "agent", sender: name, text: "Here are both reports.", ts: at, attachments: [{}, {}] }]); c.close(); return ok;
  }, A);
  m.mode = "hold"; await page.goto(`${fx.base}/ui/chat/${enc(A)}`, { waitUntil: "commit" }); const past = await until(async () => (await rows(page)) === 2 && !!(await line(page))), said = await line(page), text = await page.evaluate(() => document.querySelector(".p-chat")!.textContent ?? "");
  ok("yesterday's copy says when it is from, and that two files are not kept", wrote === true && past && /yesterday|昨天/i.test(said ?? "") && /2 files not kept in this browser|2 個檔案未保留在這個瀏覽器/.test(text), said); await page.waitForTimeout(4_500); await shot("6-yesterday");
  m.mode = "refuse"; for (const g of m.go.splice(0)) g(); await until(async () => /Try again$|再試一次$/.test((await line(page)) ?? ""), 20_000); await shot("7-yesterday-failed"); release(m); await page.reload(); ok("and gives way to the server's", await until(async () => (await line(page)) === null && (await rows(page)) > 5));
  // web.chat_copy: false for the whole Fleet.
  fx.fm.fleetConfig.web = { ...fx.fm.fleetConfig.web, chat_copy: false }; await page.reload(); await page.waitForSelector(".p-chat .msg[data-key]"); ok("web.chat_copy: false: the next page deletes it", await until(async () => (await held(page)) === null));
  await prefs.reload(); await prefs.waitForSelector("#pref-lang"); await prefs.waitForTimeout(700); ok("and there is no switch", (await prefs.locator("#pref-chat-copy").count()) === 0);
  fx.fm.fleetConfig.web = { ...fx.fm.fleetConfig.web, chat_copy: true }; await page.reload(); ok("allowed again: kept again", await until(async () => (await held(page))?.chats === 1));
  // Sign-out ends it, whichever page the person lands on.
  const v = await csp(); ok("no blocked script or style", v.length === 0, v);
  await other.close(); await prefs.close(); await page.evaluate(() => fetch("/auth/logout", { method: "POST" }).then(() => {})).catch(() => { /* the page may leave by itself */ }); await page.waitForTimeout(800); await page.goto(`${fx.base}/signin`); await page.waitForSelector("#code"); ok("signed out: gone", await until(async () => (await held(page)) === null));
  await ctx.close();
}
console.log(bad ? `\n${bad} FAILED` : "\nall ok"); await fx.close(); process.exit(bad ? 1 : 0);
