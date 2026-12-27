/**
 * M-5731 (Prism on #6055): the first moments of a page, before the host's preferences are there. This browser may still keep an
 * admin's arrangement (agend_nav_groups): a guest, or a reader who isn't signed in, must never see its groups' names.
 * Each case loads the modules again, as a page load does; so this file is apart from sidebar-arrange-m5731.test.ts.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { installDom, settle } from "./helpers/mini-dom.js";

const SECRET = "Merger talks";
const kept = { agend_tour_done: "1", agend_nav_groups: JSON.stringify({ own: [{ id: "k3", name: SECRET }], placed: [{ name: "a", group: "\u0001own:k3" }] }) };
const ITEMS = [{ name: "a", backend: "codex", status: "running", tags: ["ops"] }, { name: "b", backend: "codex", status: "running", tags: ["ops"] }];
let done: (() => void) | null = null;
const realFetch = globalThis.fetch;
afterEach(() => { done?.(); done = null; globalThis.fetch = realFetch; });

async function load(tier: "admin" | "guest", viewOnly = false) {
  const p = installDom({ url: "http://127.0.0.1:19280/ui", storage: kept } as any) as any;
  globalThis.fetch = (() => new Promise(() => {})) as any;       // the host's answer hasn't come
  if (tier === "guest") p.document.body.dataset.tier = "guest";
  const root = p.document.createElement("div"); p.document.body.appendChild(root);
  vi.resetModules();
  const preact = await import("/assets/preact.module.js") as any;
  preact.options.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 0);
  const nav = await import("/assets/instance-nav.js") as any;
  preact.render(preact.h(nav.InstanceNav, { route: { panel: viewOnly ? "view" : "chat", instance: "b" }, items: ITEMS, loaded: true, viewOnly }), root);
  await settle(4);
  done = () => { preact.render(null, root); p.restore(); };
  return { root, nav, p, rows: () => [...root.querySelectorAll("[data-agent-row]")].map((r: any) => r.getAttribute("data-agent-row")) };
}

describe("an arrangement an admin's page left in this browser", () => {
  it("control: an admin's own page shows it at once (so the test can tell)", async () => {
    const { root } = await load("admin"); expect(root.textContent).toContain(SECRET);
  });
  it("a guest's page never does: the automatic groups, nothing of the admin's", async () => {
    const { root, rows, nav } = await load("guest");
    expect(root.textContent).not.toContain(SECRET);
    expect([rows(), JSON.stringify(nav.navStore.get().groups.own)]).toEqual([["a", "b"], "[]"]);
  });
  it("nor does the page of a reader who isn't signed in; what is kept in the browser stays as it was", async () => {
    const { root, rows, p } = await load("admin", true);
    expect(root.textContent).not.toContain(SECRET); expect(rows()).toEqual(["a", "b"]);
    expect(p.storage.get("agend_nav_groups")).toBe(kept.agend_nav_groups);
  });
});
