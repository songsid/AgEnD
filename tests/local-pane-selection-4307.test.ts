import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { localPaneLayoutFloorState, raiseLocalPaneLayoutFloor } from "../src/local-pane-layout-floor.js";
import { PassThrough } from "node:stream";
import { beforeEach, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn() }));
vi.mock("../src/child-process.js", () => commands);
import { chooseLocalPaneRoot } from "../src/local-pane-selection.js";

function processFixture() {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(), stdout: new PassThrough(), stderr: new PassThrough(),
    kill: vi.fn(() => { finish(1); }),
  });
  let closed = false;
  function finish(exit: number) {
    if (closed) return;
    closed = true;
    child.stdout.end();
    child.stderr.end();
    queueMicrotask(() => child.emit("close", exit));
  }
  commands.spawn.mockReturnValue(child);
  return { child, finish };
}

beforeEach(() => {
  vi.resetAllMocks();
  commands.execFile.mockImplementation((_file, _args, _options, done) => done(null, { stdout: "C:\\scratch\\local-pane-select.ps1", stderr: "" }));
});

it("sends one commit only after the Windows proof and the durable Fleet floor", async () => {
  const { child, finish } = processFixture();
  const beforeCommit = vi.fn();
  const sent: string[] = [];
  child.stdin.on("data", bytes => {
    sent.push(String(bytes));
    if (sent.length === 1) {
      expect(beforeCommit).not.toHaveBeenCalled();
      child.stdout.write('{"phase":"prepared"}\n');
    } else {
      expect(beforeCommit).toHaveBeenCalledOnce();
      expect(sent[1]).toBe("commit\n");
      child.stdout.write('{"phase":"done","state":"private"}\n');
      finish(0);
    }
  });
  await expect(chooseLocalPaneRoot("/scratch", ["C:\\work"], beforeCommit, vi.fn())).resolves.toBe("private");
  expect(JSON.parse(sent[0])).toEqual({ workspaces: ["C:\\work"] });
  expect(sent).toHaveLength(2);
});

it("never sends commit when the held authority expires while Windows proves retirement", async () => {
  const { child } = processFixture();
  const sent: string[] = [];
  child.stdin.on("data", bytes => {
    sent.push(String(bytes));
    if (sent.length === 1) child.stdout.write('{"phase":"prepared"}\n');
  });
  await expect(chooseLocalPaneRoot("/scratch", [], () => { throw Error("expired"); }, vi.fn())).rejects.toThrow("expired");
  expect(sent).toEqual(['{"workspaces":[]}\n']);
  expect(child.kill).toHaveBeenCalledOnce();
});

it("can finish the switch on retry after Windows reports that the old host is busy", async () => {
 const home = mkdtempSync(join(tmpdir(), "agend-pane-selection-retry-"));
 try {
  const first = processFixture();
  first.child.stdin.on("data", bytes => {
   if (String(bytes) === "commit\n") {
    first.child.stderr.write("local_pane_legacy_busy\n");
    first.finish(1);
   } else first.child.stdout.write('{"phase":"prepared"}\n');
  });
  await expect(chooseLocalPaneRoot(home, [], () => raiseLocalPaneLayoutFloor(home), vi.fn())).rejects.toThrow("local_pane_legacy_busy");
  expect(localPaneLayoutFloorState(home)).toBe("pending");

  const retry = processFixture();
  retry.child.stdin.on("data", bytes => {
   if (String(bytes) === "commit\n") {
    retry.child.stdout.write('{"phase":"done","state":"private"}\n');
    retry.finish(0);
   } else retry.child.stdout.write('{"phase":"prepared"}\n');
  });
  const selected = await chooseLocalPaneRoot(home, [], () => raiseLocalPaneLayoutFloor(home), vi.fn());
  raiseLocalPaneLayoutFloor(home, selected);
  expect(localPaneLayoutFloorState(home)).toBe("private");
 } finally { rmSync(home, { force: true, recursive: true }); }
});
