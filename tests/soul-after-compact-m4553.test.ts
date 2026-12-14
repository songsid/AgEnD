/**
 * M-4553 (#5301): after an agent's conversation is compacted, AgEnD tells it to read its soul.md — an opt-in per agent
 * (`reread_soul_after_compact`, off by default). A system notice through the normal delivery path (it waits for an idle
 * agent), one per compaction, nothing without soul.md (or with soul.declined). Claude Code / Codex: from the compaction
 * the transcript recorded (automatic or AgEnD's /compact). Other backends: after an AgEnD /compact.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { DeliveryOutbox } from "../src/delivery-outbox.js";
import { WebChatHistory } from "../src/web-chat-history.js";
import { SOUL_AFTER_COMPACT_NOTICE, compactionVisible, soulMemoryKept } from "../src/soul-after-compact.js";
import { HOT_INSTANCE_CONFIG_KEYS } from "../src/instance-config-impact.js";
import { validateFleetConfig } from "../src/config-validator.js";
import { TopicCommands } from "../src/topic-commands.js";

const dirs: string[] = [], boxes: DeliveryOutbox[] = [];
afterEach(() => { for (const b of boxes.splice(0)) b.close(); for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); vi.restoreAllMocks(); });
const dir = () => { const d = mkdtempSync(join(tmpdir(), "m4553-")); dirs.push(d); return d; };

function fleet(inst: Record<string, unknown>) {
  const root = dir(), outbox = new DeliveryOutbox(join(root, "outbox.db")); boxes.push(outbox);
  const self: any = Object.assign(Object.create(FleetManager.prototype), {
    compactionsTold: new Map<string, number>(), webChatHistory: new WebChatHistory({ boot: "b1" }), deliveryOutbox: outbox,
    fleetConfig: { defaults: {}, instances: { lead: inst } }, emitSseEvent: vi.fn(), scheduleDeliveryOutboxPump: vi.fn(),
    logger: { warn: vi.fn(), info: vi.fn(), debug: vi.fn(), error: vi.fn() },
  });
  const notices = () => (outbox as any).db.prepare("SELECT target_instance, source_key, payload_json FROM deliveries WHERE target_instance='lead'").all()
    .map((r: any) => ({ key: r.source_key, content: JSON.parse(r.payload_json).content, source: JSON.parse(r.payload_json).meta?.source }));
  return { self, outbox, notices };
}
const workspace = (files: string[] = ["soul.md"]) => { const d = dir(); for (const f of files) writeFileSync(join(d, f), "# soul\n"); return d; };
const compaction = (at: number, trigger = "auto") => ({ type: "compaction", at, trigger });

describe("the reminder after a compaction the transcript recorded", () => {
  it("on, with soul.md: one system notice per compaction, in the normal delivery queue", () => {
    const f = fleet({ working_directory: workspace(), reread_soul_after_compact: true });
    const at = Date.now() - 1000;
    f.self.noteCompaction("lead", compaction(at));
    f.self.noteCompaction("lead", compaction(at));                     // the same compaction read again
    f.self.noteCompaction("lead", compaction(at + 10, "manual"));      // the next one (an AgEnD /compact)
    const n = f.notices();
    expect(n).toHaveLength(2);
    expect(n.every((x: any) => x.content === SOUL_AFTER_COMPACT_NOTICE && x.source === "agend-system")).toBe(true);
    expect(n.map((x: any) => x.key)).toEqual([`soul-after-compact:lead:compaction:${at}`, `soul-after-compact:lead:compaction:${at + 10}`]);
    expect(f.self.scheduleDeliveryOutboxPump).toHaveBeenCalledTimes(2);
  });
  it("off (the default), without soul.md, or with soul.declined: nothing", () => {
    const at = Date.now() - 1000;
    for (const inst of [{ working_directory: workspace() }, { working_directory: workspace(), reread_soul_after_compact: false },
      { working_directory: workspace([]), reread_soul_after_compact: true }, { working_directory: workspace(["soul.md", "soul.declined"]), reread_soul_after_compact: true }]) {
      const f = fleet(inst);
      f.self.noteCompaction("lead", compaction(at));
      expect(f.notices(), JSON.stringify(Object.keys(inst))).toEqual([]);
    }
  });
});

describe("after an AgEnD /compact", () => {
  it("a backend whose compactions are not seen gets the reminder from the /compact; Claude Code and Codex from the compaction only", () => {
    const f = fleet({ working_directory: workspace(), reread_soul_after_compact: true });
    f.self.onCompactSent("lead", "kiro-cli");
    expect(f.notices()).toHaveLength(1);
    f.self.onCompactSent("lead", "claude-code");
    f.self.onCompactSent("lead", "codex");
    expect(f.notices()).toHaveLength(1);
    expect([compactionVisible("claude-code"), compactionVisible("codex"), compactionVisible("grok"), compactionVisible("antigravity")]).toEqual([true, true, false, false]);
  });
  it("compactInstance tells the fleet only when the /compact was sent", () => {
    const sent: unknown[][] = [];
    const ctx: any = { fleetConfig: { defaults: {}, instances: { lead: { backend: "grok" } } }, onCompactSent: (...a: unknown[]) => sent.push(a),
      instanceIpcClients: new Map([["lead", { connected: true, send: () => true }]]), classicChannels: null };
    const tc = new TopicCommands(ctx);
    expect(tc.compactInstance("lead").sent).toBe(true);
    expect(sent).toEqual([["lead", "grok"]]);
    ctx.instanceIpcClients.set("lead", { connected: true, send: () => false });
    expect(tc.compactInstance("lead").sent).toBe(false);
    expect(sent).toHaveLength(1);
  });
});

describe("the setting", () => {
  it("is a boolean, applied without a restart (the fleet reads it; the daemon keeps it current)", () => {
    expect(HOT_INSTANCE_CONFIG_KEYS.has("reread_soul_after_compact" as never)).toBe(true);
    const bad = validateFleetConfig({ instances: { lead: { working_directory: "/tmp", reread_soul_after_compact: "yes" } } });
    expect(JSON.stringify(bad)).toContain("reread_soul_after_compact");
  });
  it("soul.md must be a file in the working directory", () => {
    const d = workspace([]);
    expect(soulMemoryKept(d)).toBe(false);
    expect(soulMemoryKept(undefined)).toBe(false);
    writeFileSync(join(d, "soul.md"), "x");
    expect(soulMemoryKept(d)).toBe(true);
  });
});
