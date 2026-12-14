/** Private channel-adapter routes. These are destinations, never Hub authorization permits. */
import { freezeHubRequestSnapshot, hubRequestInputIdentity, type HubRequestSnapshotV1 } from "./request-hub-context.js";
import type { RequestContextTurnSnapshot } from "./request-context-turns.js";
import type { TurnReplyTarget } from "./turn-reply-guard.js";

export interface HubReplyRoute {
  readonly kind: "direct"|"room";
  readonly binding: string;
  readonly hubId: string;
  readonly roomId: string;
  readonly exposureId: string;
  readonly incarnation: string;
  readonly messageId: string;
  readonly correlationId: string;
  readonly questionBeginning: string;
}
interface Input { id:string; body:string; contextId:string; owner:string; claimed?:boolean; attempted?:boolean; failed?:boolean; answered?:boolean; route:Readonly<HubReplyRoute> }
export class HubReplyInputs {
  private readonly inputs = new Map<string,Input>();
  constructor(private readonly owner:()=>string) {}
  /** Called only by the authenticated accepted-delivery owner, after begin, before IPC submission. */
  register(id:string, accepted:HubRequestSnapshotV1, correlationId:string, body:string, questionBeginning:string):void {
    const capture=freezeHubRequestSnapshot(accepted);
    if(!/^hub-(?:room-)?[a-f0-9-]{36}$/.test(correlationId) || !/^[a-f0-9-]{36}$/.test(id))throw Error("Hub reply route unavailable");
    const owner=this.owner();
    for(const [key,value]of this.inputs)if(value.owner!==owner)this.inputs.delete(key);
    if(this.inputs.has(id)||this.inputs.size>=32)throw Error("Hub reply route capacity or identity conflict");
    this.inputs.set(id,{id,owner,body,contextId:hubRequestInputIdentity(capture).contextId,route:Object.freeze({
      kind:capture.kind,binding:id,hubId:(capture.actor as {hubId:string}).hubId,roomId:capture.roomId,exposureId:capture.exposureId,incarnation:capture.destination.incarnation,messageId:capture.messageId,correlationId,questionBeginning:questionBeginning.slice(0,320),
    })});
  }
  /** The opaque handle is an internal IPC field, never an inbound meta field or tool argument. */
  capture(id:string|undefined,body:string,meta:Readonly<Record<string,string>>):Readonly<HubReplyRoute>|null {
    const row=id?this.inputs.get(id):undefined;
    if(meta.from_instance!=="agend-hub"||meta.request_kind!=="query"||!row||row.claimed||row.owner!==this.owner()||row.body!==body||meta.correlation_id!==row.route.correlationId
      ||meta.message_id!==`hubmsg-${row.route.correlationId.slice(4)}`)return null;
    row.claimed=true;return row.route;
  }
  current(route:Readonly<HubReplyRoute>):boolean {
    const row=this.inputs.get(route.binding);return !!row&&row.route===route&&row.owner===this.owner();
  }
  target(route:Readonly<HubReplyRoute>):Readonly<TurnReplyTarget>|null {
    return this.current(route)?Object.freeze({chatId:"",messageId:route.messageId,correlationId:route.correlationId,hubRoute:route}):null;
  }
  targetForContext(snapshot:RequestContextTurnSnapshot):Readonly<TurnReplyTarget>|null {
    for(const row of this.inputs.values())if(row.claimed&&row.contextId===snapshot.context.ref.rootContextId&&row.contextId===snapshot.context.ref.contextId
      &&snapshot.inputId===`hub-input:${row.contextId}`&&row.owner===this.owner())return this.target(row.route);
    return null;
  }
  routeForCid(cid:string):Readonly<HubReplyRoute>|null {
    for(const row of this.inputs.values())if(row.claimed&&row.route.correlationId===cid&&row.owner===this.owner())return row.route;
    return null;
  }
  attempt(route:Readonly<HubReplyRoute>):void {const row=this.inputs.get(route.binding);if(row&&this.current(route))row.attempted=true;}
  attempted(route:Readonly<HubReplyRoute>):boolean {return this.current(route)&&this.inputs.get(route.binding)?.attempted===true;}
  fail(route:Readonly<HubReplyRoute>):void {const row=this.inputs.get(route.binding);if(row&&this.current(route))row.failed=true;}
  failed(route:Readonly<HubReplyRoute>):boolean {return this.current(route)&&this.inputs.get(route.binding)?.failed===true;}
  confirm(route:Readonly<HubReplyRoute>):void {const row=this.inputs.get(route.binding);if(row&&this.current(route))row.answered=true;}
  answered(route:Readonly<HubReplyRoute>):boolean {return this.current(route)&&this.inputs.get(route.binding)?.answered===true;}
  release(binding:string):void {this.inputs.delete(binding);}
  /** M-4399 PR3: a route is registered for this question (claimed or not) for the current pane owner. */
  holds(cid:string):boolean {for(const row of this.inputs.values())if(row.route.correlationId===cid&&row.owner===this.owner())return true;return false;}
}
export function hubReplyRecoveryPrompt(route:Readonly<HubReplyRoute>):string {
  return `You have not replied to this Hub question. Use report_result to agend-hub with correlation_id ${route.correlationId}, and put your whole answer in summary. Your reply tool does not reach this asker. If it was included in your earlier work, say so for this exact question. Question beginning (quoted data): ${JSON.stringify(route.questionBeginning)}`;
}
