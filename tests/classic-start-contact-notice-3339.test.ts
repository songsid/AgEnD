import { afterEach, expect, it } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { setLocale } from "../src/locale.js";

const homes: string[] = [];
afterEach(() => {
  setLocale("en");
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function rig() {
  const events: string[] = [];
  const adapter = { id: "fake-adapter", type: "telegram" };
  const home = mkdtempSync(join(tmpdir(), "agend-3339-"));
  homes.push(home);
  const state = Object.assign(new FleetManager(home), {
    adapter,
    validateClassicStart: () => undefined,
    getMissingBackendWarning: () => undefined,
    handleClassicStart: async () => { events.push("registered"); return "Started"; },
    isBackendInstalled: () => true,
  }) as any;
  const respond = async (text: string) => { events.push(text); return "fake-message"; };
  return { state, events, respond, adapter };
}
async function pickRestricted(state: any, userId = "fake-admin") {
  const nonce = [...state.pendingNonceButtons.keys()].at(-1);
  const pending = state.pendingNonceButtons.get(nonce);
  await state.handleClassicModeSelection({
    callbackData: `classic-mode:${nonce}:restricted`,
    chatId: "fake-room", messageId: "menu", userId,
  });
  clearTimeout(pending?.timer);
}
for (const locale of ["en", "zh-TW"] as const) {
  const phrase = locale === "en" ? "only contact approval applies" : "只有聯絡申請需要核准";
  it(`${locale}: the Discord start choice discloses fallback before creating the restricted room`, async () => {
    setLocale(locale);
    const { state, events, respond } = rig();
    const respondButtons = async (text: string, choices: { id: string }[]) => {
      events.push(text);
      events.push(choices.map((choice) => choice.id).join(" "));
      return "menu";
    };
    await state.handleClassicStartSlashCore({ channelId: "fake-room", channelName: "fake-room", userId: "fake-admin", options: { backend: "codex" }, respond, respondButtons }, "fake-adapter");
    expect(events[0]).toContain(phrase);
    expect(events).not.toContain("registered");
    await pickRestricted(state);
    expect(events.filter((value) => value === "registered")).toHaveLength(1);
    expect(events.indexOf("registered")).toBeGreaterThan(events.findIndex((value) => String(value).includes(phrase)));
  });
  it(`${locale}: the backend chooser discloses fallback before creating the restricted room`, async () => {
    setLocale(locale);
    const { state, events, respond, adapter } = rig();
    const showMenu = async (text: string, choices: { id: string }[]) => {
      events.push(text);
      events.push(choices.map((choice) => choice.id).join(" "));
      return "menu";
    };
    Object.assign(adapter, { promptUser: (_chat: string, text: string, choices: { id: string }[]) => showMenu(text, choices) });
    await state.beginClassicBackendSelection({
      channelId: "fake-room", channelName: "fake-room", userId: "fake-admin", respond,
    }, adapter);
    const backend = events.flatMap(line => line.split(" ")).find(id => /^classic-backend:.*:codex$/.test(id))!;
    await state.handleClassicBackendSelection({ callbackData: backend, chatId: "fake-room", messageId: "menu", userId: "fake-admin" });
    expect(events.some(value => value.includes(phrase))).toBe(true);
    expect(events).not.toContain("registered");
    expect(state.pendingNonceButtons.has(backend.split(":")[1])).toBe(false);
    await pickRestricted(state);
    expect(events.filter(value => value === "registered")).toHaveLength(1);
  });
}
