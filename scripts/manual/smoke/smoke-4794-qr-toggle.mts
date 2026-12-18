// M-4794: the quick-replies fold button, open and closed, on the shared fixture (no fleet start, no CLI, no account).
// For desk 1366 and phone 390, light and dark: the dock with the chips open, then folded. Measures, in each state:
//   - the heights of the quick-replies line, the shortcuts row, the composer box and the whole dock;
//   - the chevron's centre against its circle's centre (px), and its colour and painted size.
// Output: 4794/<case>-{open,closed}.png (the dock, cropped) and result.json.
//   PW_DIR=… REPO=<checkout> OUT=<dir> HP=<port> npx --prefix <checkout> tsx scripts/manual/smoke/smoke-4794-qr-toggle.mts
import { writeFileSync } from "node:fs";
import { bootFixture, freshPage, mounted, shotPath } from "../smoke-fixture/index.mts";

const fx = await bootFixture({ port: Number(process.env.HP ?? 48794), instances: 2 });
const fm = fx.fm;
const template = fx.instances.find((i: any) => !i.general)!.name;
const name = "demo-agent";
fm.fleetConfig.instances[name] = { ...fm.fleetConfig.instances[template], display_name: "Demo agent", description: "Quick replies fixture" };
delete fm.fleetConfig.instances[template];
fm.instanceIpcClients.set(name, { connected: true, send() { return true; } });
fm.getInstanceStatus = () => "running";
// Seeded after each case's freshPage (which refuses a store that is not at its defaults), forgotten after the case.
const REPLIES = ["Looks good, ship it", "Please add a test", "Run the full suite"];

const r: any = { cases: {} };
// In-page code as a string (see README): tsx would wrap named functions in a helper (__name) the page does not have.
const MEASURE = `(() => {
  const box = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { top: Math.round(b.top * 10) / 10, height: Math.round(b.height * 10) / 10 }; };
  const fold = document.querySelector(".qr-fold"), icon = fold ? fold.querySelector("svg") : null;
  let i = icon ? icon.getBoundingClientRect() : undefined;
  if (fold && !icon) { const range = document.createRange(); range.selectNodeContents(fold); i = range.getBoundingClientRect(); }
  const f = fold ? fold.getBoundingClientRect() : undefined, cs = fold ? getComputedStyle(icon || fold) : null;
  return {
    expanded: fold ? fold.getAttribute("aria-expanded") : null,
    line: box(".qr-line"), shortcuts: box(".composer-shortcuts"), composerBox: box(".composer-box"), dock: box(".dock"),
    chevron: f && i ? { dx: Math.round(((i.left + i.width / 2) - (f.left + f.width / 2)) * 10) / 10, dy: Math.round(((i.top + i.height / 2) - (f.top + f.height / 2)) * 10) / 10,
      size: [Math.round(i.width), Math.round(i.height)], button: [Math.round(f.width), Math.round(f.height)], color: cs.color, transform: cs.transform } : null,
  };
})()`;
const measure = (page: any) => page.evaluate(MEASURE);

for (const device of ["desk", "phone"] as const) for (const theme of ["light", "dark"] as const) {
  const c = { device, theme, lang: "en" } as const;
  const tag = `${device}-${theme}`, res: any = (r.cases[tag] = {});
  const p = await freshPage(fx, c);
  const page = p.page;
  try {
    fm.webPrefs.updateReplies(`agent:${name}`, REPLIES);
    await page.reload();
    res.mounted = await mounted(page);
    if (device === "phone") await page.locator("#main button.only-narrow").click();
    await page.locator(`a[href="/ui/chat/${encodeURIComponent(name)}"]`).first().click();
    await page.locator("#msgIn").waitFor();
    await page.locator(".qr-fold").waitFor();
    await page.waitForTimeout(600);
    const dock = page.locator(".dock").first();
    const shot = async (label: string) => {
      const b = await dock.boundingBox();
      await page.screenshot({ path: shotPath("4794", tag, label), caret: "initial", clip: { x: 0, y: Math.max(0, b.y - 8), width: page.viewportSize().width, height: b.height + 16 } });
    };
    // The fold starts open (the chips shown); fold it, then unfold it again to prove the round trip.
    res.open = await measure(page); await shot("open");
    await page.locator(".qr-fold").click(); await page.waitForTimeout(400);
    res.closed = await measure(page); await shot("closed");
    await page.locator(".qr-fold").click(); await page.waitForTimeout(400);
    res.reopened = await measure(page);
    const same = (k: string) => res.open[k]?.height === res.closed[k]?.height;
    res.heightsEqual = { line: same("line"), shortcuts: same("shortcuts"), composerBox: same("composerBox"), dock: same("dock"),
      composerTop: res.open.composerBox?.top === res.closed.composerBox?.top };
    res.chevronCentred = [res.open, res.closed].every((s: any) => s.chevron && Math.abs(s.chevron.dx) <= 0.6 && Math.abs(s.chevron.dy) <= 0.6);
    res.sameIcon = !!res.open.chevron && !!res.closed.chevron && res.open.chevron.color === res.closed.chevron.color && String(res.open.chevron.size) === String(res.closed.chevron.size);
    res.errors = p.errors;
  } catch (e: any) { res.error = String(e?.stack ?? e); }
  finally {
    await p.ctx.close();
    // Back to defaults for the next case's freshPage: a null value resets the key (an empty map would still be "set").
    fm.webPrefs.writeForViewer("operator", new Map([["chat.quickReplies", null]]));
    res.prefsResetAfter = Object.keys(fm.webPrefs.readForViewer(null)?.values ?? {});
  }
}
writeFileSync(shotPath("4794", "all", "result").replace(/\.png$/, ".json"), JSON.stringify(r, null, 1));
console.log(JSON.stringify(r, null, 1));
await fx.close();
