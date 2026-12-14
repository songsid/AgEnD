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
    compactionsTold: new Map<string, number>(), soulCompactPending: new Map(), webChatHistory: new WebChatHistory({ boot: "b1" }), deliveryOutbox: outbox,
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

describe("after an AgEnD /compact (Prism #5313: only once the daemon reports it written)", () => {
  const followed = (backend: string) => {
    const f = fleet({ working_directory: workspace(), reread_soul_after_compact: true });
    const ipc = { connected: true };
    f.self.instanceIpcClients = new Map([["lead", ipc]]);
    const id = f.self.compactFollowId("lead", backend);
    f.self.onCompactSent("lead", backend, id);
    const report = (outcome: "written" | "not_written", from: unknown = ipc) => (FleetManager.prototype as any).soulCompactWritten.call(f.self, "lead", id, outcome === "written", from);
    return { f, id, report, ipc };
  };
  it("accepted, then not written (cancelled, no pane): no notice", () => {
    const { f, id, report } = followed("grok");
    expect(id).toMatch(/^[0-9a-f]{16}$/);                            // what the daemon takes as notify_written
    expect(f.notices()).toEqual([]);                                   // the send alone tells nothing
    report("not_written");
    expect(f.notices()).toEqual([]);
  });
  it("written: one notice; the same report twice is still one; a report from another daemon is not taken", () => {
    const { f, id, report } = followed("kiro-cli");
    report("written", { other: true });                                // a daemon it was not sent to
    expect(f.notices()).toEqual([]);
    report("written"); report("written");
    expect(f.notices().map((n: any) => n.key)).toEqual([`soul-after-compact:lead:compact-command:${id}`]);
  });
  it("Claude Code and Codex: no follow-up of the /compact at all (their compaction event sends it)", () => {
    for (const backend of ["claude-code", "codex"]) {
      const { f, id } = followed(backend);
      expect(id).toBeNull();
      expect(f.self.soulCompactPending.size).toBe(0);
      expect(f.notices()).toEqual([]);
    }
    expect([compactionVisible("claude-code"), compactionVisible("codex"), compactionVisible("grok"), compactionVisible("antigravity")]).toEqual([true, true, false, false]);
  });
  it("off: no follow-up id, nothing pending", () => {
    const f = fleet({ working_directory: workspace() });
    f.self.instanceIpcClients = new Map([["lead", {}]]);
    expect(f.self.compactFollowId("lead", "grok")).toBeNull();
  });
  it("compactInstance asks the daemon for the write report for any caller, and tells the fleet only a sent /compact", () => {
    const sent: unknown[][] = [], pasted: any[] = [];
    const ctx: any = { fleetConfig: { defaults: {}, instances: { lead: { backend: "grok" } } }, onCompactSent: (...a: unknown[]) => sent.push(a),
      compactFollowId: () => "0123456789abcdef", instanceIpcClients: new Map([["lead", { connected: true, send: (m: any) => { pasted.push(m); return true; } }]]), classicChannels: null };
    const tc = new TopicCommands(ctx);
    expect(tc.compactInstance("lead").sent).toBe(true);                 // a slash command: no web watch of its own
    expect(pasted[0]).toMatchObject({ type: "raw_paste", context_reset: "compact", notify_written: "0123456789abcdef" });
    expect(sent).toEqual([["lead", "grok", "0123456789abcdef"]]);
    expect(tc.compactInstance("lead", undefined, () => "web-watch-1").sent).toBe(true);   // a web /compact keeps its watch's id
    expect(pasted[1].notify_written).toBe("web-watch-1");
    ctx.instanceIpcClients.set("lead", { connected: true, send: () => false });
    expect(tc.compactInstance("lead").sent).toBe(false);
    expect(sent).toHaveLength(2);
  });
  it("Prism #5313: the minted id goes through the real daemon — its raw_paste handler reports it back (not_written, no pane), and the fleet sends nothing", async () => {
    const { Daemon } = await import("../src/daemon.js");
    const { mkdirSync } = await import("node:fs");
    const root = dir(), instDir = join(root, "instances", "lead"); mkdirSync(instDir, { recursive: true });
    const logger: any = { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn(), child() { return logger; } };
    const daemon: any = new Daemon("lead", { backend: "grok", working_directory: root, log_level: "silent",
      restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 }, context_guardian: { max_age_hours: 0, grace_period_ms: 600000 } } as any,
      instDir, false, undefined as any, undefined, logger);
    const told: any[] = [];
    vi.spyOn(daemon, "broadcastFleetMessage").mockImplementation((m: any) => { told.push(m); });
    const { f, id, ipc } = followed("grok");
    daemon.handleRawPasteIpcMessage({ type: "raw_paste", content: "/compact", context_reset: "compact", notify_written: id });   // no pane
    const report = told.find((m) => m.type === "raw_paste_written");
    expect(report).toMatchObject({ id, outcome: "not_written" });
    (FleetManager.prototype as any).soulCompactWritten.call(f.self, "lead", report.id, report.outcome === "written", ipc);
    expect(f.notices()).toEqual([]);
    expect(f.self.soulCompactPending.size).toBe(0);                 // settled by the report
  });
  it("the fleet takes the report only from the daemon it came from (source pin of the IPC branch)", async () => {
    const { readFileSync } = await import("node:fs");
    const src = readFileSync(new URL("../src/fleet-manager.ts", import.meta.url), "utf8");
    expect(src).toMatch(/if \(typeof msg\.id === "string" && this\.instanceIpcClients\.get\(name\) === ipc\) this\.soulCompactWritten\(name, msg\.id, msg\.outcome === "written", ipc\);/);
  });
});

