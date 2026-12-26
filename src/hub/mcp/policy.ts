import {gatewayEnabled} from "../gateway/schema.js";
/** Default-off app allowance and default-on room allowance; use existing person/Team/directory identities. */
import { mapResolved, pasteUnits, resolveEntries } from "../people-resolve.js";
import type { GrantPersonResolve } from "../directory/types.js";
import { validPeopleQuery } from "../people-query.js";
import { z } from "zod";
import { personKeyString } from "../identity.js";
import { personFromString, type HubCore, type HubOperationPermit } from "../http/core.js";
import { HUB_ELIGIBILITY_STALE_MS } from "../kept-age.js";
import { HubProtocolError, person, plain, uuid, validated } from "../validation.js";
import type { HubRequestContext, PersonKey } from "../types.js";
import { stamped } from "./read-stamp.js";
import type { HubMcpAppPolicy } from "./auth.js";
import { HubGroupReadOverload } from "../group-policy/errors.js";

const subject = z.strictObject({kind:z.enum(["person","group","team"]),id:plain(128).min(1),name:plain(256).min(1)})
  .refine(v=>v.kind==="person"?person.safeParse(personFromString(v.id)).success:uuid.safeParse(v.id).success);
/** #5914: how long a preview share link may last, in minutes. The administrator's limit is one of these too. */
export const HUB_PREVIEW_SHARE_MINUTES = [15, 60, 480, 1440, 4320, 10_080, 43_200] as const;
const inputSchema=z.strictObject({gateway:z.boolean().optional(),maxMinutes:z.number().refine(n=>HUB_PREVIEW_SHARE_MINUTES.some(m=>m===n)).optional(),revision:z.number().int().min(1),enabled:z.boolean(),everyone:z.boolean(),subjects:z.array(subject).max(256)})
  .refine(v=>new Set(v.subjects.map(s=>s.kind+":"+s.id)).size===v.subjects.length);
interface Row {revision:number;enabled:number;everyone:number;subjects:string;max_minutes?:number}
const image=(v:unknown)=>JSON.stringify(v);

export type AiAppSource = {kind:"everyone"}|{kind:"person"}|{kind:"team";id:string;name:string}|{kind:"group";id:string;name:string};
/**
 * S-300: the AI-app rule for one person, with every source it matched. authorize() decides from this same function, so the
 * administrator's per-person view cannot drift from the decision. `groups` null = no kept AD answer for the person: a
 * group rule then can't be decided (unknown), unless another source already allows.
 */
export function aiAppSources(settings:{enabled:boolean;everyone:boolean},rules:readonly z.infer<typeof subject>[],key:string,
  member:(teamId:string)=>boolean,groups:readonly string[]|null):{outcome:"allow"|"deny"|"unknown";sources:AiAppSource[]} {
  if(!settings.enabled)return {outcome:"deny",sources:[]};
  const sources:AiAppSource[]=[];
  if(settings.everyone)sources.push({kind:"everyone"});
  if(rules.some(s=>s.kind==="person"&&s.id===key))sources.push({kind:"person"});
  for(const s of rules)if(s.kind==="team"&&member(s.id))sources.push({kind:"team",id:s.id,name:s.name});
  const groupRules=rules.filter(s=>s.kind==="group");
  if(groups)for(const s of groupRules)if(groups.includes(s.id))sources.push({kind:"group",id:s.id,name:s.name});
  return {outcome:sources.length?"allow":groups===null&&groupRules.length?"unknown":"deny",sources};
}

const audiencePolicies = {
  apps: { table: "hub_mcp_settings", action: "mcp.settings-changed" },
  previewShares: { table: "hub_preview_share_settings", action: "preview-share.settings-changed" },
} as const;

