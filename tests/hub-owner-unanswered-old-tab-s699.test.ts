/** S-699 (Lumen, #5925): a tab from before the upgrade keeps its own shell, whose title for a Needs you item takes no values, and loads this panel. */
import { afterEach, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";
vi.mock("/assets/app-needs.js", async original => { const i18n = await import("/assets/app-i18n.js" as string);
  return { ...await original<Record<string, unknown>>(), reasonText: (item: any) => i18n.t(`app.needs_reason_${item.reason}`) }; });
let p: AppPage | undefined;
afterEach(async () => { await p?.unmount(); p?.restore(); p = undefined; });

it("the item's title has its number and its time", async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/needs" }); const since = new Date(2026, 11, 22, 9, 10).getTime();
  const { appStore } = await import("/assets/app-store.js" as string); (await import("/assets/app-nav.js" as string)).startRouter(p.window); const { NeedsPanel } = await import("/ui/js/panel-needs.js" as string);
  appStore.set({ ready: true, needsLoaded: true, proposals: [], instances: [{ name: "notes" }], needs: [{ id: `hub-unanswered:notes:${since}`, type: "hub", instance: "notes", reason: "hub_unanswered", since, hubUnanswered: { count: 8 } }] });
  await p.mount(h(NeedsPanel, { navKey: "needs:|1|en" })); await settle(5); const text = p.root.textContent;
  expect(text).toMatch(/Hasn't answered the last 8 questions from Hub rooms, since Dec 22, 9:10.AM/); expect(text).not.toContain("{0}"); expect(text).toContain("Send it a message to see if it responds.");
});
