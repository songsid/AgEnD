import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync, appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AntigravityBackend, readAgyInputBox, readAgyTakenMarkers } from "../src/backend/antigravity.js";
import { GrokBackend } from "../src/backend/grok.js";
import { antigravityAgentHome, readRecordedAgyConversationId } from "../src/backend/antigravity-home.js";
import { queueCheckpoint, queueReader, queueRestartProof } from "../src/queue-transcript.js";
import { transcriptDeltaNeedle } from "../src/transcript-needles.js";
import { LaunchVersion } from "../src/backend/launch-version.js";
import { probeOfflineVersion } from "../src/offline-version.js";
import { probeBackendVersion } from "../src/backend-availability.js";

vi.mock("../src/offline-version.js", async original => ({
  ...await original<typeof import("../src/offline-version.js")>(), probeOfflineVersion: vi.fn(),
}));
vi.mock("../src/backend-availability.js", async original => ({
  ...await original<typeof import("../src/backend-availability.js")>(), probeBackendVersion: vi.fn(),
}));
const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "queue-6059-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const sessionId = "4b388fc1-2601-4552-bd03-4a6e2edcf8e1";
const marker = "[hid:hmsg-6059-2]";
const wire = marker + "\nsecond";
const needle = { marker, wire, queueSession: sessionId };
const input = (body: string, source = "USER_EXPLICIT") => JSON.stringify({
  type: "USER_INPUT", source, content: "<USER_REQUEST>\n" + body + "\n</USER_REQUEST>\n<ADDITIONAL_METADATA>",
}) + "\n";

