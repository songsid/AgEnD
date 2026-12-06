import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, settle, type AppPage } from "./helpers/app-harness.js";

let store: any, connection: any, client: any;
const pages: AppPage[] = [];
beforeAll(async () => {
  const frame = page();
  store = await import("/assets/app-store.js");
  connection = await import("/ui/js/settings-hub.js");
  client = await import("/ui/js/hub-client.js");
  frame.restore();
});
afterEach(async () => {
  for (const frame of pages.splice(0)) { await frame.unmount(); frame.restore(); }
  client.setHubClient(null);
  vi.restoreAllMocks();
});
async function mount(component: any) {
  const frame = page();
  pages.push(frame);
  await frame.mount(h(component));
  await settle(12);
  return frame;
}
const paired = { state: "paired", link: "online", hub: { hubId: "11111111-2222-4333-8444-555555555555", name: "Example Hub", memberOrigin: "https://hub.example.com", webOrigin: "https://hub.example.com", fingerprint: { kind: "hub-key", digest: "a".repeat(64) } } };
async function mountConnection(pairing: any) {
  client.setHubClient({ stub: false, pairing: async () => pairing, subscribe: () => () => {},
    exposures: async () => [{ agent: "Docs", display: "Documents", revision: 0, state: "withdrawn", enforceable: true }], setExposed: vi.fn() });
  return mount(connection.HubConnectCard);
}
it("keeps individual Fleet Share controls while removing the Hub-page switch", async () => {
  const frame = await mountConnection(paired), section = frame.root.querySelector(".hub-exposures");
  expect(section?.querySelector("#hubShareFromHub")).toBeNull();
  expect(section?.querySelector(".hub-exposure-main")?.textContent).toContain("Documents");
  expect(section?.querySelector(".hub-exposure input")).toBeTruthy();
});
const at = 1_800_000_000_000;
const value = () => ({ key: "a".repeat(64), byName: "Owner", hubName: "Demo Hub", at, undoUntil: at + 86_400_000, version: 2, state: "complete",
  rows: [{ name: "Documents", kind: "classic-room", action: "share", state: "shared" }] });
it("updates the same notice id on SSE and ignores older stages, while ordinary duplicate notices stay unchanged", () => {
  vi.spyOn(Date, "now").mockReturnValue(at);
  const first = { id: 1, at, text: "Pending", hubSharing: { ...value(), version: 1, state: "pending" } };
  const current = { enabled: true, seen: 0, unread: 1, items: [first] }, next = { ...first, text: "Shared", hubSharing: value() };
  const updated = store.addNotice(current, next);
  expect(updated.items).toEqual([next]); expect(store.addNotice(updated, first)).toBe(updated);
  expect(store.addNotice({ ...current, items: [{ id: 1, text: "Routine" }] }, { id: 1, text: "Other" }).items[0].text).toBe("Routine");
});
