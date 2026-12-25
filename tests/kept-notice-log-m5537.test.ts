/**
 * M-5537: a message kept for the owner can name an agent's secrets ("m1: replaced api-key"). The log says that it was
 * sent, refused or is still waiting, but never holds its text. Real FleetManager, adapters with a stubbed sendText.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { inspect } from "node:util";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";

const NAME = "fixture-deploy-key", TEXTS = [`🔒 AgEnD took over the secrets:\nm1: replaced ${NAME}`, `🔒 m1 split "${NAME}" into 2 fields: ${NAME}-user, ${NAME}-password`];
const GENERAL = { gen: { general_topic: true, topic_id: "42" } };
/** As grammY's GrammyError: the request, with the whole text, hangs on the error object. */
const refused = (text: string) => Object.assign(new Error("Call to 'sendMessage' failed! (403: Forbidden)"), { payload: { chat_id: "-100777", text } });

describe("M-5537: a message kept for the owner never reaches the log with its text", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agend-5537-")); });
  afterEach(() => { vi.restoreAllMocks(); rmSync(dir, { recursive: true, force: true }); });

  function fleet(instances: Record<string, unknown>, send: ((text: string) => Promise<unknown>) | null) {
    const fm = new FleetManager(dir) as any, lines: Array<[string, string]> = [], sent: string[] = [];
    const cfg = { id: "telegram", type: "telegram", mode: "topic", group_id: "-100777" };
    fm.fleetConfig = { defaults: {}, channels: [cfg], instances };
    if (send) {
      fm.worlds.set(cfg.id, { id: cfg.id, adapter: { id: cfg.id, sendText: (_chat: string, text: string) => { sent.push(text); return send(text); } }, channelConfig: cfg, groupId: cfg.group_id });
      fm.adapter = fm.worlds.get(cfg.id).adapter;
    }
    for (const level of ["trace", "debug", "info", "warn", "error"]) vi.spyOn(fm.logger, level).mockImplementation((...args: unknown[]) => { lines.push([String(args.find(a => typeof a === "string")), inspect(args, { depth: 8, maxStringLength: null })]); });
    return { fm, sent, lines };
  }
  const flush = () => new Promise(r => setImmediate(r));

  it.each([
    ["no chat connection yet, as at every start", GENERAL, null, "Fleet error could not be delivered (no adapter or no target yet) — not consuming the throttle window"],
    ["taken by General's topic", GENERAL, async () => ({}), "Notice delivered"],
    ["refused by General's topic", GENERAL, async (text: string) => { throw refused(text); }, "Failed to send instance topic notification"],
    ["taken by the channel, without a General", {}, async () => ({}), "Fleet notice delivered"],
    ["refused by the channel, without a General", {}, async (text: string) => { throw refused(text); }, "Failed to send fleet error notification"],
  ] as const)("%s", async (_what, instances, send, message) => {
    const { fm, sent, lines } = fleet(instances, send);
    for (const text of TEXTS) fm.deliverOwnerNotice(text);
    await flush(); clearTimeout(fm.ownerNoticeTimer);
    expect(lines.filter(([said]) => said === message), "the log still says what happened").toHaveLength(TEXTS.length);
    expect(lines.map(([, line]) => line).join("\n")).not.toContain(NAME);
    if (send) expect(sent).toEqual(TEXTS);   // the owner's own copy has the names
  });

  it("control: any other notice still shows its first line, and an error in full", async () => {
    const ok = fleet(GENERAL, async () => ({})); ok.fm.notifyFleetError("⚠️ something stopped\nmore"); await flush();
    expect(ok.lines.find(([said]) => said === "Notice delivered")?.[1]).toContain("⚠️ something stopped");
    const none = fleet(GENERAL, null); none.fm.notifyFleetError("⚠️ something stopped");
    expect(none.lines.some(([, line]) => line.includes("⚠️ something stopped"))).toBe(true);
    const no = fleet({}, async text => { throw refused(text); }); no.fm.notifyFleetError("⚠️ something stopped"); await flush();
    expect(no.lines.find(([said]) => said === "Failed to send fleet error notification")?.[1]).toContain("payload");
  });
});