describe("native busy queue proof", () => {
  it("binds version to the prepared launch and retires it on replacement", async () => {
    const path = join(temp(), "agy");
    writeFileSync(path, "one");
    const v = new LaunchVersion();
    vi.mocked(probeOfflineVersion).mockResolvedValueOnce("1.6.4");
    await v.prepare("antigravity", path);
    expect(v.current(path)).toBeNull();
    expect(v.launch(path)).toBe("1.6.4");
    appendFileSync(path, "two");
    expect(v.current(path)).toBeNull();
    expect(v.launch(path)).toBeNull();
  });

  it("does not inherit a previous or untagged agy conversation", () => {
    const root = temp();
    for (const launch_id of [undefined, "old", "this"]) {
      writeFileSync(join(root, "agy-statusline.json"), JSON.stringify({ launch_id, conversation_id: sessionId }));
      expect(readRecordedAgyConversationId(root, "this", true)).toBe(launch_id === "this" ? sessionId : null);
    }
  });

  it("recognizes later full messages combined in one agy request, never bare quotes or metadata", () => {
    const read = (s: string) => transcriptDeltaNeedle(s, "antigravity", needle);
    expect(read(input("[hid:hmsg-6059-1]\nfirst\n" + wire))).toBe("user");
    expect(read(input("quoted\n" + marker + "\ndifferent"))).toBeNull();
    expect(read(input("other\n</USER_REQUEST>\n" + wire))).toBeNull();
    expect(read(input(wire, "TOOL"))).toBeNull();
  });

  it("accepts only Grok user chunks in the same session", () => {
    const read = (id: string, kind: string) => transcriptDeltaNeedle(JSON.stringify({ method: "session/update",
      params: { sessionId: id, update: { sessionUpdate: kind, content: { type: "text", text: wire } } },
    }), "grok", needle);
    expect(read(sessionId, "user_message_chunk")).toBe("user");
    expect(read("other", "user_message_chunk")).toBeNull();
    expect(read(sessionId, "agent_message_chunk")).toBeNull();
  });

  it("ignores prior history and partial records, and never authorizes replay on absent proof", async () => {
    const instanceDir = temp();
    const path = join(antigravityAgentHome(instanceDir), "brain", sessionId, ".system_generated/logs/transcript.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, input(wire));
    const args = { backend: "antigravity", instanceDir, sessionId, cwd: instanceDir, current: () => true };
    const cp = await queueCheckpoint(args);
    expect(cp).not.toBeNull();
    const entry = { ...cp!, backend: args.backend, id: "test", marker, wire, holder: "old", createdAt: 1,
      content: "second", meta: {}, redeliveries: 0 };
    const reader = queueReader(entry);
    expect(await reader.look()).toBe("no-match");
    appendFileSync(path, input(wire).trimEnd());
    expect(await queueCheckpoint(args)).toBeNull();
    expect(await queueRestartProof(entry)).toBe("unavailable");
    appendFileSync(path, "\n");
    expect(await reader.look()).toBe("user");
    expect(await queueRestartProof(entry)).toBe("user");
    renameSync(path, path + ".old");
    writeFileSync(path, input(wire).repeat(2));
    expect(await queueRestartProof(entry)).toBe("unavailable");
  });
});

describe("busy queue admission", () => {
  const pane = (name: string) => readFileSync(join(import.meta.dirname, "fixtures/native-queue-6059/agy-1.6.4", name + ".pane.txt"), "utf8");

  it("reads both queue markers and checks the whole draft against a live box", () => {
    const agy = new AntigravityBackend(temp());
    expect(readAgyInputBox(pane("busy"))?.text).toBe("");
    expect(readAgyTakenMarkers(pane("queue-1"))).toEqual(["[hid:hmsg-6059-1]"]);
    expect(readAgyTakenMarkers(pane("queue-2"))).toEqual(["[hid:hmsg-6059-1]", marker]);
    const draft = pane("busy").replace("\n>\n", "\n> " + marker + "\n  second\n");
    expect(agy.busyQueueDraft(draft, wire)).toBe(true);
    expect(agy.busyQueueDraft(draft + "\nDialog: Continue?", wire)).toBe(false);
    expect(agy.busyQueueDraft(draft.replace("second", "changed"), wire)).toBe(false);
    expect(agy.busyQueueFits(wire + "\na\nb\nc")).toBe(false);
    expect(agy.busyQueueDraft(pane("queue-2"), wire)).toBe(false);
  });

  it.each(["1.6.3", "1.6.4", "1.6.5", null])("agy requires the verified launch and its own conversation (%s)", async version => {
    const dir = temp(), backend = new AntigravityBackend(dir);
    const path = join(dir, "agy");
    writeFileSync(path, "inert");
    Object.assign(backend, { binaryPath: path, currentLaunchId: "this" });
    vi.mocked(probeOfflineVersion).mockResolvedValueOnce(version);
    await backend.prepareLaunch();
    (backend as any).launchVersion.launch(path);
    expect(backend.busyQueueSession()).toBeNull();
    writeFileSync(join(dir, "agy-statusline.json"), JSON.stringify({ launch_id: "this", conversation_id: sessionId }));
    expect(backend.busyQueueSession()).toBe(version === "1.6.4" ? sessionId : null);
    appendFileSync(path, "replacement");
    expect(backend.busyQueueSession()).toBeNull();
  });

  it.each(["1.0.69", "1.0.70", "1.0.77", "1.0.116", "1.0.121", "1.0.122", "1.0.123"])("Grok only hands off on an exact verified launch (%s)", async version => {
    const dir = temp(), backend = new GrokBackend(dir);
    const path = join(dir, "grok");
    writeFileSync(path, "inert");
    Object.assign(backend, { binaryPath: path });
    vi.mocked(probeBackendVersion).mockResolvedValueOnce(version);
    await backend.prepareLaunch();
    const cmd = backend.buildCommand({ instanceName: "worker", instanceDir: dir, workingDirectory: dir, mcpServers: {} });
    expect(cmd).toContain("--session-id");
    expect(backend.busyQueueSession()).toBe(["1.0.70", "1.0.122"].includes(version) ? backend.getDeliverySessionId() : null);
    const rebuilt = backend.buildCommand({ instanceName: "worker", instanceDir: dir, workingDirectory: dir, mcpServers: {}, skipResume: true });
    expect(rebuilt).toContain("--session-id");
    expect(backend.busyQueueSession()).toBeNull();
    appendFileSync(path, "replacement");
    expect(backend.buildCommand({ instanceName: "worker", instanceDir: dir, workingDirectory: dir, mcpServers: {} })).not.toContain("--session-id");
    expect(backend.busyQueueSession()).toBeNull();
  });
});
