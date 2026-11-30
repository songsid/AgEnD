// M-3951: the Fleet chat's own delivery marks, for a side-by-side with the Hub's 1:1 chat (smoke-hub-direct-ticks-m3951).
// Real app on a scratch FleetManager (smoke-fixture): no Fleet start, backend, model turn or external request. Two web
// messages of mine are recorded the way the web chat records them, one marked "processing" (✓) and one "delivered" (✓✓),
// then the chat page is captured. Records where the mark sits: inside the message's meta line, after its time, above the
// body, as the shared thread draws it for the Hub too.
//   REPO=<checkout> PW_DIR=<dir with playwright-core> CHROME=<chrome> HP=0 OUT=<dir> npx tsx scripts/manual/smoke/smoke-fleet-chat-ticks-m3951.mts
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { bootFixture, matrix, caseName } from "../smoke-fixture/index.mts";

const out = process.env.OUT ?? ".artifacts/m3951/fleet-chat";
mkdirSync(out, { recursive: true });
const fx = await bootFixture({ port: Number(process.env.HP ?? 0), instances: 3, classic: false });
const results: any[] = [];
try {
  const fm: any = fx.fm, name = fx.instances.find(i => !i.general)!.name;
  const mine = (text: string, delivery: "processing" | "delivered") => {
    const messageId = randomUUID();
    fm.emitSseEvent("message", { instance: name, sender: "Reader", text, ts: new Date().toISOString(), messageId, role: "user" });
    fm.reportWebDelivery(name, messageId, delivery);
  };
  mine("Can you summarise yesterday's release notes in three lines?", "delivered");
  mine("And list the open questions after that.", "processing");
  for (const c of matrix("desk-light-en,desk-dark-zh-TW,phone-light-zh-TW,phone-dark-en")) {
    const { ctx, page } = await fx.page(c, { path: "/ui/chat/" + encodeURIComponent(name) });
    try {
      await page.locator("#msgIn").waitFor();
      await page.locator(".msg.user .tick").first().waitFor();
      await page.evaluate("new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))");
      const where = await page.evaluate(() => [...document.querySelectorAll(".msg.user")].map((m) => {
        const tick = m.querySelector(".tick"), meta = m.querySelector(".meta"), body = m.querySelector(".body");
        return { mark: tick?.className, inMeta: !!tick && !!meta?.contains(tick), afterTime: tick?.previousElementSibling?.classList.contains("time") ?? false,
          aboveBody: !!meta && !!body && meta.getBoundingClientRect().bottom <= body.getBoundingClientRect().top + 1 };
      }));
      const composer = await page.locator("#msgIn").boundingBox(), vw = page.viewportSize()!.width;
      results.push({ case: caseName(c), where, composerGutter: composer ? { left: Math.round(composer.x), right: Math.round(vw - composer.x - composer.width) } : null });
      await page.screenshot({ path: join(out, "fleet-" + caseName(c) + ".png") });
      if (!where.every(w => w.inMeta && w.afterTime && w.aboveBody)) throw new Error(caseName(c) + ": " + JSON.stringify(where));
    } finally { await ctx.close(); }
  }
} finally {
  writeFileSync(join(out, "checks-fleet-chat.json"), JSON.stringify(results, null, 2));
  await fx.close();
}
console.log(JSON.stringify(results));
