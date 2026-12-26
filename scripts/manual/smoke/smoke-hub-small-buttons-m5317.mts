// M-5317: Hub shared small buttons (.p-hub .btn.btn-sm, e.g. Confirm / Stop in My agents pending pairings)
// must meet the 44 px touch target on phone widths (portrait and landscape) without inflating desktop density
// (30 px on desktop, docs/design/ui-style-guide.md §7). Runs on a real loopback Hub HTTPS listener with synthetic
// stand-in fixtures only.
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> npx tsx scripts/manual/smoke/smoke-hub-small-buttons-m5317.mts
// ui-gate: {"name": "Hub small buttons phone tap height (M-5317)", "hp": 48517}
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listenLoopback } from "../smoke-fixture/listen-loopback.mts";

const REPO = process.env.REPO ?? process.cwd(), PW = process.env.PW_DIR ?? REPO;
const OUT = join(process.env.OUT ?? "/tmp/smoke-out", "smoke-hub-small-buttons-m5317");
mkdirSync(OUT, { recursive: true });
const scriptSha256 = createHash("sha256").update(readFileSync(fileURLToPath(import.meta.url))).digest("hex");

type CaseSpec = {
  name: string;
  device: "phone" | "desk";
  theme: "light" | "dark";
  lang: "en" | "zh-TW";
  viewport: { width: number; height: number };
};

const CASES: readonly CaseSpec[] = [
  { name: "phone-light-en", device: "phone", theme: "light", lang: "en", viewport: { width: 390, height: 844 } },
  { name: "phone-light-zh-TW", device: "phone", theme: "light", lang: "zh-TW", viewport: { width: 390, height: 844 } },
  { name: "phone-dark-zh-TW", device: "phone", theme: "dark", lang: "zh-TW", viewport: { width: 390, height: 844 } },
  { name: "phone-landscape-en", device: "phone", theme: "light", lang: "en", viewport: { width: 920, height: 420 } },
  { name: "desk-light-en", device: "desk", theme: "light", lang: "en", viewport: { width: 1366, height: 900 } },
  { name: "desk-light-zh-TW", device: "desk", theme: "light", lang: "zh-TW", viewport: { width: 1366, height: 900 } },
];

const MEASURE_EXPR = `(() => {
  const vis = (el) => {
    const s = getComputedStyle(el), b = el.getBoundingClientRect();
    return s.visibility !== "hidden" && s.display !== "none" && b.width > 0 && b.height > 0 && !el.closest("[hidden], details:not([open]) > :not(summary)");
  };
  const tap = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tap")) || 44;
  const W = document.documentElement.clientWidth;
  const buttons = [...document.querySelectorAll(".p-hub .hub-pairings .btn.btn-sm")].filter(vis).map((el) => {
    const b = el.getBoundingClientRect();
    return {
      text: (el.textContent || "").trim(),
      cls: String(el.className || "").trim(),
      w: Math.round(b.width * 10) / 10,
      h: Math.round(b.height * 10) / 10,
      right: Math.round(b.right * 10) / 10,
    };
  });
  const allSm = [...document.querySelectorAll(".p-hub .btn.btn-sm")].filter(vis).map((el) => {
    const b = el.getBoundingClientRect();
    return { text: (el.textContent || "").trim(), w: Math.round(b.width * 10) / 10, h: Math.round(b.height * 10) / 10 };
  });
  return {
    tap,
    clientWidth: W,
    pageX: document.documentElement.scrollWidth - W,
    buttons,
    allSm,
  };
})()`;

const { s3bRig } = await import(REPO + "/tests/helpers/hub-s3b-rig.ts");
const { provisionHubIdentity } = await import(REPO + "/src/hub/tls.ts");

const server = createServer();
const keys = mkdtempSync(join(OUT, ".keys-")); chmodSync(keys, 0o700);
const port = await listenLoopback(server, { port: 0 }), origin = `https://127.0.0.1:${port}`;
await provisionHubIdentity({ home: keys, memberOrigin: origin });
server.setSecureContext({ key: readFileSync(join(keys, "hub/keys/tls-key.pem")), cert: readFileSync(join(keys, "hub/keys/tls-cert.pem")) });

const rig = await s3bRig({ webOrigin: origin });
server.on("request", (req, res) => { if (!rig.http.handle(req, res)) { res.writeHead(404); res.end(); } });

const olivia = rig.addPerson("olivia", "Olivia Chen");
const fleetId = randomUUID(), link = rig.link(fleetId, olivia), exposureId = randomUUID();
await rig.http.receive(rig.frame("exposure.snapshot", {
  revision: 1,
  exposures: [{
    id: exposureId,
    fleetId,
    owner: olivia,
    displayName: "Demo Agent",
    revision: 1,
    state: "published",
    dataViewId: "agent",
    allowedTools: [],
    policyDigest: "b".repeat(64),
  }],
}, link) as never, link);
const owner = await rig.signIn("olivia");

