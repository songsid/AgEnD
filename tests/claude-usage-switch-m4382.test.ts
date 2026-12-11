import { appendFileSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { carryClaudeConversation } from "../src/backend/claude-carry.js";
import { claudeProjectKey } from "../src/backend/claude-code.js";
import { CacheService } from "../src/cache-service.js";
import { reviveLedger } from "../src/cache-ledger.js";
import { hourSources } from "../src/usage-rollup.js";

it("reads the outgoing Claude file under its old profile and never charges the carried prefix to the new one", async () => {
  const home = mkdtempSync(join(tmpdir(), "agend-claude-usage-switch-"));
  const cwd = join(home, "work"), config = join(home, "old"), target = join(home, "new");
  const oldDir = join(config, "projects", claudeProjectKey(cwd));
  const nextDir = join(target, "projects", claudeProjectKey(cwd));
  const id = "38875b68-1cbc-4cb3-942c-9fe07036a6db";
  const old = { name: "agent", backend: "claude-code", workingDirectory: cwd,
    ledgerPath: join(home, "cache-ledger.json"), claudeConfigDir: config, profile: "old" };
  const now = Date.UTC(2026, 11, 11, 9, 55);
  const entry = (id: string, minute: number, output: number) => JSON.stringify({
    type: "assistant", timestamp: new Date(Date.UTC(2026, 11, 11, 9, minute)).toISOString(),
    message: { id, model: "claude-opus-4-5", usage: { input_tokens: 100, output_tokens: output } },
  }) + "\n";
  let current = old;
  const service = new CacheService({
    instances: () => [current], claudeProjectsDir: () => join(config, "projects"), claudeKey: claudeProjectKey,
    codexSessionsDir: () => join(home, "codex"), listRollouts: () => [],
    metaPath: join(home, "meta.json"), now: () => now, zone: () => "UTC",
  });
  try {
    mkdirSync(oldDir, { recursive: true });
    writeFileSync(join(oldDir, id + ".jsonl"), entry("before", 10, 11));
    await service.pass();
    appendFileSync(join(oldDir, id + ".jsonl"), entry("unread-tail", 20, 12));
    current = { ...old, claudeConfigDir: target, profile: "new" };
    const result = await service.withClaudeProfileSwitch(old, id, onTranscriptPlaced => carryClaudeConversation({
      sessionId: id, workingDirectory: cwd, fromConfigDir: config, toConfigDir: target,
      freeBytes: async () => 1e12, now: () => now, onTranscriptPlaced,
    }));
    expect(result.carried).toBe(true);
    appendFileSync(join(nextDir, id + ".jsonl"), entry("after", 30, 13));
    await service.pass();
    // Scanning another profile later must not drop the original cursor and re-count its old turns.
    current = old;
    await service.pass();
    const ledger = reviveLedger(JSON.parse(readFileSync(old.ledgerPath, "utf8")));
    const sources = hourSources(ledger.hours[String(Date.UTC(2026, 11, 11, 9))]!);
    expect(sources.map(s => [s.profile, Object.values(s.m)[0]]).sort()).toEqual([
      ["new", [1, 100, 0, 0, 0, 0, 13]], ["old", [2, 200, 0, 0, 0, 0, 23]],
    ]);
  } finally { await service.stop(); rmSync(home, { recursive: true, force: true }); }
});

it.each(["shared project", "symlinked project"] as const)("does not read a %s when switching profiles", async (project) => {
  const home = mkdtempSync(join(tmpdir(), "agend-claude-usage-skip-"));
  const cwd = join(home, "work"), config = join(home, "old"), projects = join(config, "projects");
  const projectDir = join(projects, claudeProjectKey(cwd));
  const transcriptDir = project === "symlinked project" ? join(home, "outside-old-profile") : projectDir;
  const id = "38875b68-1cbc-4cb3-942c-9fe07036a6db";
  const old = { name: "agent", backend: "claude-code", workingDirectory: cwd,
    ledgerPath: join(home, "cache-ledger.json"), claudeConfigDir: config, profile: "old" };
  const instances = [old];
  if (project === "shared project") {
    instances.push({ ...old, name: "other-agent", ledgerPath: join(home, "other-cache-ledger.json") });
  }
  const now = Date.now();
  const service = new CacheService({
    instances: () => instances, claudeProjectsDir: () => projects, claudeKey: claudeProjectKey,
    codexSessionsDir: () => join(home, "codex"), listRollouts: () => [],
    metaPath: join(home, "meta.json"), now: () => now, zone: () => "UTC",
  });
  try {
    mkdirSync(transcriptDir, { recursive: true });
    if (project === "symlinked project") {
      mkdirSync(projects, { recursive: true });
      symlinkSync(transcriptDir, projectDir, "junction");
    }
    writeFileSync(join(transcriptDir, id + ".jsonl"), JSON.stringify({
      type: "assistant", timestamp: new Date(now).toISOString(),
      message: { id: "unread", model: "claude-opus-4-5", usage: { input_tokens: 100, output_tokens: 11 } },
    }) + "\n");

    const result = await service.withClaudeProfileSwitch(old, id, async () => "switch continued");

    expect(result).toBe("switch continued");
    const ledger = reviveLedger(JSON.parse(readFileSync(old.ledgerPath, "utf8")));
    expect(ledger.files, "the catch-up must not open the transcript").toEqual({});
    expect(ledger.hours, "the catch-up must not charge the old profile").toEqual({});
  } finally { await service.stop(); rmSync(home, { recursive: true, force: true }); }
});
