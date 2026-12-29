/** M-5830: 「標註」 is never silent: it shows that it is loading, and an editor that never arrives is said, not waited for without end. */
import { afterEach, expect, it, vi } from "vitest";
import { h, page, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

vi.mock("../src/ui/shared/image-annotate.js", () => new Promise(() => {}));                 // asked for, and no answer
let p: AppPage | null = null;
afterEach(async () => { vi.useRealTimers(); await p?.unmount(); p?.restore(); p = null; });

it("busy while it loads, one request however often it is pressed, then the notice", async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" });
  const lb = await import("/assets/image-lightbox.js" as string), said: string[] = [];
  const a = p.document.createElement("a"); a.setAttribute("href", "/ui/file/0123456789abcdef0123456789abcdef");
  lb.openLightbox([a], a, { targets: [{ key: "self", label: "Quote to agent", quote: () => true }], notice: (text: string) => said.push(text) });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const drawn = p.mount(h(lb.LightboxHost, {})); await vi.advanceTimersByTimeAsync(20); await drawn;
  const button = () => p!.root.querySelector(".lb-annotate") as any;
  expect(button().disabled).toBeFalsy(); fire(button(), "click"); await vi.advanceTimersByTimeAsync(10);
  expect([button().disabled, button().getAttribute("aria-busy")]).toEqual([true, "true"]); expect(said).toEqual([]);
  fire(button(), "click"); await vi.advanceTimersByTimeAsync(10_000);
  expect(said).toEqual(["The annotation tools could not be loaded. Reload this page to try again."]); expect(button().disabled).toBeFalsy();
  lb.closeLightbox(); vi.useRealTimers();
});
