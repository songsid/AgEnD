// M-5075, group 2, in a real headless Chrome: zh-TW and English, desk and phone; loopback only, made-up people.
//   sign-in   a REAL Hub web listener (the s3b rig behind node:https, scratch folder, fake directory): a wrong password names whom to ask; the text wraps in its card
//   allow     "Allow access to …" on that Hub (the person search is answered here): the page says a choice is due, "Allow" is off; pressing the row chooses; nothing is sent
//   connect   Settings → Hub of the shared Fleet fixture (the look-up of the Hub is answered here): the name is a field with a hint, once the Hub is found
//   PW_DIR=<dir with playwright-core> CHROME=<binary> REPO=<checkout> OUT=<dir> [ONLY=allow] npx tsx scripts/manual/smoke/smoke-m5075-ask-and-allow.mts
import { createRequire } from "node:module"; import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs"; import { createServer } from "node:https"; import { join } from "node:path"; import { tmpdir } from "node:os";
const REPO = process.env.REPO!, OUT = process.env.OUT!, only = process.env.ONLY ?? "", bad: string[] = []; mkdirSync(OUT, { recursive: true });
const CASES = [["desk", "light", "en"], ["desk", "dark", "zh-TW"], ["phone", "light", "en"], ["phone", "dark", "zh-TW"]] as const, tagOf = (c: readonly string[]) => c.join("-");
const run = async (key: string, fn: (say: (what: string) => void) => Promise<void>) => { const wrong: string[] = []; try { await fn((w) => wrong.push(w)); } catch (e) { wrong.push(`BROKE ${String(e).split("\n").slice(0, 2).join(" | ")}`); } console.log(wrong.length ? "FAIL" : "ok  ", key, wrong.join("; ").slice(0, 900)); if (wrong.length) bad.push(key); };
const WIDE = `document.documentElement.scrollWidth - innerWidth`, cutIn = (sel: string) => `[...document.querySelectorAll(${JSON.stringify(sel)})].filter((e) => e.getBoundingClientRect().width > 0 && (e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().right > innerWidth + 0.5)).map((e) => e.textContent.trim().slice(0, 40))`;

