import { afterEach, beforeAll, expect, it, vi } from "vitest";
import { page, h, type AppPage } from "./helpers/app-harness.js";
import { fire } from "./helpers/mini-dom.js";
let picker: any, i18n: any;
const pages: AppPage[] = [];
beforeAll(async () => { const p = page(); picker = await import("/ui/js/hub-room-new.js"); i18n = await import("/assets/app-i18n.js"); p.restore(); });
afterEach(async () => { for (const p of pages.splice(0)) { await p.unmount(); p.restore(); } i18n.setLang("en", { store: false }); });
it.each(["en", "zh-TW"])("offers the same owner action before either invitation, then shows waiting only after selection (%s)", async lang => {
  const c = { roomCandidates: vi.fn(async () => ({ ok: true, candidates: [
    { kind: "agent", id: "askable", name: "Example known helper", mine: false, owner: { name: "Example owner" }, intro: "Explains documents" },
    { kind: "agent", id: "findable", name: "Example discovered helper", mine: false, discoverable: true, owner: { name: "Example owner" }, intro: "Tracks releases" },
  ] })) }, changed = vi.fn(), p = page(); pages.push(p); i18n.setLang(lang, { store: false });
  await p.mount(h(picker.RoomPicker, { client: c, kinds: ["agent"], picked: [], onChange: changed, id: "pick", label: "Add agents" }));
  const input = p.root.querySelector("input"); input.value = "Example"; fire(input, "input");
  await vi.waitFor(() => expect(p.root.querySelectorAll('[role="option"]').length).toBe(2));
  const buttons = p.root.querySelectorAll('[role="option"]');
  for (const button of buttons) {
    expect(button.querySelector(".hub-room-agent-title").textContent).toContain("Example owner");
    expect(button.querySelector(".hub-room-agent-intro")).toBeTruthy();
    expect(button.querySelector(".hub-room-agent-action.btn")).toBeTruthy();
    expect(button.querySelectorAll("button")).toHaveLength(0);
    expect(button.querySelector(".hub-room-agent-action").textContent).toBe(lang === "en" ? "Ask Example owner" : "請 Example owner 加入");
    expect(button.getAttribute("aria-label")).toBe(lang === "en"
      ? `Ask Example owner to add ${button === buttons[0] ? "Example known helper" : "Example discovered helper"} to this room`
      : `請 Example owner 把 ${button === buttons[0] ? "Example known helper" : "Example discovered helper"} 加入這個房間`);
  }
  const waiting = lang === "en" ? "Invite · waiting for the owner" : "邀請 · 等擁有者同意";
  expect(p.root.textContent).not.toContain(waiting);
  expect(buttons[1].textContent).toContain("Tracks releases");
  fire(buttons[1], "click"); expect(changed).toHaveBeenCalledWith([expect.objectContaining({ id: "findable", mine: false })]);
  await p.mount(h(picker.RoomPicker, { client: c, kinds: ["agent"], picked: changed.mock.calls[0][0], onChange: changed, id: "pick", label: "Add agents" }));
  expect(p.root.querySelector(".hub-room-tags").textContent).toContain(waiting);
});
