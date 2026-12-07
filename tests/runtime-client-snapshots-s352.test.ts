import { createServer, type Server } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RuntimeClient, type RuntimeBridge } from "../src/runtime-client.js";
import { RuntimeClientStore } from "../src/runtime-client-store.js";
import { RuntimeCoordinator } from "../src/runtime-coordinator.js";
import type { WindowsCliProbe, WindowsCliTask, WindowsRunOptions } from "../src/windows-cli.js";

// S-352 F4: the client keeps a comparison image only for live runs. A finished run's image is dropped once it is
// committed, and an identical repeat of a finished run is compared with the store's copy and not written again.

const directories: string[] = [], clients: RuntimeClient[] = [], hubs: RuntimeCoordinator[] = [], servers: Server[] = [];
function home(): string { const path = mkdtempSync(join(tmpdir(), "agend-runtime-snapshots-")); directories.push(path); return path; }
const input = () => ({ requestId: randomUUID(), cli: "codex" as const, cwd: "C:\\workspace", prompt: "Private fixture request; never invoke a real CLI", sandbox: "read-only" as const });

class FakeBridge implements RuntimeBridge {
  readonly tasks = new Map<string, WindowsCliTask>();
  readonly options = new Map<string, WindowsRunOptions>();
  readonly probe = vi.fn(async (): Promise<WindowsCliProbe> => ({ home: "C:\\Users\\fixture", clis: [], probedAt: 1 }));
  readonly prepareWorkspace = vi.fn(async (agentId: string) => `C:\\Users\\fixture\\.agend\\workspaces\\${agentId}`);
  start(raw: unknown, _authorized?: () => boolean, options: WindowsRunOptions = {}): WindowsCliTask {
    const task = raw as ReturnType<typeof input>;
    this.options.set(task.requestId, options);
    const snapshot: WindowsCliTask = { id: task.requestId, cli: task.cli, cwd: task.cwd, sandbox: task.sandbox, status: "running", startedAt: Date.now(), output: "" };
    this.tasks.set(snapshot.id, snapshot); return { ...snapshot };
  }
  get(id: string): WindowsCliTask | null { const task = this.tasks.get(id); return task ? { ...task } : null; }
  complete(id: string, output: string): void {
    const task = this.tasks.get(id)!;
    Object.assign(task, { status: "completed", finishedAt: Date.now(), outcomeConfirmed: true, output });
    this.options.get(id)?.onSettled?.({ ...task });
  }
  cancel(id: string): WindowsCliTask {
    const task = this.tasks.get(id); if (!task) throw Error("missing fixture");
    Object.assign(task, { status: "cancelled", finishedAt: Date.now(), outcomeConfirmed: true }); this.options.get(id)?.onSettled?.({ ...task }); return { ...task };
  }
  close(): void { for (const task of this.tasks.values()) if (!task.finishedAt) this.cancel(task.id); }
  releaseUnknown(_id: string): void {}
}

async function fixture() {
  const hubHome = home(), hub = new RuntimeCoordinator(hubHome); hubs.push(hub);
  const pairing = hub.createPairing(), pending = hub.pair({ code: pairing.code, name: "Fixture Windows", platform: "win32" });
  hub.approve(pending.machineId, hub.machine(pending.machineId)?.pairingFingerprint);
  const claim = hub.claim({ machineId: pending.machineId, claimSecret: pending.claimSecret }); if (claim.status !== "approved") throw Error("Pairing fixture failed");
  const server = createServer((req, res) => { if (!hub.handlePublicRequest(req, res, new URL(req.url ?? "/", "http://localhost"))) { res.writeHead(404); res.end(); } });
  servers.push(server); server.on("upgrade", (req, socket, head) => { if (!hub.handleUpgrade(req, socket, head)) socket.destroy(); });
  server.listen(0, "127.0.0.1"); await once(server, "listening"); const address = server.address(); if (!address || typeof address === "string") throw Error("No fixture port");
  const base = `http://127.0.0.1:${address.port}`, store = new RuntimeClientStore(home()), bridge = new FakeBridge();
  store.saveCredentials({ server: base, machineId: claim.machineId, credential: claim.credential, name: "Fixture Windows" });
  const client = new RuntimeClient({ store, bridge, reconnectMs: 25, disconnectGraceMs: 500, pollMs: 10 }); clients.push(client); await client.start();
  await vi.waitFor(() => expect(client.online()).toBe(true));
  return { hub, machineId: claim.machineId, store, bridge, client };
}
afterEach(async () => {
  for (const client of clients.splice(0)) await client.stop();
  for (const hub of hubs.splice(0)) hub.close();
  for (const server of servers.splice(0)) { server.closeAllConnections(); await new Promise<void>(done => server.close(() => done())); }
  for (const path of directories.splice(0)) { if (!resolve(path).startsWith(resolve(tmpdir()) + sep)) throw Error("Unexpected fixture path"); rmSync(path, { recursive: true, force: true }); }
});

describe("the Runtime client's comparison snapshots", () => {
  it("keeps an image only while a run is live, and an identical repeat of a finished run is not written again", async () => {
    const f = await fixture(), runs: string[] = [];
    for (let i = 0; i < 12; i++) {
      const task = input(); runs.push(task.requestId);
      await f.hub.call(f.machineId, "run", { task });
      if (i === 0) expect(f.client.snapshotCountForTests()).toBe(1);
      f.bridge.complete(task.requestId, `result ${i}`);
      await vi.waitFor(() => expect(f.hub.task(task.requestId)?.status).toBe("completed"));
    }
    expect(f.client.snapshotCountForTests()).toBe(0);
    const write = vi.spyOn(f.store, "update");
    f.bridge.options.get(runs[0])!.onSettled!({ ...f.bridge.tasks.get(runs[0])! });
    expect(write).not.toHaveBeenCalled();
    expect(f.client.snapshotCountForTests()).toBe(0);
  });
});
