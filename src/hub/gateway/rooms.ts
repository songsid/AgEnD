import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { HubProtocolError } from "../validation.js";
import { gatewayEnabled } from "./schema.js";

type DB=Database.Database;
type Agent={id:string;name:string;tool:string;intro:string;owner:string;ownerName:string;member:string;approved:number};

export function candidates(db:DB,room:string,now:number):Agent[] {
  if(!gatewayEnabled(db))return [];
  return db.prepare(`SELECT a.id,a.name,a.tool,a.intro,a.owner,p.display_name ownerName,m.id member,(r.agent_id IS NOT NULL) approved
    FROM hub_external_agents a JOIN hub_mcp_apps c ON c.id=a.app_id
    JOIN hub_room_members m ON m.subject=a.owner AND m.kind='person' AND m.room_id=?
    JOIN hub_people p ON p.person=a.owner
    JOIN hub_group_rooms g ON g.id=m.room_id
    LEFT JOIN hub_external_rooms r ON r.agent_id=a.id AND r.room_id=m.room_id AND r.owner_member=m.id
    WHERE c.state='active' AND c.person=a.owner AND a.enabled=1 AND p.status='active'
      AND c.seen_at>? AND g.assistant_for IS NULL AND g.archived=0
      AND EXISTS(SELECT 1 FROM hub_mcp_settings WHERE enabled=1)
      AND NOT EXISTS(SELECT 1 FROM hub_mcp_room_policy WHERE room_id=m.room_id AND enabled=0)
    ORDER BY a.id`).all(room,now-30*86400000) as Agent[];
}

export function approveAgent(db:DB,room:string,now:number,choice:{id:string;allow:boolean}) {
  if(!choice.allow) {
    db.prepare("DELETE FROM hub_external_rooms WHERE room_id=? AND agent_id=?").run(room,choice.id);
    return;
  }
  const a=candidates(db,room,now).find(a=>a.id===choice.id);
  if(!a)throw new HubProtocolError("denied");
  db.prepare("INSERT OR IGNORE INTO hub_external_rooms VALUES(?,?,?)").run(room,a.id,a.member);
}

export function addressed(db:DB,room:string,now:number,text:string,ids:string[]) {
  if(!ids.length)return [];
  const eligible=candidates(db,room,now).filter(a=>a.approved);
  return eligible.filter(a=>{
    if(!ids.includes(a.id) || a.name.toLowerCase()==="all")return false;
    const name=a.name.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
    return new RegExp(`(?:^|\\s)@${name}(?![\\w-])`,"u").test(text);
  });
}

export function enqueue(db:DB,agents:Agent[],room:string,parent:string,now:number) {
  for(const a of agents){
    const pending=db.prepare(`SELECT count(*) n FROM hub_gateway_questions WHERE agent_id=? AND expires>?
      AND state IN ('queued','sent','admitted','delivered','consumed','uncertain')`).get(a.id,now) as {n:number};
    if(pending.n>=128)throw new HubProtocolError("backpressure");
    db.prepare("INSERT INTO hub_gateway_questions(id,agent_id,parent,room_id,expires) VALUES(?,?,?,?,?)")
      .run(randomUUID(),a.id,parent,room,now+86400000);
  }
}

export interface Question {
  id:string;agent_id:string;parent:string;room_id:string;expires:number;state:string;sequence:number;
  asker:string;askerName:string;roomName:string;content:string;owner:string;agentName:string;
  answerRules:string|null;rulesVersion:number;
}
export function question(db:DB,app:string,agent:string,id:string,now:number) {
  return db.prepare(`SELECT q.*,p.author_subject asker,p.author_name askerName,p.content_ref content,
      g.name roomName,a.owner,a.name agentName,a.answer_rules answerRules,a.answer_rules_version rulesVersion
    FROM hub_gateway_questions q JOIN hub_external_agents a ON a.id=q.agent_id
    JOIN hub_external_rooms r ON r.agent_id=a.id AND r.room_id=q.room_id
    JOIN hub_room_members o ON o.id=r.owner_member AND o.subject=a.owner AND o.room_id=q.room_id
    JOIN hub_people owner ON owner.person=a.owner AND owner.status='active'
    JOIN hub_group_rooms g ON g.id=q.room_id AND g.archived=0 AND g.assistant_for IS NULL
    JOIN hub_room_posts p ON p.id=q.parent AND p.room_id=q.room_id AND p.author_kind='person' AND p.deleted_at IS NULL
    JOIN hub_room_members m ON m.id=p.author_id AND m.subject=p.author_subject AND m.room_id=q.room_id
    JOIN hub_people asker ON asker.person=m.subject AND asker.status='active'
    WHERE q.id=? AND q.agent_id=? AND a.app_id=? AND a.enabled=1 AND q.expires>?
      AND q.state IN ('queued','sent','admitted','delivered','consumed','uncertain')
      AND NOT EXISTS(SELECT 1 FROM hub_mcp_room_policy WHERE room_id=q.room_id AND enabled=0)`)
    .get(id,agent,app,now) as Question|undefined;
}