export class HubAudiencePolicy implements HubMcpAppPolicy {
  private readonly searches=new Map<string,{at:number;used:number}>();
  constructor(
    protected readonly core: HubCore,
    private readonly narrowed: (reason: "feature-disabled" | "not-allowed") => void | Promise<void>,
    private readonly feature: keyof typeof audiencePolicies,
  ) {}
  private row():Row { return this.core.atomic(db=>{
    const row=db.prepare(`SELECT revision,enabled,everyone,subjects${this.feature==="previewShares"?",max_minutes":""} FROM ${audiencePolicies[this.feature].table} WHERE singleton=1`).get() as Row|undefined;
    if(!row)throw new HubProtocolError("unavailable");return row;
  }); }
  read() {const row=this.row();return {...(this.feature==="apps"&&this.core.atomic(db=>gatewayEnabled(db))?{gateway:true}:{}),revision:row.revision,enabled:row.enabled===1,everyone:row.everyone===1,subjects:JSON.parse(row.subjects) as z.infer<typeof subject>[],...(row.max_minutes===undefined?{}:{maxMinutes:row.max_minutes})};}
  async settings(ctx:HubRequestContext) {await ctx.requireAdmin();if(ctx.isCurrent?.()!==true)throw new HubProtocolError("revoked");return this.read();}
  async search(ctx:HubRequestContext,input:unknown) {
    const query=validated(z.strictObject({kind:z.enum(["person","group"]),q:plain(64).refine(q=>q===q.trim()&&validPeopleQuery(q))}),input);
    await ctx.requireAdmin();const who=await ctx.requirePerson(),directory=this.core.deps.directory,people=directory.searchGrantPeople,groups=directory.searchPolicyGroups;
    const at=this.core.now(),key=personKeyString(who);for(const [id,b]of this.searches)if(at<b.at||at-b.at>=60_000)this.searches.delete(id);
    const bucket=this.searches.get(key);if(bucket?bucket.used>=30:this.searches.size>=1024)throw new HubProtocolError("backpressure");
    this.searches.set(key,{at:bucket?.at??at,used:(bucket?.used??0)+1});
    const fence=()=>{this.core.check();if(ctx.isCurrent?.()!==true||this.core.deps.directory!==directory||directory.searchGrantPeople!==people||directory.searchPolicyGroups!==groups)throw new HubProtocolError("revoked");};
    fence();
    if(query.kind==="person") {
      if(!people)throw new HubProtocolError("unavailable");const result=await this.core.readDirectory(who,this.core.groupContext(ctx),()=>people.call(directory,query.q,{exactAdmin:async()=>fence}));fence();
      if(!result.ok)throw new HubProtocolError("unavailable");const rows=validated(z.array(z.strictObject({fromDirectory:z.literal(true).optional(),person,login:plain(256),displayName:plain(256)})).max(20),result.people);
      if(rows.some(p=>p.person.realm!==directory.realm))throw new HubProtocolError("unavailable");return {...(result.accountUnavailable?{accountUnavailable:true}:{}),people:rows,truncated:result.truncated===true};
    }
    if(!groups||directory.groupPolicy!=="ad-direct-guid")throw new HubProtocolError("unavailable");
    const result=await this.core.readDirectory(who,this.core.groupContext(ctx),()=>groups.call(directory,query.q));fence();if(!result.ok)throw new HubProtocolError("unavailable");
    return {groups:validated(z.array(z.strictObject({objectId:uuid,cn:plain(256),dn:plain(2048)})).max(20),result.groups),truncated:result.truncated===true};
  }
  // M-3975: a pasted list of people, under the same admin check, bucket and fence as search.
  async resolve(ctx:HubRequestContext,input:unknown) {
    const body=validated(z.strictObject({entries:resolveEntries}),input);
    await ctx.requireAdmin();const who=await ctx.requirePerson(),directory=this.core.deps.directory,resolve=directory.resolveGrantPeople,people=directory.searchGrantPeople;
    const at=this.core.now(),key=personKeyString(who);for(const [id,b]of this.searches)if(at<b.at||at-b.at>=60_000)this.searches.delete(id);
    const units=pasteUnits(body.entries),bucket=this.searches.get(key);if(bucket?bucket.used+units>30:this.searches.size>=1024)throw new HubProtocolError("backpressure");
    this.searches.set(key,{at:bucket?.at??at,used:(bucket?.used??0)+units});
    const fence=()=>{this.core.check();if(ctx.isCurrent?.()!==true||this.core.deps.directory!==directory||directory.resolveGrantPeople!==resolve||directory.searchGrantPeople!==people)throw new HubProtocolError("revoked");};
    fence();
    const result:GrantPersonResolve=resolve?await this.core.readDirectory(who,this.core.groupContext(ctx),()=>resolve.call(directory,body.entries,{exactAdmin:async()=>fence})):{ok:false,reason:"unsupported"};fence();
    return mapResolved(result,directory.realm,body.entries,p=>({person:p.person,login:p.login,displayName:p.displayName}));
  }
  async save(ctx:HubRequestContext,input:unknown) {
    const value=validated(inputSchema,input), actor=await ctx.requireAdmin(), before=this.row(), directory=this.core.deps.directory;
    if((this.feature!=="apps" && value.gateway!==undefined) || (this.feature!=="previewShares" && value.maxMinutes!==undefined))throw new HubProtocolError("invalid");
    if(value.revision!==before.revision)throw new HubProtocolError("stale");
    const fence=()=>{this.core.check();if(ctx.isCurrent?.()!==true || this.core.deps.directory!==directory || image(this.row())!==image(before))throw new HubProtocolError("stale");};
    for(const selected of value.subjects) {
      if(selected.kind==="team") {
        if(!this.core.atomic(db=>this.core.deps.roomTeams?.read(db,selected.id)))throw new HubProtocolError("not-found");
      } else if(selected.kind==="person") {
        const selectedPerson=personFromString(selected.id);
        if(selectedPerson.realm!==directory.realm || !await this.core.current(selectedPerson))throw new HubProtocolError("denied");
      } else {
        if(!directory.checkPolicyGroup || actor.kind!=="directory")throw new HubProtocolError("unavailable");
        const result=await this.core.readDirectory(actor.person,this.core.groupContext(ctx),()=>directory.checkPolicyGroup!({realm:directory.realm,objectId:selected.id}));
        if(!result.ok || result.group.key.objectId!==selected.id || result.group.key.realm!==directory.realm)throw new HubProtocolError("denied");
      }
      fence();
    }
    const narrows = this.core.atomic((db,tx)=>{
      fence();
      db.prepare(`UPDATE ${audiencePolicies[this.feature].table} SET revision=revision+1,enabled=?,everyone=?,subjects=? WHERE singleton=1`)
        .run(Number(value.enabled),Number(value.everyone),JSON.stringify(value.subjects));
      // A page from before the limit doesn't send it: the limit stays as it is.
      if(value.maxMinutes!==undefined) {
        db.prepare("UPDATE hub_preview_share_settings SET max_minutes=? WHERE singleton=1").run(value.maxMinutes);
        const longest=value.maxMinutes*60_000;   // #5914: from when the link was made, for the links there are too
        db.prepare("UPDATE hub_preview_shares SET expires_at=created_at+@longest WHERE expires_at>created_at+@longest").run({longest});
      }
      if(this.feature==="previewShares" && !value.enabled)db.exec("DELETE FROM hub_preview_shares");
      if(this.feature==="apps" && (!value.enabled || value.gateway!==undefined)) {
        const enabled=value.enabled && value.gateway===true;
        db.prepare("UPDATE hub_gateway_settings SET enabled=?").run(Number(enabled));
        if(!enabled) {
          db.exec(`DELETE FROM hub_mcp_tokens WHERE app_id IN (SELECT app_id FROM hub_external_agents);
            DELETE FROM hub_mcp_codes WHERE app_id IN (SELECT app_id FROM hub_external_agents);
            UPDATE hub_mcp_apps SET state='ended' WHERE state='active' AND id IN (SELECT app_id FROM hub_external_agents);`);
        }
      }
      const auditActor=actor.kind==="directory"?{kind:"person" as const,person:actor.person}:{kind:"local-host" as const};
      // A possible narrowing ends all grants, including unused apps, so remove/re-add
      // cannot revive one. Additions, display edits and everyone-on keep credentials.
      const previous=JSON.parse(before.subjects) as z.infer<typeof subject>[], kept=new Set(value.subjects.map(s=>`${s.kind}:${s.id}`));
      const narrows=before.enabled===1&&(
        !value.enabled||(!value.everyone&&(before.everyone===1||previous.some(s=>!kept.has(`${s.kind}:${s.id}`))))
      );
      if(narrows && this.feature === "apps")void this.narrowed(value.enabled?"not-allowed":"feature-disabled");
      this.core.audit(tx,{requestId:ctx.requestId,actor:auditActor,action:audiencePolicies[this.feature].action,result:"completed"});
      return narrows;
    });
    // #5914: only the links of people who may no longer share end. Saved is saved: a check that fails now is made again later.
    if (narrows && this.feature === "previewShares") try { await this.narrowed(value.enabled ? "not-allowed" : "feature-disabled"); } catch { /* asked on every open too */ }
    return this.read();
  }
  async authorize(who:PersonKey,current:()=>boolean):Promise<HubOperationPermit> {
    const { value: before, unchanged } = stamped(this.core, () => this.row());
    const rules=JSON.parse(before.subjects) as z.infer<typeof subject>[], key=personKeyString(who);
    if(before.enabled!==1 || !current())throw new HubProtocolError("denied");
    const teams=this.core.deps.roomTeams, directory=this.core.deps.directory;
    const teamRules=rules.filter(s=>s.kind==="team");
    const observations=teamRules.length ? this.core.atomic(db=>teamRules.map(s=>({id:s.id,value:teams?.isMember(db,s.id,key)??null}))) : [];
    // Prism (#4805): allowed by AD group facts → this answer ends when those facts reach the 13-hour bound.
    let factsUntil=Number.POSITIVE_INFINITY;
    const assertCurrent=()=>{
      this.core.check();if(!current() || this.core.now()>=factsUntil || (!unchanged() && image(this.row())!==image(before)) || this.core.deps.roomTeams!==teams || this.core.deps.directory!==directory)throw new HubProtocolError("stale");
      if(!observations.length)return;
      const now=this.core.atomic(db=>observations.map(t=>({id:t.id,value:teams?.isMember(db,t.id,key)??null})));
      if(image(now)!==image(observations))throw new HubProtocolError("stale");
    };
    const settings={enabled:true,everyone:before.everyone===1},member=(id:string)=>observations.some(t=>t.id===id&&t.value?.member===true);
    let allowed=aiAppSources(settings,rules,key,member,null).sources.length>0;
    if(!allowed && rules.some(s=>s.kind==="group")) {
      if(!directory.readPolicyGroups || directory.groupPolicy!=="ad-direct-guid")throw new HubProtocolError("unavailable");
      // M-4150 B: the person's kept group facts (HubCore.keptGroups, at most 13 h old), not a directory read per request.
      let facts;
      try{facts=await this.core.keptGroups(who);}
      catch(error){throw new HubProtocolError(error instanceof HubGroupReadOverload?"backpressure":"unavailable");}
      assertCurrent();
      if(facts.kind==="unknown")throw new HubProtocolError("unavailable");
      if(personKeyString(facts.person)!==key)throw new HubProtocolError("unavailable");
      allowed=facts.kind==="complete" && aiAppSources(settings,rules,key,member,facts.groups).outcome==="allow";
      if(allowed && facts.kind==="complete")factsUntil=facts.observedAt+HUB_ELIGIBILITY_STALE_MS;
    }
    assertCurrent();if(!allowed)throw new HubProtocolError("denied");return {assertCurrent};
  }
}