describe("the setting", () => {
  it("is a boolean, applied without a restart (the fleet reads it; the daemon keeps it current)", () => {
    expect(HOT_INSTANCE_CONFIG_KEYS.has("reread_soul_after_compact" as never)).toBe(true);
    const bad = validateFleetConfig({ instances: { lead: { working_directory: "/tmp", reread_soul_after_compact: "yes" } } });
    expect(JSON.stringify(bad)).toContain("reread_soul_after_compact");
  });
  it("per agent only (Carbon Review #5313): refused under defaults, and never merged into an agent from defaults", async () => {
    const bad = validateFleetConfig({ defaults: { reread_soul_after_compact: true }, instances: { lead: { working_directory: "/tmp" } } });
    expect(JSON.stringify(bad)).toContain("defaults.reread_soul_after_compact");
    const { getEffectiveInstanceDefaults } = await import("../src/config.js");
    expect((getEffectiveInstanceDefaults as any)({ reread_soul_after_compact: true })).not.toHaveProperty("reread_soul_after_compact");
  });
  it("actual config resolution: a default is not an agent's switch; an agent's own true / false is", async () => {
    const { loadFleetConfigSource } = await import("../src/config.js");
    const cfg = loadFleetConfigSource([
      "defaults:", "  reread_soul_after_compact: true",
      "instances:", "  plain: { working_directory: /tmp/a }", "  on: { working_directory: /tmp/b, reread_soul_after_compact: true }",
      "  off: { working_directory: /tmp/c, reread_soul_after_compact: false }", ""].join("\n"));
    expect([cfg.instances.plain?.reread_soul_after_compact, cfg.instances.on?.reread_soul_after_compact, cfg.instances.off?.reread_soul_after_compact])
      .toEqual([undefined, true, false]);
  });
  it("soul.md must be a file in the working directory", () => {
    const d = workspace([]);
    expect(soulMemoryKept(d)).toBe(false);
    expect(soulMemoryKept(undefined)).toBe(false);
    writeFileSync(join(d, "soul.md"), "x");
    expect(soulMemoryKept(d)).toBe(true);
  });
});
