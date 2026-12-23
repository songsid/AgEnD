// #5733 (M-5095): the idle reminder's Discord buttons in a sub-topic's thread — Keep open / Archive now, Fleet admins only.
import { describe, expect, it, vi } from "vitest";
import { nativeHumanOrigin } from "../src/human-delivery-receipts.js";
import { answerIdleReminder, sendIdleReminder, settleIdleReminder, IDLE_REMINDER_PREFIX } from "../src/sub-topic-idle-discord.js";
import { PROPOSAL_PREFIX } from "../src/sub-topic-proposal-discord.js";
import { setLocale } from "../src/locale.js";

const guild = "101", thread = "202", message = "303";
const card = { adapterId: "primary", chatId: guild, threadId: thread, messageId: message };

function setup(opts: { bound?: boolean } = {}) {
  setLocale("en");
  const adapter = { id: "primary", type: "discord", sendText: vi.fn(async () => ({ messageId: message })), editMessageRemoveButtons: vi.fn(async () => {}) };
  const ctl = {
    idleReminderOf: vi.fn((child: string) => child === "dev-sub1" && opts.bound !== false ? { title: "Watch the service", message: card } : null),
    setKeepOpen: vi.fn(() => ({ ok: true })),
    close: vi.fn(() => ({ ok: true })),
  };
  const route = { adapter, chatId: guild, threadId: thread };
  const click = async (action: string, user = "1", admin = true, more: Record<string, unknown> = {}) => {
    const ack = vi.fn();
    const humanOrigin = nativeHumanOrigin("discord", "primary", user, "Operator", false, null,
      { anchor: message, event: "event" }, { kind: "guild", id: guild, roomId: thread });
    await answerIdleReminder(ctl as never, { chatId: guild, threadId: thread, messageId: message, callbackData: IDLE_REMINDER_PREFIX + "dev-sub1:" + action,
      userId: user, humanOrigin, clickedButtonPresent: true, ack, ...more } as never, "primary", adapter as never, () => route as never, () => admin);
    return ack.mock.calls[0]?.[0];
  };
  return { adapter, ctl, route, click };
}

describe("#5733 idle reminder on Discord", () => {
  it("posts the reminder with its two buttons under its own prefix (never the proposal's) and returns the binding", async () => {
    const { adapter, route } = setup();
    expect(IDLE_REMINDER_PREFIX.startsWith(PROPOSAL_PREFIX)).toBe(false);
    expect(await sendIdleReminder("dev-sub1", "Watch the service", route as never)).toEqual(card);
    const [where, text, opts] = adapter.sendText.mock.calls[0] as unknown as [string, string, Record<string, unknown>];
    expect(where).toBe(guild);
    expect(text).toBe("Watch the service has been idle for 6 days and will be archived in about a day. Keep it open, or archive it now. A new message also restarts the 7 days.");
    expect(opts).toMatchObject({ threadId: thread, allowedMentions: { parse: [] },
      replyButtons: [{ id: "subtopicidle:dev-sub1:keep", label: "Keep open" }, { id: "subtopicidle:dev-sub1:archive", label: "Archive now" }] });
  });

  it("Keep open and Archive now from a Fleet admin on the bound message", async () => {
    const a = setup();
    expect(await a.click("keep")).toBeUndefined();
    expect(a.ctl.setKeepOpen).toHaveBeenCalledWith("dev-sub1", true);
    const b = setup();
    expect(await b.click("archive")).toBe("Watch the service: archiving.");
    expect(b.ctl.close).toHaveBeenCalledWith("dev-sub1");
  });

  it("refuses anyone but a Fleet admin, and a click on any other message or after it was answered", async () => {
    const a = setup();
    expect(await a.click("keep", "1", false)).toBe("Only a Fleet admin can do this.");
    expect(await a.click("keep", "1", true, { messageId: "999" })).toBe("Only a Fleet admin can do this.");   // the origin's anchor no longer matches
    expect(await a.click("keep", "1", true, { clickedButtonPresent: false })).toBe("This reminder no longer applies.");
    expect(a.ctl.setKeepOpen).not.toHaveBeenCalled();
    const gone = setup({ bound: false });
    expect(await gone.click("archive")).toBe("This reminder no longer applies.");
    expect(gone.ctl.close).not.toHaveBeenCalled();
  });

  it("settling: Kept open replaces the text; an archive keeps the reminder's text; both take the buttons off", async () => {
    const { adapter, route } = setup();
    await settleIdleReminder("Watch the service", card, "kept", route as never);
    await settleIdleReminder("Watch the service", card, "archived", route as never);
    await settleIdleReminder("Watch the service", card, "kept", { ...route, threadId: "other" } as never);
    expect(adapter.editMessageRemoveButtons.mock.calls).toEqual([
      [guild, message, "Watch the service: kept open.", thread],
      [guild, message, "Watch the service has been idle for 6 days and will be archived in about a day. Keep it open, or archive it now. A new message also restarts the 7 days.", thread],
    ]);
  });
});
