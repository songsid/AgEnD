import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { TranscriptMonitor } from "../src/transcript-monitor.js";
import { join } from "node:path";
import { expect, it } from "vitest";
import { claudeSafeguardError, claudeSafeguardPane } from "../src/claude-safeguards.js";

const fixture = (name: string) => readFileSync(join(import.meta.dirname, "fixtures/claude-safeguards-6086", name), "utf8");
const rows = (name: string) => fixture(name + ".jsonl").trim().split("\n").map(line => JSON.parse(line));
const captured = rows("2.1.358-message").at(-1);
const withText = (text: string) => ({ ...captured, message: { ...captured.message, content: [{ type: "text", text }] } });

it.each([["2.1.358-message", "Sonnet 5.6"], ["2.1.358-switch-stop", "Sonnet 5"]])(
  "recognizes only the last refusal in the real %s transcript and pane", (file, model) => {
    const records = rows(file);
    const error = records.at(-1);
    expect(records.slice(0, -1).every(row => !claudeSafeguardError(row))).toBe(true);
    expect(claudeSafeguardError(error)).toEqual({ model, id: error.uuid, parent: error.parentUuid,
      session: error.sessionId, since: Date.parse(error.timestamp) });
    const pane = fixture(file + ".txt");
    expect(claudeSafeguardPane(pane)).toBe(model);
    expect(claudeSafeguardPane(pane.replace("❯\n", "❯ new draft\n"))).toBeNull();
    expect(claudeSafeguardPane(pane.replace("\n─", "\n● Later successful answer\n─"))).toBeNull();
  });

it.each(["session", "image"])("recognizes reconstructed %s wording", kind => {
  const pane = fixture(kind + "-reconstructed.txt");
  expect(claudeSafeguardPane(pane)).toBe("Sonnet 5.6");
  const text = pane.slice(2, pane.indexOf("\n─"));
  expect(claudeSafeguardError(withText(text))?.model).toBe("Sonnet 5.6");
});

it.each(Object.entries(JSON.parse(fixture("near-misses.json")) as Record<string, string>))(
  "ignores %s even above the idle prompt", (_, line) => {
    const pane = fixture("2.1.358-switch-stop.txt").replace(/^∷ API Error: .*$/m, line);
    expect(claudeSafeguardPane(pane)).toBeNull();
    expect(claudeSafeguardError(withText(line.replace(/^∷ /, "")))).toBeNull();
  });

it("never accepts a quote, a child record or an unfinished refusal", () => {
  for (const patch of [{ isApiErrorMessage: false }, { isMeta: true }, { agentId: "worker" },
    { isSidechain: true }, { session_id: "other" }, { type: "user" }, { timestamp: "" },
    { message: { ...captured.message, stop_reason: "end_turn" } }]) {
    expect(claudeSafeguardError({ ...captured, ...patch })).toBeNull();
  }
});

it("only signals the current launch and its own live main transcript", () => {
  const dir = mkdtempSync(join(tmpdir(), "claude-stop-"));
  try {
    const now = Date.now();
    const launch = { id: "launch", startedAt: now - 500 };
    const monitor = new TranscriptMonitor(dir, { debug() {} } as any, null, () => launch);
    const path = join(dir, captured.sessionId + ".jsonl");
    const hook = (id: string) => writeFileSync(join(dir, "statusline.json"), JSON.stringify({
      _agendLaunchId: id, session_id: captured.sessionId, transcript_path: path,
    }));
    const seen: unknown[] = [];
    monitor.on("claude_safeguard_stop", error => seen.push(error));
    const feed = (time: number) => (monitor as any).processEntry({ ...captured, timestamp: new Date(time).toISOString() });
    (monitor as any).transcriptPath = path;
    hook("old");
    feed(now);
    hook(launch.id);
    feed(now - 501);
    feed(now + 60_000);
    (monitor as any).historyBefore = now - 100;
    feed(now - 100);
    expect(seen).toEqual([]);
    feed(now);
    expect(seen).toEqual([{ id: captured.uuid, parent: captured.parentUuid, session: captured.sessionId,
      model: "Sonnet 5.6", since: now }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
