import type { IncomingMessage } from "node:http";
import { HubSessions } from "../src/hub/sessions.js";
import { randomUUID } from "node:crypto";
import { afterEach, expect, it } from "vitest";
import { s3bRig } from "./helpers/hub-s3b-rig.js";
import { HubAgentCatalogs } from "../src/hub/agent-catalog.js";
import { HubCore } from "../src/hub/http/core.js";
import { personKeyString } from "../src/hub/identity.js";
import type { HubRequestContext } from "../src/hub/types.js";
import Database from "better-sqlite3";
import { applyHubMigrations } from "../src/hub/db.js";
import { HUB_HTTP_MIGRATIONS } from "../src/hub/http/schema.js";
let rig: Awaited<ReturnType<typeof s3bRig>> | undefined;
afterEach(async () => { await rig?.close(); rig = undefined; });
const body = (revision = "a".repeat(64)) => ({ revision, enabled: true, requests: false, agents: [{ instance: "Docs", displayName: "Document helper", description: "Explains documents.", avatar: null, kind: "agent", general: false, shareable: true }] });
async function world() {
  const r = rig = await s3bRig();
  const owner = r.addPerson("owner"), other = r.addPerson("other"), id = randomUUID();
  r.store.mutate({ requestId: randomUUID(), at: Date.now(), actor: { kind: "local-host" }, action: "fixture", result: "completed" }, state => {
    state.fleets.push({ id, owner, generation: 1, credentialHash: "a".repeat(64), status: "active", label: "Laptop" });
  });
  const link = r.link(id, owner, 1, ["welcome-caps-v1", "agent-catalog-v1"]);
  r.http.memberConnected!(link);
  const core = new HubCore(r.httpDeps, r.sql), service = new HubAgentCatalogs(core), sessions = new HubSessions(core);
  service.connected(link);
  const visibleCatalog = (browser?: { cookie: string }) => service.view(sessions.context({ headers: { cookie: browser?.cookie } } as IncomingMessage));
  return { r, owner, other, id, link, visibleCatalog, report: (v: unknown, l = link) => r.http.receive(r.frame("agent.catalog", v, l) as never, l) };
}
it("lists a Fleet only to its owner, with no catalog; the administrator and public agent catalog cannot discover it", async () => {
  const { r, id, report, visibleCatalog } = await world();
  await expect(report(body())).rejects.toMatchObject({ code: "incompatible" });   // S-345: agent.catalog is never accepted
  const owner = await r.signIn("owner"), admin = await r.signIn("admin"), other = await r.signIn("other");
  expect((await visibleCatalog(owner)).fleets).toEqual([{ id, label: "Laptop", connected: true, catalogSupported: false, catalog: null }]);
  for (const session of [admin, other]) expect((await visibleCatalog(session)).fleets).toEqual([]);
  expect(JSON.stringify((await r.call(admin,"GET","/hub/v1/catalog")).json)).not.toContain("Document helper");
  await expect(visibleCatalog()).rejects.toMatchObject({ code: "revoked" });
  expect((await r.call(owner,"GET","/hub/v1/me/agents?owner=other")).status).toBe(404);
});
it("refuses every agent.catalog report as incompatible, even from the current link that offers agent-catalog-v1, and stores nothing", async () => {
  const { r, report, visibleCatalog } = await world();
  await expect(report(body())).rejects.toMatchObject({ code: "incompatible" });
  await expect(report({ revision: "b".repeat(64), enabled: false, requests: false, agents: [] })).rejects.toMatchObject({ code: "incompatible" });
  expect(r.db.prepare("SELECT fleet_id FROM hub_agent_catalogs").all()).toEqual([]);
  const session = await r.signIn("owner");
  expect((await visibleCatalog(session)).fleets[0]).toMatchObject({ catalog: null });
  await r.restartHttp();
  expect((await visibleCatalog(session)).fleets[0]).toMatchObject({ catalog: null });
  r.setEligible("owner",false); await r.refreshPerson("owner");
  await expect(visibleCatalog(session)).rejects.toMatchObject({ code: "revoked" });
});
it("never lists a revoked Fleet and stores no catalog rows", async () => {
  const {r,id,visibleCatalog}=await world();const session=await r.signIn("owner");
  r.store.mutate({requestId:randomUUID(),at:Date.now(),actor:{kind:"local-host"},action:"fixture.revoke",result:"completed"},state=>{
    const f=state.fleets.find(f=>f.id===id)!;f.status="revoked";f.credentialHash=null;
  });
  expect((await visibleCatalog(session)).fleets).toEqual([]);
  expect(r.db.prepare("SELECT fleet_id FROM hub_agent_catalogs").all()).toEqual([]);
});
it("requires a real current cookie session, never a directory-shaped app context or administrator substitution",async()=>{
  const {r,owner}=await world();await r.signIn("owner");
  const service=new HubAgentCatalogs(new HubCore(r.httpDeps,r.sql));
  const session=r.db.prepare("SELECT id FROM hub_sessions WHERE person=?").get(personKeyString(owner)) as {id:string};
  let current=true;
  const ctx:HubRequestContext={requestId:randomUUID(),current:async()=>({kind:"directory",person:owner,sessionId:session.id}),
    requirePerson:async()=>owner,requireAdmin:async()=>{throw Error("not used");},isCurrent:()=>current};
  expect((await service.view(ctx)).fleets).toHaveLength(1);
  for(const altered of [
    {...ctx,current:async()=>({kind:"directory" as const,person:owner,sessionId:`mcp:${randomUUID()}`})},
    {...ctx,current:async()=>({kind:"directory" as const,person:owner,sessionId:randomUUID()})},
    {...ctx,current:async()=>({kind:"directory" as const,person:r.admin,sessionId:session.id})},
  ])await expect(service.view(altered)).rejects.toMatchObject({code:expect.stringMatching(/denied|revoked/)});
  current=false;await expect(service.view(ctx)).rejects.toMatchObject({code:"denied"});
});
it("upgrades the catalog independently without rewriting exposures and refuses the older registry",()=>{
  const db=new Database(":memory:"),older=HUB_HTTP_MIGRATIONS.filter(m=>m.component!=="s3-agent-catalog");
  try {
    applyHubMigrations(db,older);
    db.prepare("INSERT INTO hub_exposures(id,fleet_id,owner,display_name,revision,state,data_view_id,allowed_tools,policy_digest,updated_at) VALUES(?,?,?,'Docs',1,'published','agent','[]',?,42)")
      .run(randomUUID(),randomUUID(),`corp/${randomUUID()}`,"a".repeat(64));
    const before=db.prepare("SELECT * FROM hub_exposures").all();
    applyHubMigrations(db,HUB_HTTP_MIGRATIONS);applyHubMigrations(db,HUB_HTTP_MIGRATIONS);
    expect(db.prepare("SELECT * FROM hub_exposures").all()).toEqual(before);
    expect(db.prepare("SELECT version FROM hub_schema WHERE component='s3-agent-catalog'").get()).toEqual({version:1});
    expect(db.prepare("SELECT * FROM hub_agent_catalogs").all()).toEqual([]);
    expect(()=>applyHubMigrations(db,older)).toThrow(/s3-agent-catalog/);
  }finally{db.close();}
});
