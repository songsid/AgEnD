// M-5534, in a real headless Chrome: Settings → Hub of the shared Fleet fixture; zh-TW and English, desk and phone; loopback only.
// The two cards' own reads and checks are answered here, as the server would for a Hub on 19443 / 19444: no Hub is changed, and Confirm is never pressed.
//   web      "Change address": the hint names today's port; a name without a port asks the server for that port; ":443" asks for 443; the question shows both ports
//   member   "Change connection address": the same for the address Fleets use
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> [ONLY=member] npx tsx scripts/manual/smoke/smoke-m5534-address-port.mts
import { mkdirSync } from "node:fs"; import { join } from "node:path";
const REPO = process.env.REPO!, OUT = process.env.OUT!, only = process.env.ONLY ?? "", bad: string[] = []; mkdirSync(OUT, { recursive: true });
const { bootFixture, matrix, caseName } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts"), fx: any = await bootFixture({ port: 0, instances: 1, classic: false });
for (const name of ["startInstance", "startInstanceUnattended", "restartInstance", "restartFleet", "stopInstance"]) fx.fm[name] = async () => { throw Error("Refused lifecycle " + name); };
const run = async (key: string, fn: (say: (what: string) => void) => Promise<void>) => { const wrong: string[] = []; try { await fn((w) => wrong.push(w)); } catch (e) { wrong.push(`BROKE ${String(e).split("\n").slice(0, 2).join(" | ")}`); } console.log(wrong.length ? "FAIL" : "ok  ", key, wrong.join("; ").slice(0, 900)); if (wrong.length) bad.push(key); };
const CERT = { fingerprint256: "AB:CD:".repeat(15) + "EF:01", validTo: "Nov 13 00:00:00 2027 GMT", selfSigned: true };
const CARDS = {
  web: { card: ".hub-web-address", port: 19443, field: "#hubAddrNew", path: "web-address", change: ["Change address", "變更位址"], hint: ["Without a port, the Hub stays on port 19443. For another port, add a colon and its number, for example :443.", "沒有加上連接埠時，Hub 會繼續使用連接埠 19443。要改用其他連接埠，請加上冒號和號碼，例如 :443。"] },
  member: { card: ".hub-member-address", port: 19444, field: "#hubMemberNew", path: "member-address", change: ["Change connection address", "變更連接位址"], hint: ["Without a port, Fleets keep using port 19444. For another port, add a colon and its number, for example :443.", "沒有加上連接埠時，Fleet 會繼續使用連接埠 19444。要改用其他連接埠，請加上冒號和號碼，例如 :443。"] },
} as const;
try {
  for (const c of matrix("desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) for (const key of ["web", "member"] as const) if (!only || only === key) await run(`${caseName(c)} ${key}`, async (say) => {
    const k = CARDS[key], en = c.lang === "en" ? 0 : 1, asked: any[] = [], wrote: string[] = [], errors: string[] = [], { ctx, page } = await fx.page(c, { path: "/settings/hub" }); page.setDefaultTimeout(10000); page.on("pageerror", (e: Error) => errors.push(e.message));
    await ctx.addInitScript("globalThis.__name = (f) => f;");
    await ctx.route("**/*", async (r: any) => {
      const q = r.request(), u = new URL(q.url()), json = (body: unknown) => r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify(body) }); if (u.origin !== fx.base) return r.abort();
      const m = /^\/api\/settings\/hub\/(web|member)-address(\/\w+)?$/.exec(u.pathname);
      if (m) { const port = m[1] === "web" ? 19443 : 19444, from = `https://hub.example.test:${port}`; if (!m[2]) return json({ ok: true, origin: from, listen: { host: "192.0.2.10", port }, certificate: CERT, fleets: [{ id: "f1", label: "Example Fleet", online: true }] });
        if (m[2] === "/prepare") { const b = q.postDataJSON(); asked.push(b); return json({ ok: true, ref: "r".repeat(32), expiresAt: Date.now() + 300_000, summary: { field: `${m[1]}-address`, from, to: b.origin, listen: b.listen, sessionsEnd: m[1] === "web", ...(m[1] === "member" ? { fleets: [{ id: "f1", label: "Example Fleet", online: true }] } : {}) }, certificate: CERT }); }
        wrote.push(u.pathname); return r.abort(); }
      if (q.method() !== "GET" && u.pathname.startsWith("/api/settings/")) { wrote.push(`${q.method()} ${u.pathname}`); return r.abort(); }
      if (u.pathname === "/api/settings/hub/run") return json({ ok: true, initialized: true, enabled: true });
      if (/^\/api\/settings\/fleet(\/raw)?$/.test(u.pathname)) { const res = await r.fetch(); return json({ ...(await res.json()), hub: { enabled: true, hubId: "11111111-2222-4333-8444-555555555555", webOrigin: "https://hub.example.test:19443" } }); }
      if (q.resourceType() === "document") { const res = await r.fetch(); return r.fulfill({ response: res, body: (await res.text()).replace("<body ", '<body data-hub-setup="1" data-hub-web-address="1" data-hub-member-address="1" ') }); }
      return r.continue();
    });
    await page.reload(); const card = page.locator(k.card), button = (t: string) => card.getByRole("button", { name: t, exact: true }); await card.waitFor(); const fold = card.locator("details > summary").first(); if (key === "member" && await fold.count()) await fold.click();
    const shot = async (name: string) => { await card.evaluate((e: Element) => e.scrollIntoView({ block: "center" })); await page.waitForTimeout(250); await page.screenshot({ path: join(OUT, `${caseName(c)}-${key}-${name}.png`) }); };
    const ask = async (typed: string) => { await button(k.change[en]!).click(); await page.fill(k.field, typed); if (typed === "hub2.example.test") { const said = await card.innerText(); if (!said.includes(k.hint[en]!)) say("the hint is not the approved one"); await shot("edit"); } await card.locator("form button[type=submit]").click(); await card.locator(".hub-addr-confirm").waitFor(); };
    const question = async () => (await card.locator(".hub-addr-confirm dd").allTextContents()).slice(0, 2).map((x: string) => x.trim()).join(" → ");
    await ask("hub2.example.test"); await shot("confirm"); const first = await question(); if (first !== `hub.example.test:${k.port} → hub2.example.test:${k.port}`) say(`without a port: ${first}`);
    if (asked[0]?.origin !== `https://hub2.example.test:${k.port}` || asked[0]?.listen?.port !== k.port) say(`the server was asked for ${JSON.stringify(asked[0])}`);
    await card.locator(".hub-addr-confirm .btn:not(.btn-primary)").click(); await page.fill(k.field, "hub2.example.test:443"); await card.locator("form button[type=submit]").click(); await card.locator(".hub-addr-confirm").waitFor(); const second = await question(); if (second !== `hub.example.test:${k.port} → hub2.example.test:443` || asked[1]?.origin !== "https://hub2.example.test") say(`with :443: ${second}, ${JSON.stringify(asked[1])}`);
    await card.locator(".hub-addr-confirm .btn:not(.btn-primary)").click(); await page.fill(k.field, "hub.example.test"); await card.locator("form button[type=submit]").click(); await card.locator("[role=alert]").waitFor(); if (asked.length !== 2) say("today's own name was sent to the server");
    const wide: any = await page.evaluate(`[document.documentElement.scrollWidth - innerWidth, [...document.querySelectorAll(${JSON.stringify(k.card + " .note, " + k.card + " dd")})].filter((e) => e.getBoundingClientRect().right > innerWidth + 0.5).length]`); if (wide[0] > 0 || wide[1]) say(`sideways ${wide}`);
    // Each port stands on one line, today's too.
    const torn: any = await page.evaluate(`[...document.querySelectorAll(${JSON.stringify(k.card + " .hub-addr-port")})].filter((e) => e.getClientRects().length > 1).map((e) => e.textContent)`); if (torn.length) say(`a port is torn: ${torn}`); if (!(await card.locator(".hub-addr-port").count())) say("no port is marked");
    if (wrote.length || errors.length) say(`writes ${wrote} errors ${errors}`); await ctx.close();
  });
} finally { await fx.close(); }
console.log(bad.length ? `FAILED ${bad.length}` : "all ok"); process.exit(bad.length ? 1 : 0);
