/** A line that shows this browser's sign-in state is drawn while another one's read is on its way. The answer may come after it is drawn and before its effects
 *  run: it was then told to nobody there, and "Not verified · Authorize" never came on that page. */
import { afterEach, expect, it, vi } from "vitest";
import { h, page, settle, type AppPage } from "./helpers/app-harness.js";

let p: AppPage | null = null;
afterEach(async () => { await p?.unmount(); (await import("/assets/web-authorize.js")).resetWebAuthorization(); p?.restore(); p = null; });

it("an answer that comes between a line's drawing and its effects is shown", async () => {
  p = page({ url: "http://127.0.0.1:19280/ui/chat/atlas" }); const auth: any = await import("/assets/web-authorize.js"), { html, useState } = await import("/assets/app-html.js") as any; auth.resetWebAuthorization();
  let answer = (_: unknown) => {}, show = (_: boolean) => {}; const asked = vi.fn(() => new Promise((done) => { answer = done; })); (globalThis as any).fetch = asked;
  // The composer reads first (its 📎 menu); the line comes a moment later. Its drawing answers the read, as a quick server does.
  let drawn = false; const Drawn = () => { if (!drawn) { drawn = true; answer({ ok: true, status: 200, json: async () => ({ state: "none", reason: "not_authorized" }) }); } return null; };
  const Reader = () => { auth.useWebAuthorization({ live: true }); const [on, set] = useState(false); show = set; return on ? html`<div><${auth.ComposerAuth} /><${Drawn} /></div>` : null; };
  await p.mount(h(Reader, {})); await settle(4); expect(asked).toHaveBeenCalledTimes(1);
  show(true); await settle(12); expect(drawn).toBe(true);
  expect(p.root.querySelector(".webauth-row .webauth-ask")?.textContent).toBe("Authorize"); expect(asked).toHaveBeenCalledTimes(1);
});
