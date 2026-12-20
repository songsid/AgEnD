import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LinuxDispatch } from "../src/linux-runtime-dispatch.js";
import { LinuxTerminalTail, terminalPage } from "../src/linux-runtime-transcript.js";

it("bounds transcript frames without splitting surrogate pairs or regressing a cursor", () => {
  const tail = new LinuxTerminalTail();
  const text = "\x01".repeat(1023);
  tail.push(text + "🌲");
  expect(tail.read(0, "live")).toEqual({ kind: "output", sequence: 1, text });
  expect(tail.read(1, "ended")).toEqual({ kind: "output", sequence: 2, text: "🌲" });
  expect(tail.read(2, "ended")).toEqual({ kind: "ended" });
  expect(() => tail.read(3, "live")).toThrow();
  expect(() => tail.read(-1, "live")).toThrow();
});

it("rejects skipped, doubled, malformed or overlong transcript pages", () => {
  for (const page of [
    { kind:"output", sequence:1, text:"old" }, { kind:"output", sequence:3, text:"skip" },
    { kind:"output", sequence:2, text:"x".repeat(1025) }, { kind:"output", sequence:2, text:"" },
    { kind:"gap", first:1, sequence:3 }, { kind:"gap", first:2, sequence:1 },
    { kind:"live", text:"other" }, { kind:"unrecognized" }, null,
  ]) expect(() => terminalPage(page, 1)).toThrow();
});

const cleanup: Array<() => void> = [];
afterEach(() => { vi.useRealTimers(); for (const done of cleanup.splice(0)) done(); });
function link() {
  const dir = mkdtempSync(join(tmpdir(), "terminal-resume-"));
  const dispatcher = new LinuxDispatch(dir);
  cleanup.push(() => { dispatcher.close(); rmSync(dir, { recursive:true, force:true }); });
  const machineId = randomUUID(), generation = 3;
  const send = vi.fn((_json: string) => {});
  const transport = dispatcher.attach(machineId, { generation, send, terminal:true,
    inventory: () => undefined, current: () => true });
  transport.receive({ v:1, type:"turn.ready", machineId, generation });
  const source = { machineId, generation, agentId: randomUUID(), sessionId: randomUUID(),
    current: vi.fn(() => true), cursor: vi.fn(() => 0), append: vi.fn(() => true) };
  const pull = () => dispatcher.resumeTerminal(source);
  const response = () => ({ ...JSON.parse(send.mock.calls.at(-1)![0]), type:"turn.tail.result",
    page:{ kind:"output", sequence:1, text:"frame" } });
  return { source, pull, response, ...transport };
}
describe.runIf(process.platform === "linux")("Fleet terminal cursor", () => {
  it.each(["revoked","advanced","rebound","conflict"])("rejects a commit after %s", async kind => {
    const r = link(), page = r.pull();
    expect(await r.pull()).toBe("pending");
    if (kind === "revoked") r.source.current.mockReturnValue(false);
    if (kind === "advanced") r.source.cursor.mockReturnValue(1);
    if (kind === "rebound") r.source.sessionId = randomUUID();
    if (kind === "conflict") r.source.append.mockReturnValue(false);
    r.receive(r.response());
    expect(await page).toBe("stale");
    expect(r.source.append).toHaveBeenCalledTimes(kind === "conflict" ? 1 : 0);
  });

  it.each(["agentId","sessionId","machineId","generation","after"])("refuses a substituted %s", async key => {
    const r = link(), page = r.pull();
    expect(() => r.receive({ ...r.response(), [key]:randomUUID() })).toThrow();
    r.detach();
    expect(await page).toBe("offline");
    expect(r.source.append).not.toHaveBeenCalled();
  });

  it("ignores an expired request even when a new pull uses the same cursor", async () => {
    vi.useFakeTimers();
    const r = link(), first = r.pull(), late = r.response();
    await vi.advanceTimersByTimeAsync(15001);
    expect(await first).toBe("unknown");
    const second = r.pull();
    r.receive(late);
    r.receive({ ...r.response(), page:{kind:"ended"} });
    expect(await second).toBe("ended");
    expect(r.source.append).not.toHaveBeenCalled();
  });
});
