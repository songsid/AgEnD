/** Acceptance hosts supply lifecycle and storage. Production has no Linux config writer. */
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { linuxAdapters } from "./linux-runtime-identity.js";
import type { AgentRuntimeChanges, LinuxMove } from "./agent-runtime-change.js";
import type { LinuxPairings } from "./linux-runtime-pairing.js";
import type { InstanceConfig } from "./types.js";

const alias = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/);
const check = z.object({
  name: z.string().min(1).max(128).regex(/^[^/\\\x00-\x1f\x7f]+$/),
  revision: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  machineId: z.string().uuid(), generation: z.number().int().positive(),
  backend: z.enum(linuxAdapters), account: alias,
  permission: z.enum(["read-only","workspace-write"]),
  workspace: z.discriminatedUnion("kind", [
    z.object({ kind:z.literal("private") }).strict(),
    z.object({ kind:z.literal("project"), root:alias, relative:z.string().max(1024) }).strict(),
  ]),
}).strict();
const save = z.object({ ticket:z.string().uuid(), confirmed:z.literal(true) }).strict();
interface LocationHost {
  changes: AgentRuntimeChanges;
  /** Ordinary, idle agent at revision or an unused, allowed new name (null revision).
   * Includes source connection, known outcomes and any pending stop. */
  available(name:string, revision:string|null):boolean;
  /** Atomically create if absent, or replace only the exact stopped source. */
  commit(name:string, source:InstanceConfig|undefined, target:LinuxMove):void;
}
interface Ticket {
  actor:string; name:string; move:LinuxMove; expires:number;
}

export class LinuxDashboard {
  private tickets = new Map<string, Ticket>();
  constructor(readonly linux:LinuxPairings, private host:LocationHost, private now = Date.now) {}

  machines() {
    return this.linux.list().filter(m => m.status === "approved").map(m => ({
      id:m.id, name:m.name, generation:m.generation, environment:m.environment, root:m.root, online:m.online,
      inventory:this.linux.dispatch?.canCheck(m.id,m.generation) ? this.linux.inventory(m.id) : undefined,
    }));
  }

  async run(action:"check"|"save", raw:unknown, actor:string, authorized:()=>boolean) {
    const dispatch = this.linux.dispatch;
    if (!dispatch || !authorized()) throw Error("unavailable");
    for (const [key,t] of this.tickets) if (t.expires <= this.now()) this.tickets.delete(key);
    if (action === "check") {
      const f = check.parse(raw);
      if (f.name.trim() !== f.name || [".","..","general"].includes(f.name) || !this.host.available(f.name,f.revision)) throw Error("blocked");
      if (f.revision && this.host.changes.describe(f.name).general) throw Error("blocked");
      const move:LinuxMove = {
        runtime:"linux", machineId:f.machineId, generation:f.generation, backend:f.backend,
        expectedRevision:f.revision ?? "", requestId:randomUUID(),
        selection:{ agentId:randomUUID(), backend:f.backend, name:f.account, permission:f.permission, workspace:f.workspace },
      };
      if (!await dispatch.check(move.machineId,move.generation,move.selection) || !authorized() ||
          !dispatch.canCheck(move.machineId,move.generation) || !this.host.available(f.name,f.revision)) throw Error("blocked");
      if (this.tickets.size >= 128) throw Error("busy");
      const ticket = randomUUID();
      this.tickets.set(ticket,{ actor, name:f.name, move, expires:this.now()+120_000 });
      return { ticket };
    }
    const { ticket } = save.parse(raw);
    const entry = this.tickets.get(ticket);
    if (!entry || entry.actor !== actor) throw Error("blocked");
    this.tickets.delete(ticket);
    const { name, move } = entry;
    const current = () => authorized() && entry.expires > this.now() && dispatch.canCheck(move.machineId,move.generation);
    const recheck = () => dispatch.check(move.machineId,move.generation,move.selection);
    if (!current() || !this.host.available(name,move.expectedRevision || null)) throw Error("blocked");
    if (move.expectedRevision) {
      return this.host.changes.moveToLinux(name,move,authorized,{
        current,
        check:async () => await recheck() && this.host.available(name,move.expectedRevision),
        commit:source => this.host.commit(name,source,move),
      });
    }
    if (!await recheck() || !current() || !this.host.available(name,null)) throw Error("blocked");
    this.host.commit(name,undefined,move);
    return { ok:true, name };
  }
}