export class HubMcpPolicy extends HubAudiencePolicy {
  constructor(core: HubCore, endAll: (reason: "feature-disabled" | "not-allowed") => void) {
    super(core, endAll, "apps");
  }

  roomEnabled(id:string):boolean {return this.core.atomic(db=>(db.prepare("SELECT enabled FROM hub_mcp_room_policy WHERE room_id=?").get(id) as {enabled:number}|undefined)?.enabled!==0);}
  async saveRoom(ctx:HubRequestContext,id:string,enabled:unknown) {
    const person=await ctx.requirePerson();validated(uuid,id);if(typeof enabled!=="boolean")throw new HubProtocolError("invalid");
    this.core.atomic((db,tx)=>{
      if(ctx.isCurrent?.()!==true || !db.prepare(`SELECT 1 FROM hub_room_members m JOIN hub_group_rooms r ON r.id=m.room_id
        WHERE m.room_id=? AND m.kind='person' AND m.subject=? AND m.role='manager' AND r.assistant_for IS NULL`).get(id,personKeyString(person)))throw new HubProtocolError("denied");
      if(!enabled) db.prepare("DELETE FROM hub_external_rooms WHERE room_id=?").run(id);
      db.prepare("INSERT INTO hub_mcp_room_policy VALUES(?,?) ON CONFLICT(room_id) DO UPDATE SET enabled=excluded.enabled").run(id,Number(enabled));
      this.core.audit(tx,{requestId:ctx.requestId,actor:{kind:"person",person},action:"mcp.room-setting-changed",result:"completed",roomId:id});
    });return {enabled};
  }
}
