import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, linkSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LinuxTurns, type LinuxRunner } from "../src/linux-runtime-turns.js";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";

const turn = () => ({ requestId: randomUUID(), agentId: randomUUID() });

describe.runIf(process.platform === "linux")("Linux Runtime turn receipts", () => {
  let dir: string, machine: string, file: string;
  const workers = new Set<LinuxTurns>();
  function open(generation: number) {
    const worker = new LinuxTurns(dir, machine);
    workers.add(worker);
    worker.connect(machine, generation);
    return worker;
  }
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "linux-receipts-"));
    vi.stubEnv("AGEND_HOME", dir);
    machine = randomUUID();
    file = join(dir, "turns-" + machine + ".sqlite");
  });
  afterEach(() => {
    for (const worker of workers) worker.close();
    workers.clear();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it("creates no receipt store on a default coordinator", () => {
    const hub = new RuntimeCoordinator(dir);
    try {
      expect(hub.linux).toBeUndefined();
      expect(readdirSync(dir).filter(name => name.startsWith("turns-"))).toEqual([]);
    } finally { hub.close(); }
  });

  it("checks only a negotiated, ready generation and drops late or disconnected responses", async () => {
    const hub = new RuntimeCoordinator(dir, {linuxPairing:true,linuxDispatch:true});
    const dispatcher = hub.linux!.dispatch!;
    const frames: any[] = [];
    const header = {v:1,generation:1,machineId:machine};
    const selection = {agentId:randomUUID(),backend:"codex",name:"work",workspace:{kind:"private"}} as const;
    const attach = (readiness:boolean) => dispatcher.attach(machine,{
      readiness, generation:1,current:()=>true,send:value=>frames.push(JSON.parse(value)),
      inventory:()=>({accounts:[{backend:"codex",name:"work",status:"ready",writable:false}],roots:[]}),
    });
    try {
      const older = attach(false);
      older.receive({...header,type:"turn.ready"});
      expect(await dispatcher.check(machine,1,selection)).toBe(false);
      older.detach();
      const link = attach(true);
      expect(await dispatcher.check(machine,1,selection)).toBe(false);
      link.receive({...header,type:"turn.ready"});
      await expect(dispatcher.check(machine,1,{...selection,permission:"workspace-write"})).rejects.toThrow();
      expect(frames.some(frame=>frame.type==="turn.check")).toBe(false);
      const first = dispatcher.check(machine,1,selection);
      const {requestId} = frames.at(-1);
      const reply = {...header,type:"turn.checked",requestId,ok:true};
      link.receive({...reply,requestId:randomUUID()});
      expect(await dispatcher.check(machine,1,selection)).toBe(false);
      link.receive(reply);
      expect(await first).toBe(true);
      const second = dispatcher.check(machine,1,selection);
      link.receive(reply);
      link.detach();
      expect(await second).toBe(false);
      expect(dispatcher.receipt(machine,{agentId:selection.agentId,requestId})).toBeUndefined();
    } finally { hub.close(); }
  });

  it("requires reconciliation, rejects stale connections and spends a request ID only once", async () => {
    const worker = open(1), id = turn(), run = vi.fn<LinuxRunner>(async () => "completed");
    expect(() => worker.start(1, id, run)).toThrow();
    expect(worker.reconcile(1, [])).toEqual([]);
    expect(() => worker.connect(randomUUID(), 2)).toThrow();
    expect(() => worker.connect(machine, 1)).toThrow();
    const first = worker.start(1, id, run);
    expect(() => worker.start(1, id, run)).toThrow();
    expect(() => worker.start(1, { ...id, requestId: randomUUID() }, run)).toThrow();
    expect(await first).toEqual({ ...id, state: "completed" });
    worker.disconnect(1);
    expect(() => worker.reconcile(1, [])).toThrow();
    worker.connect(machine, 2);
    worker.disconnect(1);
    expect(() => worker.start(2, turn(), run)).toThrow();
    expect(worker.reconcile(2, [id, id])).toEqual([{ ...id, state: "completed" }]);
    expect(() => worker.start(2, id, run)).toThrow();
    expect(() => worker.start(2, { ...id, agentId: randomUUID() }, run)).toThrow();
    const next = open(3);
    expect(() => worker.start(2, turn(), run)).toThrow();
    expect(next.reconcile(3, [id])).toEqual([{ ...id, state: "completed" }]);
    expect(() => next.start(3, id, run)).toThrow();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("refuses recovery while the runner is unsettled and leaves the turn running", async () => {
    const worker = open(1), id = turn(), replacement = vi.fn<LinuxRunner>();
    worker.reconcile(1, []);
    let finish!: () => void;
    const pending = worker.start(1, id, () => new Promise(resolve => {
      finish = () => resolve("completed");
    }));
    try {
      expect(() => worker.recover(1, id, true)).toThrow("invalid-turn");
      expect(worker.reconcile(1, [])).toEqual([{ ...id, state: "running" }]);
      expect(() => worker.start(1, { ...id, requestId: randomUUID() }, replacement)).toThrow("invalid-turn");
      expect(replacement).not.toHaveBeenCalled();
    } finally {
      finish();
      await pending;
    }
    expect(open(2).reconcile(2, [id])).toEqual([{ ...id, state: "completed" }]);
  });

  it.each(["completed", "cancelled"] as const)("cancel racing %s records only the confirmed result", async result => {
    const worker = open(1), id = turn();
    worker.reconcile(1, []);
    let done!: (value: typeof result) => void;
    const abort = vi.fn();
    const first = worker.start(1, id, signal => {
      signal.addEventListener("abort", abort);
      return new Promise(resolve => { done = resolve; });
    });
    expect(worker.reconcile(1, [])).toEqual([{ ...id, state: "running" }]);
    expect(() => worker.cancel(1, { ...id, agentId: randomUUID() })).toThrow();
    expect(abort).not.toHaveBeenCalled();
    done(result);
    worker.cancel(1, id);
    worker.cancel(1, id);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(worker.reconcile(1, [])).toEqual([{ ...id, state: "stopping" }]);
    expect(() => worker.recover(1, id, true)).toThrow();
    expect(await first).toEqual({ ...id, state: result });
    expect(() => worker.cancel(1, id)).toThrow();
    expect(() => worker.recover(1, id, true)).toThrow();
    expect(open(2).reconcile(2, [id])).toEqual([{ ...id, state: result }]);
  });

  it("requests stop on disconnect and blocks a replacement until exit", async () => {
    const worker = open(1), id = turn();
    worker.reconcile(1, []);
    const result = worker.start(1, id, signal => new Promise(resolve => {
      signal.addEventListener("abort", () => resolve("cancelled"));
    }));
    worker.disconnect(1);
    worker.connect(machine, 2);
    expect(worker.reconcile(2, [])).toEqual([{ ...id, state: "stopping" }]);
    expect(() => worker.start(2, { ...id, requestId: randomUUID() }, vi.fn())).toThrow();
    expect((await result).state).toBe("cancelled");
    expect(worker.reconcile(2, [])).toEqual([]);
  });

  it("keeps an ambiguous exit unknown until explicitly confirmed, without recording error text", async () => {
    const worker = open(1), id = turn(), run = vi.fn<LinuxRunner>();
    worker.reconcile(1, []);
    const result = await worker.start(1, id, async () => { throw Error("private-fixture-error"); });
    expect(result).toEqual({ ...id, state: "unknown" });
    expect(readFileSync(file).includes("private-fixture-error")).toBe(false);
    const next = open(2);
    expect(next.reconcile(2, [])).toEqual([result]);
    expect(() => next.start(2, turn(), run)).toThrow();
    expect(() => next.recover(2, id, false)).toThrow();
    expect(() => next.recover(2, { ...id, agentId: randomUUID() }, true)).toThrow();
    next.recover(2, id, true);
    expect(next.reconcile(2, [id])).toEqual([{ ...id, state: "failed" }]);
    expect(() => next.start(2, id, run)).toThrow();
    expect(run).not.toHaveBeenCalled();
    expect((await next.start(2, turn(), async () => "completed")).state).toBe("completed");
  });

  it("keeps the confirmed outcome if an old worker reports completion late", async () => {
    const worker = open(1), id = turn();
    worker.reconcile(1, []);
    let report!: () => void;
    const late = worker.start(1, id, () => new Promise(resolve => {
      report = () => resolve("completed");
    }));
    const replacement = open(2);
    expect(replacement.reconcile(2, [id])).toEqual([{ ...id, state: "unknown" }]);
    replacement.recover(2, id, true);
    report();
    const expected = { ...id, state: "failed" };
    expect(await late).toEqual(expected);
    expect(replacement.reconcile(2, [id])).toEqual([expected]);
    expect(() => replacement.start(2, id, vi.fn())).toThrow();
  });

  it("refuses invalid IDs, stale recovery and more than 128 lookups", () => {
    const worker = open(1), id = turn();
    expect(() => worker.reconcile(1, Array(129).fill(id))).toThrow();
    expect(() => worker.recover(1, id, true)).toThrow();
    worker.reconcile(1, []);
    expect(() => worker.start(1, { ...id, requestId: "invalid" }, vi.fn())).toThrow();
    expect(() => worker.start(1, { ...id, agentId: "" }, vi.fn())).toThrow();
    open(2);
    expect(() => worker.recover(1, id, true)).toThrow();
  });

  it.each(["before", "after"])("crash %s acceptance commit never replays a confirmed stop", phase => {
    // Child exits abruptly at the SQLite boundary, without unwinding or closing the database.
    const id = turn(), marker = join(dir, "ran");
    const child = spawnSync(process.execPath, ["--import", "tsx", "--input-type=module", "-e", `
      import { DatabaseSync } from "node:sqlite";
      import { writeFileSync } from "node:fs";
      import { LinuxTurns } from "./src/linux-runtime-turns.ts";
      const [dir, machine, phase, marker, id] = process.argv.slice(1);
      const worker = new LinuxTurns(dir, machine);
      worker.connect(machine, 1);
      worker.reconcile(1, []);
      const exec = DatabaseSync.prototype.exec;
      DatabaseSync.prototype.exec = function(sql) {
        if (sql === "COMMIT" && phase === "before") process.exit(71);
        return exec.call(this, sql);
      };
      await worker.start(1, JSON.parse(id), async () => {
        writeFileSync(marker, "once");
        process.exit(72);
      });
    `, dir, machine, phase, marker, JSON.stringify(id)], {
      env: { HOME: dir, AGEND_HOME: dir, PATH: process.env.PATH }, timeout: 10000, encoding: "utf8",
    });
    expect(child.status, child.stderr).toBe(phase === "before" ? 71 : 72);
    expect(existsSync(marker)).toBe(phase === "after");
    const worker = open(2), run = vi.fn<LinuxRunner>();
    expect(worker.reconcile(2, [id])).toEqual(phase === "before" ? [] : [{ ...id, state: "unknown" }]);
    worker.recover(2, id, true);
    expect(() => worker.start(2, id, run)).toThrow();
    expect(run).not.toHaveBeenCalled();
    expect(open(3).reconcile(3, [id])).toEqual([{ ...id, state: "failed" }]);
  }, 15000);

  it("refuses unsafe, corrupt and linked receipt files", () => {
    const other = join(dir, "other");
    writeFileSync(other, "fixture", { mode: 0o600 });
    symlinkSync(other, file);
    expect(() => open(1)).toThrow("turn-store-unavailable");
    rmSync(file);
    linkSync(other, file);
    expect(() => open(1)).toThrow("turn-store-unavailable");
    rmSync(other);
    expect(() => open(1)).toThrow("turn-store-unavailable");
    rmSync(file);
    chmodSync(dir, 0o755);
    expect(() => open(1)).toThrow("turn-store-unavailable");
  });
});
