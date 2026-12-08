// M-4260: the waiting tab that "Sign in with organization account" opens shows and takes its own confirmation. On the shared
// fixture (in-process FleetManager, scratch home, loopback only; no fleet, CLI or Hub runs). The probe and the Start are
// answered as a held company join would be (presentation "hub-join", this tab's handoff), and the Start's answer is held back
// 2.5 s, so the waiting tab loads before the held change exists: the order in which the member's tab missed it.
// No Hub is contacted and nothing is written. BEFORE=1 serves the base revision's join panel (pictures only).
//   PW_DIR=… REPO=<checkout> OUT=<dir> [BEFORE=1] [MATRIX=…] npx --prefix <checkout> tsx scripts/manual/smoke/smoke-hub-join-wait-m4260.mts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";

const REPO = process.env.REPO!, BEFORE = process.env.BEFORE === "1";
const OUT = join(process.env.OUT!, "hub-join-wait-m4260" + (BEFORE ? "-before" : "")); mkdirSync(OUT, { recursive: true });
const { bootFixture, matrix, caseName } = await import(REPO + "/scripts/manual/smoke-fixture/index.mts");
const r: Record<string, unknown> = { head: execFileSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" }).trim(), before: BEFORE };
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => { r[name] = ok ? "PASS" : { FAIL: detail ?? true }; if (!ok) fail.push(name); };
const shot = (name: string) => join(OUT, `${name}.png`);
const hub = "https://synthetic-hub.example.test";
const probeAnswer = { ok: true, hubName: "Acme Hub", webOrigin: hub, companyJoin: true, identity: "new", separateHosts: true, suggestedLabel: "QA Fleet", features: [] };
const base = BEFORE ? execFileSync("git", ["show", "HEAD~0:src/ui/settings-hub-company-join.js".replace("HEAD~0", process.env.BASE_REF ?? "origin/release/2.3.5-alpha")], { cwd: REPO }) : null;
const text = (page: any, sel: string) => page.evaluate(`(document.querySelector(${JSON.stringify(sel)})?.innerText ?? "").replace(/\\s+/g, " ").trim()`);

let last: any = null;
const fx: any = await bootFixture({ port: Number(process.env.HP ?? 54950), instances: 1, classic: false });
for (const name of ["startInstance", "startInstanceUnattended", "restartInstance", "restartFleet", "stopInstance"]) fx.fm[name] = async () => { throw Error("Refused lifecycle " + name); };
try {
  for (const c of matrix(process.env.MATRIX ?? "desk-light-en,desk-dark-zh-TW,phone-light-en,phone-dark-zh-TW")) {
    const tag = caseName(c), en = c.lang === "en";
    for (const leg of ["code", "apply", "withdrawn"] as const) {
      if (BEFORE && leg !== "code") continue;
      const { ctx, page } = await fx.page(c, { path: "/settings/hub" }); last = page;
      const errs: string[] = [], id = (leg === "code" ? "a" : leg === "apply" ? "b" : "c").repeat(32);
      ctx.on("page", (p: any) => p.on("pageerror", (e: any) => errs.push(String(e).slice(0, 200))));
      let claim: any = null, handoff = "";
      const held = (over: any = {}) => ({ id, state: "pending", section: "hub", presentation: "hub-join", hubJoin: { handoffId: handoff, target: hub },
        summary: [en ? "Connect to Acme Hub" : "連接 Acme Hub"], remaining_ms: 300000, requested_by: "admin", can_withdraw: true,
        confirmation: { kind: "host_cli", code: id, reason: "no_chat" }, ...over });
      const applied = () => held({ state: "applying", can_withdraw: false });
      const json = (route: any, body: unknown, status = 200) => route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
      await ctx.route("**/*", async (route: any) => {
        const u = new URL(route.request().url()), method = route.request().method(); if (u.origin !== fx.base) return route.abort();
        if (base && u.pathname === "/ui/js/settings-hub-company-join.js") return route.fulfill({ body: base, contentType: "text/javascript" });
        if (u.pathname.endsWith("/company-join/probe")) return json(route, probeAnswer);
        if (u.pathname.endsWith("/company-join/start")) {
          handoff = JSON.parse(route.request().postData() || "{}").handoffId;
          await new Promise(res => setTimeout(res, 2500));
          claim = held(leg === "apply" ? { can_self_confirm: true } : { totp: "ready", confirm_digest: "d" });
          return json(route, { ok: true, result: "pending_confirmation", pending_change: held(leg === "code" || leg === "withdrawn" ? { totp: "ready", confirm_digest: "d" } : {}) }, 202);
        }
        if (u.pathname === "/api/settings/pending" && method === "GET") return json(route, claim ? [claim] : []);
        if (u.pathname === `/api/settings/pending/${id}/confirm-totp` || u.pathname === `/api/settings/pending/${id}/confirm`) {
          claim = applied(); return json(route, { ok: true, result: "pending_confirmation", pending_change: claim }, 202);
        }
        if (u.pathname === `/api/settings/pending/${id}`) return json(route, claim);
        if (u.pathname === "/api/hub/member/company-join") return json(route, { ok: true, operation: claim?.state === "applying" ? { operationId: handoff, handoffId: handoff, state: "awaiting-sign-in", hubOrigin: hub } : null });
        if (u.pathname.endsWith("/company-join/bridge")) return route.fulfill({ status: 200, contentType: "text/html", body: "<!doctype html><title>Hub sign-in</title><p>Hub sign-in (stub)</p>" });
        return route.continue();
      });
      await page.reload();
      await page.locator("#hubCompanyAddress").waitFor({ timeout: 20000 });
      await page.fill("#hubCompanyAddress", hub); await page.locator("#hubCompanyAddress").blur(); await page.waitForTimeout(800);
      const opened = ctx.waitForEvent("page");
      await page.locator(".s-company-join form button[type=submit]").click();
      const wait = await opened; wait.setDefaultTimeout(15000); await wait.waitForLoadState("domcontentloaded");
      await wait.locator(".company-local-wait").waitFor();
      const early = await text(wait, ".company-local-wait");
      await wait.waitForTimeout(6000);   // the Start lands at 2.5 s; the tab polls every 1.5 s
      const later = await text(wait, ".s-company-join");
      await wait.screenshot({ path: shot(`${tag}-${leg}-1-waiting-tab`), fullPage: true });
      await page.screenshot({ path: shot(`${tag}-${leg}-0-original-tab`), fullPage: true });
      r[`${tag}-${leg}-words`] = { early, later };
      if (BEFORE) { r[`${tag}-before-code-form`] = await wait.locator(".hub-join-code").count(); await ctx.close(); continue; }
      if (leg === "code") {
        check(`${tag}-code-form-on-waiting-tab`, await wait.locator(".hub-join-code input").count() === 1 && (en ? /Your authenticator code is required/ : /請輸入你的驗證碼以繼續/).test(later), { later });
        await wait.fill(".hub-join-code input", "123456"); await wait.locator(".hub-join-code button[type=submit]").click();
        await wait.waitForURL(/company-join\/bridge/, { timeout: 15000 });
        check(`${tag}-code-continues-to-sign-in`, /operationId=/.test(wait.url()), wait.url());
        await page.waitForTimeout(3000);
        const orig = await text(page, ".s-company-join");
        await page.screenshot({ path: shot(`${tag}-code-2-original-follows`), fullPage: true });
        check(`${tag}-original-follows`, (en ? /Acme Hub|synthetic-hub/ : /Acme Hub|synthetic-hub/).test(orig) && await page.locator(".hub-join-code").count() === 0, { orig });
      } else if (leg === "apply") {
        const go = wait.getByRole("button", { name: en ? "Confirm and continue" : "確認並繼續", exact: true });
        check(`${tag}-apply-on-waiting-tab`, await go.count() === 1, { later });
        if (c.device === "phone") { const b = await go.boundingBox(); check(`${tag}-apply-tap-size`, !!b && b.height >= 43.5, b); }
        await go.click(); await wait.waitForURL(/company-join\/bridge/, { timeout: 15000 });
        check(`${tag}-apply-continues-to-sign-in`, /operationId=/.test(wait.url()), wait.url());
      } else {
        claim = held({ state: "rejected", can_withdraw: false, outcome: { state: "rejected", reason_code: "withdrawn", message: "" } });
        const again = wait.getByRole("button", { name: en ? "Start again" : "重新開始", exact: true });
        await again.waitFor({ timeout: 10000 });
        const ended = await text(wait, ".company-wait-ended");
        await wait.screenshot({ path: shot(`${tag}-withdrawn-2-waiting-tab-ended`), fullPage: true });
        check(`${tag}-withdrawn-says-so`, (en ? /The confirmation was withdrawn\. The Hub sign-in did not start\./ : /已撤回確認，尚未開始 Hub 登入。/).test(ended) && await wait.locator(".hub-join-code").count() === 0, { ended });
        if (c.device === "phone") { const b = await again.boundingBox(); check(`${tag}-start-again-tap-size`, !!b && b.height >= 43.5, b); }
        await again.click(); await wait.waitForURL(/\/settings\/hub#join=/, { timeout: 15000 });
        await wait.locator("#hubCompanyAddress").waitFor();
        check(`${tag}-start-again-fills-hub`, await wait.inputValue("#hubCompanyAddress") === hub, await wait.inputValue("#hubCompanyAddress"));
        await wait.screenshot({ path: shot(`${tag}-withdrawn-3-start-again`), fullPage: true });
      }
      check(`${tag}-${leg}-no-page-errors`, errs.length === 0, errs);
      await ctx.close();
    }
  }
} catch (e: any) {
  fail.push("threw"); r.error = String(e?.stack ?? e).slice(0, 2000);
  try { await last?.screenshot({ path: shot("failure"), fullPage: true }); r.failureUrl = last?.url(); } catch { /* the page is gone */ }
}
finally {
  await fx.close();
  r.status = fail.length ? "FAIL" : "PASS"; r.fail = fail;
  writeFileSync(join(OUT, "result.json"), JSON.stringify(r, null, 2));
  console.log(JSON.stringify({ status: r.status, fail, error: r.error }));
  if (fail.length) process.exitCode = 1;
}
