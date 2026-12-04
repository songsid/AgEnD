/**
 * Maintainer acceptance. Run against a built checkout inside a scratch container
 * with --network none, a memory limit, and no host credentials/AgEnD state mounted.
 * CAPTURE=1 also requires the approved browser slot and a local Chromium binary.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:https";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import Database from "better-sqlite3";
import yaml from "js-yaml";
import { chromium } from "playwright-core";
import { createHubInitializer } from "../../../src/hub/init/initializer.js";
import { hubIdentityProvider } from "../../../src/hub/init/identity.js";
import { personKeyString } from "../../../src/hub/identity.js";
import { freeHubPort } from "../../../tests/helpers/hub-rig.js";
import { directoryCertificates } from "../../../tests/support/hub-directory-ca-fixture.js";
import { groupWirePeer } from "../../../tests/support/hub-group-directory-wire.js";
import { fakeSmtp } from "../../../tests/support/hub-email-smtp.js";
import { makeTestCerts } from "../../../tests/support/hub-init-fixtures.js";

if (process.env.M4115_CONTAINED !== "1") throw new Error("Use the offline scratch container");
const out = resolve(process.env.OUT ?? ".artifacts/m4115/accept");
mkdirSync(out, { recursive: true });
const home = mkdtempSync("/tmp/agend-m4115-");
const tmux = join(home, "tmux-sockets");
mkdirSync(tmux, { mode: 0o700 });
const host = "hub.example.test", tls = makeTestCerts(host), dc = directoryCertificates();
const realm = "fixture", people = ["Aster", "Rose", "Willow"].map(name => ({
  id: randomUUID(), login: name.toLowerCase(), dn: `CN=${name},DC=example,DC=test`,
  password: `fixture-only-${name}`, mail: `${name.toLowerCase()}@example.test`,
}));
const directory = await groupWirePeer(dc.leaf, people);
const smtp = await fakeSmtp();
const webPort = await freeHubPort(), memberPort = await freeHubPort(), health = await freeHubPort();
const origin = `https://${host}:${webPort}`;
const who = (index: number) => ({ realm, objectId: people[index]!.id });
const plan = {
  name: "Sample Hub", webOrigin: origin, memberOrigin: `https://${host}:${memberPort}`,
  webListen: { host: "127.0.0.1", port: webPort }, memberListen: { host: "127.0.0.1", port: memberPort },
  webTls: { certFile: tls.cert, keyFile: tls.key },
  directory: { realm, url: `ldaps://127.0.0.1:${directory.port}`, profile: "ad" as const,
    baseDn: "DC=example,DC=test", bindDn: "CN=Reader,DC=example,DC=test", caPem: dc.ca },
  bindPasswordRef: "file:hub/secrets/directory-bind", administrator: who(0),
  retention: { contentDays: 7, eventDays: 30 }, coexistence: "dedicated" as const,
};
let child: ReturnType<typeof spawn> | undefined, browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
let db: Database.Database | undefined, log = "";
type Session = { cookie: string; csrf: string };
const call = (method: string, path: string, data?: unknown, session?: Session) => new Promise<{ status: number; body: any; cookie: string }>((done, reject) => {
  const mailClient = data instanceof URLSearchParams;
  const req = request({ hostname: "127.0.0.1", servername: host, port: webPort, method, path, ca: readFileSync(tls.caCert),
    headers: { Host: new URL(origin).host, ...(!mailClient ? { Origin: origin } : {}),
      ...(data !== undefined ? { "Content-Type": mailClient ? "application/x-www-form-urlencoded" : "application/json" } : {}),
      ...(session ? { Cookie: session.cookie, "X-AgEnD-Hub-CSRF": session.csrf } : {}) } }, res => {
    let raw = "";
    res.setEncoding("utf8");
    res.on("data", x => { raw += x; });
    res.on("error", reject);
    res.on("end", () => {
      let body = raw;
      if (res.headers["content-type"]?.includes("application/json")) body = JSON.parse(raw);
      done({ status: res.statusCode!, body, cookie: res.headers["set-cookie"]?.[0]?.split(";")[0] ?? "" });
    });
  });
  req.setTimeout(3000, () => req.destroy(new Error("Scratch request timed out")));
  req.on("error", reject);
  req.end(mailClient ? data.toString() : data === undefined ? undefined : JSON.stringify(data));
});
const wait = async (condition: () => Promise<boolean> | boolean, ms = 24_000) => {
  const deadline = Date.now() + ms;
  while (!await condition()) {
    if (child?.exitCode !== null || Date.now() >= deadline) throw new Error("Scratch readiness deadline reached");
    await delay(200);
  }
};

try {
  const init = createHubInitializer({ home, identity: hubIdentityProvider(), probe: { pidAlive: () => false } });
  const confirmation = await init.prepareConfirmation(plan, { bindPassword: "Dummy-service-only" });
  await init.commit(plan, confirmation.reference);
  const configPath = join(home, "fleet.yaml"), config = yaml.load(readFileSync(configPath, "utf8")) as Record<string, unknown>;
  writeFileSync(configPath, yaml.dump({ ...config, health_port: health, instances: {} }), { mode: 0o600 });
  child = spawn(process.execPath, ["dist/cli.js", "fleet", "start", "--direct"], {
    env: { ...process.env, HOME: home, AGEND_HOME: home, TMUX_TMPDIR: tmux, AGEND_TMUX_BIN: "/usr/bin/tmux", IS_SANDBOX: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [child.stdout!, child.stderr!]) stream.on("data", chunk => { log = (log + chunk).slice(-16000); });
  await wait(async () => (await call("GET", "/ui/hub").catch(() => null))?.status === 200);
  db = new Database(join(home, "hub/hub.sqlite"));
  const sessions: Session[] = [];
  for (const { login, password } of people) {
    const item = await call("POST", "/hub/v1/session", { login, password });
    assert.equal(item.status, 200, `Sign-in failed: ${item.body.code}`);
    sessions.push({ cookie: item.cookie, csrf: item.body.csrf });
  }
  const [admin, en, zh] = sessions as [Session, Session, Session];
  const settings = { enabled: true, host: "127.0.0.1", port: smtp.port, security: "starttls", sender: "hub@example.test", user: "" };
  assert.equal((await call("GET", "/hub/v1/admin/email", undefined, admin)).body.enabled, false);
  assert.equal((await call("GET", "/hub/v1/admin/email", undefined, en)).status, 403);
  assert.equal((await call("PUT", "/hub/v1/admin/email", settings, admin)).status, 200);
  assert.equal((await call("POST", "/hub/v1/admin/email/test", {}, admin)).body.ok, true);
  assert.equal(smtp.received[0]?.to, "<aster@example.test>");
  assert.equal((await call("PATCH", "/hub/v1/me/email", { lang: "zh-TW" }, zh)).status, 200);
  const made = await call("POST", "/hub/v1/rooms", { name: "Sample Room", people: [who(1), who(2)].map(personKeyString) }, admin);
  assert.equal(made.status, 200);
  const path = `/hub/v1/rooms/${made.body.room.id}`;
  const posted = await call("POST", path + "/messages", {
    text: "@rose and @willow fixture text stays in the Hub", mentions: [], idempotencyKey: randomUUID(),
  }, admin);
  assert.equal(posted.status, 200);
  assert.equal((db.prepare("SELECT count(*) n FROM hub_email_queue").get() as { n: number }).n, 2);
  // Advance the two persisted due timestamps only. The same production worker, read checks
  // and SMTP transport run as on a long-lived Hub; the focused suite covers the exact cutoff.
  db.prepare("UPDATE hub_email_queue SET at=at-?").run(15 * 60_000);
  await wait(() => smtp.received.length === 3);
  const received = [smtp.received.find(m => m.to === "<rose@example.test>"), smtp.received.find(m => m.to === "<willow@example.test>")];
  const languages = ["en", "zh-TW"];
  for (const [i, mail] of received.entries()) {
    assert(mail);
    assert(mail.text.includes(i ? "提及你" : "Mention"));
    assert(mail.text.includes(i ? "請勿回覆" : "Please don't reply"));
    assert(mail.text.includes("Sample Room"));
    assert(!mail.text.includes("fixture text stays"));
    writeFileSync(join(out, `received-${languages[i]}.eml`), mail.mime);
  }
  const landing = new URL(/https:\/\/[^\s]+#[-_\w]+/.exec(received[0]!.text)![0]);
  const confirm = await call("GET", landing.pathname);
  assert.equal(confirm.status, 200);
  assert(confirm.body.includes("Stop these emails"));
  assert.equal((await call("GET", "/hub/v1/me/email", undefined, en)).body.mention, true);
  assert.equal((await call("POST", "/hub/v1/email/unsubscribe", { token: landing.hash.slice(1) })).status, 200);
  assert.equal((await call("GET", "/hub/v1/me/email", undefined, en)).body.mention, false);
  const mime = received[1]!.mime.replace(/\r\n[ \t]+/g, " ");
  assert.match(mime, /^List-Unsubscribe-Post: List-Unsubscribe=One-Click\r?$/im);
  const oneClick = new URL(/^List-Unsubscribe:\s*<([^>]+)>/im.exec(mime)![1]!);
  const endpoint = oneClick.pathname + oneClick.search;
  assert.equal((await call("GET", endpoint)).status, 200);
  assert.equal((await call("GET", "/hub/v1/me/email", undefined, zh)).body.mention, true);
  assert.equal((await call("POST", endpoint, new URLSearchParams({ "List-Unsubscribe": "One-Click" }))).status, 200);
  assert.equal((await call("GET", "/hub/v1/me/email", undefined, zh)).body.mention, false);

  if (process.env.CAPTURE === "1") {
    browser = await chromium.launch({ executablePath: process.env.CHROME || chromium.executablePath(),
      args: ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-proxy-server", "--renderer-process-limit=1",
        "--js-flags=--max-old-space-size=192", `--host-resolver-rules=MAP ${host} 127.0.0.1`] });
    for (const [i, lang] of languages.entries()) {
      const context = await browser.newContext({ viewport: { width: 1150, height: 900 }, ignoreHTTPSErrors: true, locale: lang });
      try {
        const [name, value] = admin.cookie.split("=") as [string, string];
        await context.addCookies([{ name, value, url: origin, secure: true, httpOnly: true, sameSite: "Strict" }]);
        await context.addInitScript(l => {
          if (location.protocol !== "https:") return;
          localStorage.setItem("agend_lang", l);
          localStorage.setItem("agend_tour_done", "1");
        }, lang);
        await context.route("**/*", route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
        const page = await context.newPage(), errors: string[] = [];
        page.on("pageerror", error => errors.push(error.message));
        await page.goto(origin + "/ui/hub/admin?view=email");
        await page.locator("#hub-email-host").waitFor();
        assert.equal(await page.locator("#hub-email-host").inputValue(), "127.0.0.1");
        await page.getByRole("button", { name: i ? "儲存" : "Save", exact: true }).waitFor();
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(out, `admin-${lang}.png`) });
        await page.goto(origin + "/ui/hub?view=email");
        const preferences = page.locator("#hub-email-preferences");
        await preferences.getByRole("switch").first().waitFor();
        assert.equal(await preferences.getByRole("switch").count(), 4);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: join(out, `preferences-${lang}.png`) });
        assert.deepEqual(errors, []);
        const email = received[i]!;
        await page.goto("about:blank");
        await page.setContent(`<!doctype html><meta charset="utf-8"><style>
          body { margin: 0; padding: 36px; background: #f3f6fa; color: #172030; font: 17px/1.55 system-ui, "Noto Sans CJK TC", sans-serif; }
          article { max-width: 860px; margin: 0 auto; border: 1px solid #d9e1ed; padding: 28px; border-radius: 12px; background: white; }
          h1 { margin: 0; font-size: 26px; } p { color: #49576c; } pre { margin-bottom: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; }
          </style><article><h1></h1><p></p><pre></pre></article>`);
        const subject = email.subject.replace(/=\?UTF-8\?B\?([^?]+)\?=/gi, (_, data) => Buffer.from(data, "base64").toString("utf8"));
        await page.evaluate(data => {
          document.querySelector("h1")!.textContent = data.subject;
          document.querySelector("p")!.textContent = data.to;
          document.querySelector("pre")!.textContent = data.text;
        }, { to: `${i ? "收件者" : "To"} ${email.to}`, subject,
          text: email.text.replace(/(https:\/\/[^\s]+)#[\w-]+/g, "$1#⋯") });
        await page.evaluate(() => document.fonts.ready);
        await page.locator("article").screenshot({ path: join(out, `received-${lang}.png`) });
      } finally { await context.close(); }
    }
  }
  console.log("PASS: built CLI scratch Hub, real LDAPS mail lookup, no-auth SMTP test, both locales, privacy, and unsubscribe");
} catch (error) {
  console.error(log);
  throw error;
} finally {
  try {
    await browser?.close();
    db?.close();
    if (child && child.exitCode === null) {
      const exited = once(child, "exit");
      child.kill("SIGTERM");
      const killer = setTimeout(() => child?.kill("SIGKILL"), 5000).unref();
      await exited;
      clearTimeout(killer);
    }
  } finally {
    await smtp.close();
    await directory.close();
    dc.cleanup();
    rmSync(tls.dir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  }
}
