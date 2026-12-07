/** Separate owner-only inventory: never used by the shared-agent directory or app tools. */
import type Database from "better-sqlite3";
import { agentCatalogSchema, type HubAgentCatalog } from "./agent-catalog-model.js";
import { personKeyString } from "./identity.js";
import { HubProtocolError, validated } from "./validation.js";
import type { HubCore } from "./http/core.js";
import type { HubLinkContext } from "./server.js";
import type { HubRequestContext } from "./types.js";

export const HUB_AGENT_CATALOG_MIGRATION = Object.freeze({ component:"s3-agent-catalog",version:1,up(db:Database.Database) {
  db.exec("CREATE TABLE hub_agent_catalogs(fleet_id TEXT PRIMARY KEY,owner TEXT NOT NULL,generation INTEGER NOT NULL,revision TEXT NOT NULL,body TEXT NOT NULL,received_at INTEGER NOT NULL)");
} });
interface Row { owner:string;generation:number;revision:string;body:string;received_at:number }
/**
 * S-345: agent-catalog-v1 is never offered (no member reports a catalog), so a row left by an earlier build is only a
 * stale claim. Cleared at every Hub start instead of by a schema version bump, so an older Hub build still opens the
 * database. Returns the number of rows dropped.
 */
export function clearStaleAgentCatalogs(db: Database.Database): number {
  return db.prepare("DELETE FROM hub_agent_catalogs").run().changes;
}
export class HubAgentCatalogs {
  private readonly links=new Map<string,HubLinkContext>();
  private readonly reports=new WeakSet<HubLinkContext>();
  constructor(private readonly core:HubCore) {}
  connected(link:HubLinkContext):void { if(link.current())this.links.set(link.fleetId,link); }
  prune():void {
    this.core.atomic(db=>{
      const fleets=this.core.deps.store.read().fleets;
      for(const row of db.prepare("SELECT fleet_id,owner,generation FROM hub_agent_catalogs").all() as (Row&{fleet_id:string})[]) {
        if(!fleets.some(f=>f.id===row.fleet_id&&f.status==="active"&&f.generation===row.generation&&personKeyString(f.owner)===row.owner)) db.prepare("DELETE FROM hub_agent_catalogs WHERE fleet_id=?").run(row.fleet_id);
      }
    });
  }
  async owner(ctx: HubRequestContext) {
    const person = await ctx.requirePerson(), actor = await ctx.current();
    const current = () => this.core.live() && ctx.isCurrent?.() === true;
    if (ctx.application || actor.kind !== "directory" || actor.sessionId.startsWith("mcp:")
      || personKeyString(actor.person) !== personKeyString(person) || !current()) throw new HubProtocolError("denied");
    const assertCurrent = () => this.core.atomic(db => {
      const session = db.prepare("SELECT person,state,directory_epoch,expires_at FROM hub_sessions WHERE id=?").get(actor.sessionId) as { person: string; state: string; directory_epoch: number; expires_at: number } | undefined;
      if (!current() || !session || session.person !== personKeyString(person) || session.state !== "active"
        || session.directory_epoch !== this.core.directoryEpoch || session.expires_at <= this.core.now()) throw new HubProtocolError("revoked");
    });
    assertCurrent(); return { person, actor, assertCurrent };
  }
  /** Internal owner queue view; the browser caller is checked separately and never selected from input. */
  reportOf(fleetId: string, batchDb?: Database.Database, state?: ReturnType<HubCore["deps"]["store"]["read"]>) {
    const read = <T>(work: (db: import("better-sqlite3").Database) => T): T => batchDb ? work(batchDb) : this.core.atomic(work);
    return read(db => {
      const fleet = (state ?? this.core.deps.store.read()).fleets.find(row => row.id === fleetId);
      const row = db.prepare("SELECT * FROM hub_agent_catalogs WHERE fleet_id=?").get(fleetId) as Row | undefined;
      const link = this.links.get(fleetId);
      if (!fleet || fleet.status !== "active" || !row || row.generation !== fleet.generation || row.owner !== personKeyString(fleet.owner)) return null;
      return { fleet, catalog: validated(agentCatalogSchema, JSON.parse(row.body)), link: link?.current() && this.reports.has(link) ? link : null };
    });
  }
  async view(ctx:HubRequestContext) {
    const { person, assertCurrent } = await this.owner(ctx);
    this.prune();
    return this.core.atomic(db=>{
      assertCurrent();
      return {fleets:this.core.deps.store.read().fleets.filter(f=>f.status==="active"&&personKeyString(f.owner)===personKeyString(person)).map(f=>{
        const row=db.prepare("SELECT * FROM hub_agent_catalogs WHERE fleet_id=?").get(f.id) as Row|undefined;
        const link=this.links.get(f.id),connected=link?.current()===true;
        return {id:f.id,label:f.label??null,connected,catalogSupported:connected?this.reports.has(link!):null,
          catalog:row?{...validated(agentCatalogSchema,JSON.parse(row.body)) as HubAgentCatalog,at:row.received_at}:null};
      })};
    });
  }
  close():void {this.links.clear();}
}
