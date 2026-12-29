/** M-5861: the editor fetched ahead, and no connection: nobody pressed anything yet, so nothing is said until 「標註」 is. */
import { afterEach, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";

const editor = vi.hoisted(() => ({ loads: 0 }));
vi.mock("../src/ui/shared/image-annotate.js", () => { editor.loads++; throw new Error("no connection"); });
let p: AppPage | null = null;
afterEach(async () => { await p?.unmount(); p?.restore(); p = null; });

it("silent as the viewer opens; the press asks and says it", async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); const lb = await import("/assets/image-lightbox.js" as string), a = p.document.createElement("a"); a.setAttribute("href", "/ui/file/0123456789abcdef0123456789abcdef");
  lb.openLightbox([a], a, { targets: [{ key: "self", label: "Quote to agent", quote: () => true }], notice: () => {} }); await p.mount(h(lb.LightboxHost, {}));
  const at = (sel: string) => p!.root.querySelector(sel) as any; await vi.waitFor(() => expect(editor.loads).toBeGreaterThan(0)); await settle(4);
  expect(at(".lb-trouble")).toBeNull(); expect(at(".lb-annotate").disabled).toBeFalsy(); expect(at(".lb-annotate").getAttribute("aria-busy")).toBeNull();
  fire(at(".lb-annotate"), "click"); await vi.waitFor(() => expect(at(".lb-trouble")).not.toBeNull()); lb.closeLightbox();
});
