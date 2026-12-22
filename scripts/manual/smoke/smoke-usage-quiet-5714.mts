// #5714 on the realistic fixture, in Chromium: the Antigravity row while agy refreshes its own token in place and the
// next usage read fails. The token file is a scratch fixture (no real login); the read is the product's own test seam
// (setUsageProvidersForTests), so no vendor is called. Run it at the base (the "before") and at this branch:
//   PW_DIR=<dir with playwright-core> REPO=<checkout> OUT=<dir> FONTCONFIG_FILE=/etc/fonts/fonts.conf \
//   npx --prefix <checkout> tsx <checkout>/scripts/manual/smoke/smoke-usage-quiet-5714.mts
// Shots per case: 1-read (a good reading), 2-refreshed-then-failed (agy rewrote its token, the next read failed) and,
// where the build has the quiet window, 3-after-15-min (the same failure 15 minutes on: marked, numbers kept).
import { mkdirSync, mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const gemini = mkdtempSync(join(tmpdir(), "smoke-5714-gemini-"));
process.env.GEMINI_HOME = gemini;
const { bootFixture, matrix, caseName, shotPath } = await import("../smoke-fixture/index.mts");
const fx = await bootFixture({ port: Number(process.env.HP ?? 48714) });
const api = await import(process.env.REPO + "/src/usage/usage-api.ts");
const { setUsageProvidersForTests } = await import(process.env.REPO + "/src/usage/providers.ts");

const store = join(gemini, "antigravity-cli");
mkdirSync(store, { recursive: true });
const file = join(store, "antigravity-oauth-token");
// agy writes its token file whole (a new file renamed over the old): a new identity, the same login.
const login = (access: string) => {
  writeFileSync(file + ".tmp", JSON.stringify({ token: { access_token: access, refresh_token: "smoke-5714-refresh-fixture", expiry_date: 1 } }));
  renameSync(file + ".tmp", file);
};
const at = (h: number) => new Date(Date.now() + h * 3600_000).toISOString();
const good = { status: "ok", plan: "Google AI Pro", metrics: [
  { type: "percent", label: "Gemini Models", used: 38, resetsAt: at(3), windowMs: 18e6 },
  { type: "percent", label: "Claude and GPT models", used: 61, resetsAt: at(90), windowMs: 6048e5 },
] };
const failed = { status: "error", error: "Could not reach Antigravity.", metrics: [] };
let next: object = good;
setUsageProvidersForTests([{ id: "antigravity", name: "Antigravity", fetch: async () => next }]);
fx.fm.getActiveUsageProviderIds = () => null;
const quietWindow = typeof api.setUsageMonoClockForTests === "function";
let shift = 0;
if (quietWindow) api.setUsageMonoClockForTests(() => performance.now() + shift);

const chat = `/ui/chat/${encodeURIComponent(fx.instances[0].name)}`;
const rows: Record<string, unknown> = {};
async function shoot(c: any, name: string) {
  const { ctx, page } = await fx.page(c, { path: chat, storage: { agend_usage_rail: "1" } });
  await page.waitForTimeout(1500);
  const rail = page.locator(".u-rail").first();
  rows[`${caseName(c)}-${name}`] = await page.evaluate("(() => { const s = document.querySelector('.u-rail .u-provider'); return s ? s.innerText : null; })()");
  const box = await rail.boundingBox().catch(() => null);
  if (box) await page.screenshot({ path: shotPath("5714-quiet", c, name), clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 520) } });
  await ctx.close();
}
const cases = matrix("desk-light-en,desk-light-zh-TW");
try {
  login("access-1");
  await api.getUsageSnapshot();
  for (const c of cases) await shoot(c, "1-read");
  login("access-2-renewed");
  next = failed;
  await api.getUsageSnapshot(true);
  for (const c of cases) await shoot(c, "2-refreshed-then-failed");
  if (quietWindow) {
    shift = api.QUIET_FAILURE_MS;
    await new Promise((r) => setTimeout(r, 31_000));   // the forced-read floor
    await api.getUsageSnapshot(true);
    for (const c of cases) await shoot(c, "3-after-15-min");
  }
  writeFileSync(join(process.env.OUT!, "5714-quiet", "rows.json"), JSON.stringify({ quietWindow, rows }, null, 2));
  console.log(JSON.stringify({ quietWindow, rows }, null, 2));
} finally { await fx.close(); }
