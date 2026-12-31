/**
 * S-1588 (#6237): a switch to another CLI always starts a new conversation, whatever the accounts are called, and the
 * answer never says the conversation came along (the handover itself: cli-switch-handover-s1599.test.ts). Before, the note
 * hung on a changed account NAME, and a named Claude account → Codex answered conversation_carried_over: true.
 * The real update_instance_config handler over a faked fleet; no CLI is started.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Daemon } from "../src/daemon.js";
import { applyInstanceConfigPatch, type OutboundContext } from "../src/outbound-handlers.js";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

function fleet(instance: Record<string, unknown>, given = 0) {
  const dataDir = mkdtempSync(join(tmpdir(), "agend-s1588-")); dirs.push(dataDir);
  const restartSingleInstance = vi.fn(async (_name: string, _opts?: { freshStart?: boolean }) => {});
  const ctx = {
    dataDir, fleetConfig: { defaults: {}, instances: { worker: instance } }, classicChannels: { getAll: () => [] },
    saveFleetConfig: vi.fn(), restartSingleInstance, lifecycle: { daemons: new Map(), isPaused: () => false, handoverChars: () => given },
    instanceIpcClients: new Map(), getInstanceStatus: () => "running", logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  } as unknown as OutboundContext;
  return { ctx, restartSingleInstance };
}
async function switchTo(f: ReturnType<typeof fleet>, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) =>
    void applyInstanceConfigPatch(f.ctx, "worker", patch as never, (r, e) => e ? reject(new Error(e)) : resolve(r as Record<string, unknown>)));
}
const named = (cli: string, account: string) => ({ backend_options: { [cli]: { credential_profile: account } } });

describe("S-1588: update_instance_config to another CLI", () => {
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["Claude Code, default account → Codex", { backend: "claude-code" }, "codex"],
    ["Claude Code, named account → Codex", { backend: "claude-code", ...named("claude-code", "second") }, "codex"],
    ["Codex, default account → Claude Code", { backend: "codex" }, "claude-code"],
    ["Codex, named account → Claude Code", { backend: "codex", ...named("codex", "second") }, "claude-code"],
  ];
  it.each(cases)("%s: a fresh start, and the answer says the conversation did not come along", async (_what, instance, to) => {
    const f = fleet({ working_directory: "/tmp/w", ...instance }, 77);
    const answer = await switchTo(f, { backend: to });
    expect(f.restartSingleInstance).toHaveBeenCalledTimes(1);
    expect(f.restartSingleInstance.mock.calls[0]![1]).toMatchObject({ freshStart: true });
    expect(answer).toMatchObject({ backend_switched: true, conversation_carried_over: false, handover_chars: 77 });
    expect(answer).not.toHaveProperty("conversation_note");
  });

  it("control: a Codex account change in the same CLI still keeps the conversation", async () => {
    const f = fleet({ working_directory: "/tmp/w", backend: "codex", ...named("codex", "second") });
    const answer = await switchTo(f, { backend_options: { codex: { credential_profile: "" } } });
    expect(answer).toMatchObject({ credential_profile_switched: true, conversation_carried_over: true });
    expect(answer).not.toHaveProperty("backend_switched");
  });
});

describe("S-1588: a second switch", () => {
  it("does not quote AgEnD's own handover note as something the person said", () => {
    const daemon = Object.assign(Object.create(Daemon.prototype), { recentUserMessages: [], recentEvents: [], recentToolActivity: [], readContextPercentage: () => null });
    daemon.recordRecentUserMessage("[system:handover]\nYou now run on Codex instead of Claude Code.", { from_instance: "system", source: "handover", user: "system", ts: "" });
    daemon.recordRecentUserMessage("please remember this", { user: "boss", ts: "" });
    const record = daemon.collectHandoverContext();
    expect(record).toContain("- please remember this");
    expect(record).not.toContain("system:handover");
  });
});