if (!only || only !== "connect") {
  const { s3bRig } = await import(REPO + "/tests/helpers/hub-s3b-rig.ts"), { provisionHubIdentity } = await import(REPO + "/src/hub/tls.ts");
  const port = 49400 + Math.floor(Math.random() * 90), origin = `https://127.0.0.1:${port}`, rig: any = await s3bRig({ webOrigin: origin }), keys = mkdtempSync(join(tmpdir(), "m5075-keys-")); chmodSync(keys, 0o700); await provisionHubIdentity({ home: keys, memberOrigin: origin });
  const server = createServer({ key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) }, (req, res) => { if (!rig.http.handle(req, res)) { res.writeHead(404); res.end("not found"); } }); await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
  const browser = await createRequire(process.env.PW_DIR! + "/")("playwright-core").chromium.launch({ executablePath: process.env.CHROME, args: ["--no-sandbox"] });
  const AGENT = "aaaaaaaa-1111-4222-8333-444444444444", PEOPLE = [{ person: { realm: "corp", objectId: "bbbbbbbb-1111-4222-8333-444444444444" }, login: "alex", displayName: "Alex Example" }, { person: { realm: "corp", objectId: "cccccccc-1111-4222-8333-444444444444" }, login: "alexandra.long-sign-in-name", displayName: "Alexandra Example of the documentation team" }];
  try {
    await rig.signIn("admin");
    for (const c of CASES) {
      const [device, theme, lang] = c, tag = tagOf(c), en = lang === "en", ctx = await browser.newContext({ viewport: device === "phone" ? { width: 390, height: 844 } : { width: 1366, height: 800 }, colorScheme: theme, locale: en ? "en-US" : "zh-TW", ignoreHTTPSErrors: true, isMobile: device === "phone", hasTouch: device === "phone" }), sent: string[] = [], errors: string[] = [];
      await ctx.addInitScript("globalThis.__name = (f) => f;"); await ctx.addInitScript({ content: `try { localStorage.setItem("agend_lang", ${JSON.stringify(lang)}); localStorage.setItem("agend_tour_done", "1"); } catch {}` });
      const page = await ctx.newPage(); page.setDefaultTimeout(10000); page.on("pageerror", (e: Error) => errors.push(e.message)); page.on("request", (r: any) => { if (r.method() !== "GET") sent.push(r.method() + " " + new URL(r.url()).pathname); }); const json = (r: any, body: unknown, status = 200) => r.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) }), shot = (name: string) => page.screenshot({ path: join(OUT, `${tag}-${name}.png`) });
      await page.route("**/hub/v1/bootstrap*", (r: any) => json(r, { ok: false, code: "not-found" }, 404));   // the page's combined read; as on an older Hub it then asks for each
      await page.route((u: URL) => u.pathname === "/hub/v1/session", async (r: any) => { if (r.request().method() !== "GET") return r.continue(); const res = await r.fetch(), body = await res.json().catch(() => ({})); if (body?.signedIn) { body.features = [...new Set([...(body.features ?? []), "owner-who-may-ask-v1", "grant-subjects-v1"])]; body.admin = false; } return r.fulfill({ response: res, json: body }); });
      await page.route((u: URL) => u.pathname === "/hub/v1/exposures", (r: any) => json(r, { ok: true, mine: [{ id: AGENT, owner: { realm: "corp", objectId: AGENT }, revision: 3, displayName: "Release helper", state: "published", grants: [] }], askable: [] }));
      await page.route((u: URL) => u.pathname.endsWith("/grant-subjects/search"), (r: any) => json(r, { ok: true, people: PEOPLE, truncated: false }));
      await run(`${tag} sign-in`, async (say) => {
        await page.goto(origin + "/ui/hub"); await page.locator("#hubLogin").waitFor(); await page.fill("#hubLogin", "admin"); await page.fill("#hubPassword", "not-the-password"); await page.click(".hub-signin button[type=submit]"); const alert = page.locator(".hub-signin [role=alert]"); await alert.waitFor(); await shot("sign-in"); const said = (await alert.textContent()).trim();
        if (said !== (en ? "That account and password didn't work. If you're sure they're right, ask your Hub administrator." : "帳號或密碼不正確。如果確定沒有輸入錯誤，請洽你的 Hub 管理員。")) say(`it says "${said}"`); const cut: any = await page.evaluate(cutIn(".hub-signin [role=alert]")); if (cut.length || (await page.evaluate(WIDE)) > 0) say(`cut or sideways: ${JSON.stringify(cut)}`);
      });
      await run(`${tag} allow`, async (say) => {
        await page.fill("#hubLogin", "admin"); await page.fill("#hubPassword", "pw-admin"); await page.click(".hub-signin button[type=submit]"); await page.locator(".hub-launch, .hub-rooms").first().waitFor(); await page.goto(`${origin}/ui/hub/exposures?agent=${AGENT}&grant=1`); await page.locator("#hubGrantPerson").waitFor(); const allow = page.locator("dialog[open] .btn-primary, .dlg .btn-primary").last();
        await page.fill("#hubGrantPerson", "alex"); await page.locator(".hub-hit").first().waitFor(); await page.waitForTimeout(200); await shot("allow-list"); const due = (await page.locator("#hubGrantPersonNote").textContent()).trim(); if (due !== (en ? "Choose a person from the list." : "請從清單中選擇一位人員。")) say(`under the search it says "${due}"`); if (!(await allow.isDisabled())) say("Allow is on before a choice");
        const cut: any = await page.evaluate(cutIn(".hub-hit, .hub-hit .btn")); if (cut.length) say(`a row is cut: ${JSON.stringify(cut)}`); const days = (await page.locator("[data-grant-days] option").allTextContents())[0]; if (days !== (en ? "1 day" : "1 天")) say(`the shortest time reads "${days}"`);
        const before = sent.length; await page.locator(".hub-hit strong").first().click(); await page.waitForTimeout(200); await shot("allow-chosen"); if (await allow.isDisabled()) say("Allow stays off after pressing the row"); if (await page.locator(".hub-hit").count()) say("the list is still open"); const wrote = sent.slice(before); if (wrote.length) say(`choosing sent ${wrote.join(", ")}`); if ((await page.evaluate(WIDE)) > 0) say("the page scrolls sideways"); if (errors.length) say(errors.join(" | "));
      });
      await ctx.close();
    }
  } finally { await browser.close(); await new Promise<void>((done) => server.close(() => done())); await rig.close(); rmSync(keys, { recursive: true, force: true }); }
}
if (!only || only === "connect") {
  const { bootFixture, matrix, caseName } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts"), fx: any = await bootFixture({ port: 0, instances: 1, classic: false });
  for (const name of ["startInstance", "startInstanceUnattended", "restartInstance", "restartFleet", "stopInstance"]) fx.fm[name] = async () => { throw Error("Refused lifecycle " + name); };
  try {
    for (const c of matrix("desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) await run(`${caseName(c)} connect`, async (say) => {
      const { ctx, page } = await fx.page(c, { path: "/settings/hub" }), en = c.lang === "en"; await ctx.addInitScript("globalThis.__name = (f) => f;"); page.setDefaultTimeout(10000);
      await ctx.route("**/*", (r: any) => { const u = new URL(r.request().url()); if (u.origin !== fx.base) return r.abort(); if (u.pathname.endsWith("/company-join/probe")) return r.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true, hubName: "Example Hub", webOrigin: "https://hub.example.test", companyJoin: true, identity: "new", separateHosts: true, suggestedLabel: "example-computer", features: [] }) }); if (u.pathname.endsWith("/company-join/start")) return r.abort(); return r.continue(); });
      await page.reload(); await page.locator("#hubCompanyAddress").waitFor(); if (await page.locator("#hubCompanyFleetName").count()) say("the name is asked for before the Hub is found"); await page.fill("#hubCompanyAddress", "hub.example.test"); await page.locator("#hubCompanyAddress").blur(); const name = page.locator("#hubCompanyFleetName"); await name.waitFor(); await name.scrollIntoViewIfNeeded(); await page.waitForTimeout(300); await page.screenshot({ path: join(OUT, `${caseName(c)}-connect.png`) });
      const line = (await page.locator("#hubCompanyLine").textContent()).trim(), hint = (await page.locator("#hubCompanyFleetNameHint").textContent()).trim(); if (line !== (en ? "Found “Example Hub”." : "找到「Example Hub」。")) say(`the line says "${line}"`); if (hint !== (en ? "Members and your Hub administrator see this name. Leave it empty to use “example-computer”." : "成員和 Hub 管理員會看到這個名稱。留空就使用「example-computer」。")) say(`the hint says "${hint}"`);
      if ((await name.getAttribute("placeholder")) !== "example-computer") say("no suggestion in the field"); const cut: any = await page.evaluate(cutIn("#hubCompanyFleetNameHint, #hubCompanyLine")); if (cut.length || (await page.evaluate(WIDE)) > 0) say(`cut or sideways: ${JSON.stringify(cut)}`); await ctx.close();
    });
  } finally { await fx.close(); }
}
console.log(bad.length ? `FAILED ${bad.length}` : "all ok"); process.exit(bad.length ? 1 : 0);