const PAIRINGS_PAYLOAD = {
  pairings: [{
    id: "p-example-1",
    label: "Example Workstation",
    fingerprint: "ab".repeat(32),
    expiresAt: Date.now() + 300_000,
    ownerConfirmed: false,
    adminApproved: false,
    kind: "manual",
  }],
  unused: [{
    id: "u-example-1",
    label: "Spare Laptop",
    expiresAt: Date.now() + 300_000,
  }],
};

const pw = createRequire(PW + "/")("playwright-core");
const browser = await pw.chromium.launch({
  headless: true,
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : {}),
  args: ["--no-sandbox"],
});

const checks: Record<string, unknown> = {};
const fail: string[] = [];
const check = (name: string, ok: boolean, detail?: unknown) => {
  checks[name] = ok ? "PASS" : { FAIL: detail ?? true };
  if (!ok) fail.push(name);
};
const measured: Record<string, unknown> = {};

try {
  for (const c of CASES) {
    const isPhone = c.device === "phone";
    const ctx = await browser.newContext({
      viewport: c.viewport,
      colorScheme: c.theme,
      locale: c.lang === "zh-TW" ? "zh-TW" : "en-US",
      ignoreHTTPSErrors: true,
      isMobile: isPhone,
      hasTouch: isPhone,
    });
    const [cookieName, cookieVal] = owner.cookie.split("=");
    await ctx.addCookies([{ name: cookieName, value: cookieVal, url: origin, httpOnly: true, secure: true }]);
    await ctx.addInitScript({
      content: `globalThis.__name ??= (fn) => fn;
        try { localStorage.setItem("agend_lang", ${JSON.stringify(c.lang)}); localStorage.setItem("agend_theme", ${JSON.stringify(c.theme)}); localStorage.setItem("agend_tour_done", "1"); } catch {}
        window.__csp = [];
        document.addEventListener("securitypolicyviolation", (e) => window.__csp.push(e.violatedDirective + " " + (e.blockedURI || "")));`,
    });
    const page = await ctx.newPage();
    const errs: string[] = [];
    page.on("pageerror", (e: any) => errs.push(String(e).slice(0, 200)));
    page.setDefaultTimeout(15000);
    try {
      await page.route("**/hub/v1/pairings", (route: any) => route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(PAIRINGS_PAYLOAD),
      }));
      await page.goto(origin + "/ui/hub/exposures");
      const drawn = await page.waitForSelector(".hub-pairing-buttons .btn-sm", { timeout: 15000 }).then(() => true, () => false);
      if (drawn) await page.locator(".hub-pairings").scrollIntoViewIfNeeded();
      await page.waitForTimeout(400);
      // Capture screenshot before assertions.
      await page.screenshot({ path: join(OUT, `${c.name}-owner-pairings.png`), fullPage: true });
      check(`${c.name}:drawn`, drawn, { drawn, errs });
      if (!drawn) continue;

      const m = await page.evaluate(MEASURE_EXPR) as {
        tap: number;
        clientWidth: number;
        pageX: number;
        buttons: Array<{ text: string; cls: string; w: number; h: number; right: number }>;
        allSm: Array<{ text: string; w: number; h: number }>;
      };
      measured[c.name] = m;
      const csp = await page.evaluate("window.__csp || []") as string[];

      check(`${c.name}:pairing-buttons-present`, m.buttons.length >= 3, { count: m.buttons.length, buttons: m.buttons });
      check(`${c.name}:overflow`, m.pageX <= 0 && m.buttons.every((b) => b.right <= m.clientWidth + 1), {
        pageX: m.pageX,
        clientWidth: m.clientWidth,
        buttons: m.buttons,
      });
      if (isPhone) {
        check(`${c.name}:phone-tap-target`, m.allSm.length >= 3 && m.allSm.every((b) => b.h >= m.tap - 0.5 && b.w >= m.tap - 0.5), {
          tap: m.tap,
          allSm: m.allSm,
        });
      } else {
        check(`${c.name}:desktop-density-unchanged`, m.buttons.length >= 3 && m.buttons.every((b) => b.h >= 29 && b.h <= 32), {
          buttons: m.buttons,
        });
      }
      check(`${c.name}:no-errors`, errs.length === 0 && csp.length === 0, { errs, csp });
    } finally {
      await ctx.close();
    }
  }
} catch (e) {
  fail.push(`exception: ${(e as Error).message}`);
  checks.exception = String((e as Error).stack || e).slice(0, 1500);
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise<void>((res) => server.close(() => res()));
  await rig.close();
  rmSync(keys, { recursive: true, force: true });
  writeFileSync(join(OUT, "metrics.json"), JSON.stringify({ scriptSha256, checks, measured }, null, 2) + "\n");
  const failed = Object.fromEntries(Object.entries(checks).filter(([, v]) => v !== "PASS"));
  console.log(JSON.stringify(failed, null, 2));
  console.log(`${Object.keys(checks).length} checks; ` + (fail.length ? `FAIL ${fail.length}: ${fail.join(", ")}` : "ALL PASS"));
  process.exit(fail.length ? 1 : 0);
}
