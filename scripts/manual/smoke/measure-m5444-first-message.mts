// M-5444 (design): how long until a chat's messages are on screen on a slow phone, today and with a perfect local copy. A measurement, not a test.
// Headless Chromium on the shared fixture (scratch home, loopback only): 390 x 844, CPU 4x slower, 300 ms per round trip, 10 Mbit/s, files already in
// the browser's cache. The chat's history read is answered by the server after an extra delay ("busy"), or at once from the same answer recorded before
// ("copy": the best a copy kept in the browser could do once the app runs). `page` is when the HTML was in: the earliest a copy could be drawn at all.
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> [RUNS=4] npx tsx scripts/manual/smoke/measure-m5444-first-message.mts
import { bootFixture, matrix, seedChat } from "../smoke-fixture/index.mts";
const RUNS = Number(process.env.RUNS ?? 4), fx = await bootFixture({ port: 0, instances: 12 }), A = fx.instances[1]!.name, B = fx.instances[2]!.name;
await seedChat(fx, [A, B] as any, 200);
const med = (v: number[]) => { const s = [...v].sort((a, b) => a - b); return Math.round(s[Math.floor((s.length - 1) / 2)]!); }, enc = encodeURIComponent;
const { ctx, page } = await fx.page(matrix("phone-light-en")[0]!, { path: `/ui/chat/${enc(A)}` });
await page.waitForSelector(".p-chat .msg", { timeout: 20000 });
await ctx.addInitScript({ content: `(() => { const seen = window.__seen = {}; const look = () => { const old = window.__old, el = old ? [...document.querySelectorAll(".p-chat .msg[data-key]")].find((x) => !old.has(x.dataset.key)) : document.querySelector(".p-chat .msg[data-key]"); if (!el) return; const at = decodeURIComponent(location.pathname.split("/").pop());
  if (!(at in seen)) { seen[at] = -1; requestAnimationFrame(() => requestAnimationFrame(() => { seen[at] = performance.now(); })); } }; new MutationObserver(look).observe(document, { childList: true, subtree: true }); })();` });
const cdp = await ctx.newCDPSession(page);
await cdp.send("Network.enable"); await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 300, downloadThroughput: 1_250_000, uploadThroughput: 625_000 });
await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
const kept = new Map<string, any>(); let delay = 0, copy = false;
const nameOf = (u: string) => new URL(u).searchParams.get("instance") ?? "";
cdp.on("Fetch.requestPaused", async (e: any) => {
  const name = nameOf(e.request.url);
  try {
    if (e.responseStatusCode !== undefined) { if (!kept.has(name)) kept.set(name, { headers: e.responseHeaders, body: await cdp.send("Fetch.getResponseBody", { requestId: e.requestId }) }); await cdp.send("Fetch.continueResponse", { requestId: e.requestId }); return; }
    const k = kept.get(name);
    if (copy && k) { await cdp.send("Fetch.fulfillRequest", { requestId: e.requestId, responseCode: 200, responseHeaders: k.headers.filter((h: any) => !/^content-(encoding|length)$/i.test(h.name)), body: k.body.base64Encoded ? k.body.body : Buffer.from(k.body.body).toString("base64") }); return; }
    if (delay) await new Promise((r) => setTimeout(r, delay));
    await cdp.send("Fetch.continueRequest", { requestId: e.requestId, interceptResponse: !k });
  } catch { /* the page left meanwhile */ }
});
await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*/ui/history?*" }] });
/** The keys of A's messages: going to B, a message still on screen from A does not count. */
const keysOf = (name: string) => { const k = kept.get(name); return (JSON.parse(k.body.base64Encoded ? Buffer.from(k.body.body, "base64").toString() : k.body.body).messages as any[]).map((m) => `${m.boot}-${m.id}`); };
/** Opens A as a new page, then goes to B inside it (never opened on this page). */
const once = async () => {
  await page.goto(`${fx.base}/ui/chat/${enc(A)}`, { waitUntil: "commit" });
  await page.waitForFunction((n: string) => (window as any).__seen?.[n] > 0, A, { timeout: 30000 }); await page.waitForSelector(`a[href="/ui/chat/${enc(B)}"]`, { state: "attached", timeout: 20000 });
  const open: any = await page.evaluate(`({ first: __seen[${JSON.stringify(A)}], page: performance.getEntriesByType("navigation")[0].responseEnd })`);
  await page.evaluate(`(() => { document.querySelector('a[href="/ui/chat/${enc(B)}"]').click(); for (const k in __seen) delete __seen[k]; window.__old = new Set(${JSON.stringify(keysOf(A))}); window.__t = performance.now(); })()`);
  await page.waitForFunction((n: string) => (window as any).__seen?.[n] > 0, B, { timeout: 30000 });
  return { ...open, second: await page.evaluate(`__seen[${JSON.stringify(B)}] - __t`) } as { first: number; page: number; second: number };
};
await once();   // fills the browser's cache and records both answers
for (const [name, ms] of [["idle server", 0], ["busy, +1 s", 1000], ["busy, +3 s", 3000]] as const) for (const c of [false, true]) {
  delay = ms; copy = c; const r = []; for (let i = 0; i < RUNS; i++) r.push(await once());
  console.log(JSON.stringify({ server: name, copy: c, htmlIn: med(r.map((x) => x.page)), openToFirstMessage: med(r.map((x) => x.first)), all: r.map((x) => Math.round(x.first)), otherChat: med(r.map((x) => x.second)) }));
}
console.log("history answer, KiB:", [...kept].map(([, k]) => Math.round((k.body.base64Encoded ? Buffer.from(k.body.body, "base64").length : k.body.body.length) / 1024)).join(", "));
await fx.close(); process.exit(0);
