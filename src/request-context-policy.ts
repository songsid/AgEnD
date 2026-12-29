import { isDirectHubQuestion, isHubReactionTarget } from "./hub-report-target.js";
import {labelUnprovedRequest} from "./request-context-unproved-label.js";
/** Dormant H operation policy. Installation belongs to L; arguments never supply a call admission. */
import {HubOwnerNoteArgs} from "./outbound-schemas.js";
import {expandCompositeCall} from "./channel/mcp-tools.js";
import {CONNECTOR_CALL_TOOL} from "./connector-tools.js";
import type {TurnReplyRouteLease} from "./turn-reply-guard.js";
import type {RequestContextCallAdmission} from "./request-context-call.js";
import {labelHubRequest} from "./request-hub-context.js";
import type {NewOutboxDelivery} from "./delivery-outbox.js";
import type {RequestOperationBindingV1,RequestContextV1} from "./request-context-protocol.js";
import {getLocale,type Locale} from "./locale.js";

export const REQUEST_CONTEXT_POLICY_COPY={
 en:{room:"Not available: a Hub request can read history only in its original group room.",destination:"Not sent: reply through the agent that asked.",fleet:"Not available for Hub requests: this shows the owner's own Fleet details.",uncovered:"Nothing changed: we can't tell who asked for this.",interrupted:"This agent was interrupted; this contact needs one approval.",stale:"Not sent: the originating request is no longer current.",forwards:"Not sent: Hub requests can't forward owner approvals.",steer:"Not sent: this request can't interrupt another task.",broadcast:"Not sent: choose one agent for this message.",deferred:"Nothing changed: this Hub request can't hand off tasks.",team:"Nothing changed: during a Hub request, only the shared agent can hand off tasks, and only to its own team.",tasks:"Nothing changed: Hub requests can't create or change task cards.",schedules:"Nothing changed: Hub requests can't create or change scheduled work.",agents:"Nothing changed: Hub requests can't create agents.",teams:"Nothing changed: Hub requests can't create teams.",decisions:"Nothing changed: Hub requests can't create or change shared rules.",outside:"Nothing changed: this request can't change tasks, schedules, agents, teams or rules.",settings:"Nothing changed: ask the owner to start a new request.",adminapp:"Nothing changed: this agent's administrators are the ones listed for its own chat app. Ask from there, or from the dashboard on the AgEnD computer.",hubturn:"Not sent: this turn answers a Hub question. Use report_result to answer agend-hub, or hub_owner_note to leave your owner a message for after this turn.",hubunknown:"Not sent: AgEnD couldn't confirm this turn may post in your owner's chat. Try again in a moment.",audience:"Not sent: this reply must stay in its original Hub conversation.",invalid:"Not sent: this operation is not supported for this request."},
 "zh-TW":{room:"Hub 的請求只能讀取原本群組房間的歷史。",destination:"未送出：請透過提出請求的 Agent 回覆。",fleet:"Hub 的請求不能用：這會顯示擁有者自己的 Fleet 資料。",uncovered:"沒有變更：無法確認這是誰的要求。",interrupted:"這個 Agent 曾中斷；這次聯絡需要核准一次。",stale:"未送出：原本的請求已不再有效。",forwards:"未送出：Hub 請求不能轉交擁有者核准。",steer:"未送出：這個請求不能插入另一項工作。",broadcast:"未送出：請選一個 Agent 接收這則訊息。",deferred:"沒有變更：這個 Hub 請求不能交派任務。",team:"沒有變更：處理 Hub 請求時，只有被分享的 Agent 能交派任務，而且只能交給它自己的團隊。",tasks:"沒有變更：Hub 的請求不能新增或修改任務卡。",schedules:"沒有變更：Hub 的請求不能新增或修改排程的工作。",agents:"沒有變更：Hub 的請求不能建立 Agent。",teams:"沒有變更：Hub 的請求不能建立團隊。",decisions:"沒有變更：Hub 的請求不能新增或修改共用規則。",outside:"沒有變更：這個請求不能改動任務、排程、Agent、團隊或共用規則。",settings:"沒有變更：請由擁有者另外提出這件事。",adminapp:"沒有變更：這個 Agent 只接受它所在聊天平台的管理員。請改從那個平台，或 AgEnD 電腦上的儀表板提出。",hubturn:"未送出：這輪在回答 Hub 問題。用 report_result 回覆 agend-hub，或用 hub_owner_note 留言給擁有者，這輪結束後送出。",hubunknown:"未送出：AgEnD 無法確認這一輪能不能傳訊息給擁有者。請稍後再試。",audience:"未送出：這個回覆只能留在原本的 Hub 對話。",invalid:"未送出：這個請求不支援這項操作。"},
}as const;
export type RequestContextPolicyCode=keyof typeof REQUEST_CONTEXT_POLICY_COPY.en;
export class RequestContextPolicyError extends Error {
 readonly code:string;
 constructor(readonly reason:RequestContextPolicyCode,locale:Locale=getLocale(),next="") {super(REQUEST_CONTEXT_POLICY_COPY[locale][reason]+next);this.name="RequestContextPolicyError";this.code=`request-context-${reason}`;}
}
/** M-5396: the question shows the room's name, and only its ID is accepted here: the refusal gives the ID of the asker's own room. */
export const HUB_HISTORY_ROOM_ID={en:" Use its room ID: ","zh-TW":"請用這個房間 ID："}as const;
const READS=new Set(["download_attachment","list_instances","describe_instance","list_teams","list_models","get_fleet_status","get_fleet_config","get_web_settings","get_usage","get_effort","get_instance_logs","kiro_engine_status","get_cache_report","get_usage_report","list_decisions","list_schedules","list_deployments","validate_config","delivery_status","contact_state","hub_policy","hub_room_list","hub_room_history","hub_room_members","hub_people_search","list_emojis","preview_emojis","list_stickers","preview_stickers","get_web_theme","get_web_appearance","preview_web_appearance","office_view","office_pack_check","office_pack_list"]);
const HUB_PRIVATE_READS=new Set(["hub_policy","get_fleet_config","get_web_settings","get_instance_logs","get_usage","get_cache_report"]);
const TASK_READS=new Set(["list","get","mine","projects"]);
const CONTACTS=new Set(["send_to_instance","request_information","report_result","delegate_task","broadcast"]);
const DERIVATIVES=new Set(["post_decision","update_decision","create_schedule","update_schedule","delete_schedule","create_instance","deploy_template","create_team"]);
/** #4972: read live from the Fleet. `rootSource` is the agent a Hub request reached (its root context's source). */
export interface RequestHubTeam {
 sameTeam(source:string,target:string):boolean;
 /** The source of a stored root context: the agent the Hub request reached. */
 rootSource(rootContextId:string):string|undefined;
}
export interface RequestContextOperation {
 instance:string;tool:string;args:Record<string,unknown>;admission?:RequestContextCallAdmission;replyRoute?:TurnReplyRouteLease;
 /** S-339, C7: the agent's owner allowed its MCP servers in Hub answers. Set from the agent's config, never from args. */
 connectorsInHub?:boolean;
 /** #4972: the Fleet's live team answer. Set by the Fleet, never from args. */
 hubTeam?:RequestHubTeam;
}
export interface RequestContextOperationPermit {
 readonly kind:"ordinary"|"read"|"needs-approval"|"relay"|"hub-answer"|"hub-react"|"hub-post";
 readonly tool:string;readonly args:Record<string,unknown>;readonly context?:RequestContextV1;
}
const localRecoveryAudience=(context:RequestContextV1):boolean=>context.sourceAudience.kind==="instance"&&context.returnAudience?.kind==="instance"&&context.returnAudience.ref===context.sourceAudience.ref;
const hasForward=(args:Record<string,unknown>):boolean=>{
 const values=[args.forwards,(args.meta&&typeof args.meta==="object"?(args.meta as Record<string,unknown>).forwards:undefined),args.receiptId,args.receipt_id];
 return values.some(value=>value!==undefined&&value!==null&&(Array.isArray(value)?value.length>0:typeof value==="string"?value.length>0:true));
};
const isSteer=(args:Record<string,unknown>):boolean=>args.steer!==undefined&&args.steer!==false||args.requestedKind==="steer"||args.kind==="steer"||args.type==="steer";
/**
 * M-4283 (H1, Fable F1): what a Hub answer turn may do, whether or not the request-context policy is installed — the
 * policy's own Hub rules (the derivative codes, then hubOperation) wherever they need no request context, so the same
 * words. Like hubOperation it denies by default; null lets the call through to its own checks and, when installed, the
 * policy. Without a context two checks stay with their handlers: hub_room_history's room and hub_room_post's audience.
 */
export function hubTurnFloorCode(rawTool:string,rawArgs:Record<string,unknown>):RequestContextPolicyCode|null {
 const expanded=expandCompositeCall(rawTool,rawArgs);if("error"in expanded)return "invalid";
 const {name:tool,args}=expanded,read=READS.has(tool)||tool==="task"&&TASK_READS.has(String(args.action));
 if(DERIVATIVES.has(tool)||tool==="task"&&!read)return tool==="task"?"tasks":tool.endsWith("_schedule")?"schedules":["create_instance","deploy_template"].includes(tool)?"agents":tool==="create_team"?"teams":"decisions";
 if(tool==="hub_owner_note")return null; // A live turn is required by the note handler.
 if(tool===CONNECTOR_CALL_TOOL)return null; // C7: connectorPermission decides, policy or not
 if(HUB_PRIVATE_READS.has(tool))return "fleet";
 if(tool==="broadcast")return "broadcast";
 if(CONTACTS.has(tool))return hasForward(args)?"forwards":isSteer(args)?"steer":null;
 if(read)return null;
 if(tool==="hub_room_post")return hasForward(args)?"forwards":null;
 if(tool==="react"&&typeof args.message_id==="string"&&isHubReactionTarget(args.message_id))return null; // its owner checks the question
 // A direct reaction claims the same leased answer as report_result. The representative rejects test
 // questions and unsupported links. A group reaction still has its separate room operation.
 if (call.name === "react" && isDirectHubQuestion(correlationId) && call.args.message_id === correlationId) {
  if (hasForward(call.args)) throw new RequestContextPolicyError("forwards");
  return;
 }
 // M-4356: a channel post from a Hub turn says why and what to do, not the catch-all.
 if(["reply","edit_message","react"].includes(tool))return "hubturn";
 return "settings";
}
/** Uses canonical server tool/action plus D's immutable lease; never looks up a later active turn. */
export function assertRequestContextOperation(input:RequestContextOperation,locale:Locale=getLocale()):RequestContextOperationPermit {
 const refuse=(code:RequestContextPolicyCode):never=>{throw new RequestContextPolicyError(code,locale);};
 const expanded=expandCompositeCall(input.tool,input.args);if("error"in expanded)return refuse("invalid");
 const {name:tool,args}=expanded,read=READS.has(tool)||tool==="task"&&TASK_READS.has(String(args.action));
 const admission=input.admission;
 if(admission?.coverage!=="covered"){
  if(tool==="hub_room_history")return refuse("uncovered");
  if(read)return {kind:"read",tool,args};
  if(["send_to_instance","request_information","report_result"].includes(tool)&&(args.target_instance??args.instance_name)!=="agend-hub"){
   if(hasForward(args))return refuse("forwards");
   if(args.steer!==undefined&&args.steer!==false)return refuse("steer");
   if(args.request_kind==="task")return refuse("deferred");
   return {kind:"needs-approval",tool,args};
  }
  return refuse("uncovered");
 }
 const {lease}=admission;
 if(!lease.current()||lease.snapshot.owner.instance!==input.instance)return refuse("stale");
 const context=lease.snapshot.context,hub=context.ingress==="hub";
 // A channel action is a response to an actually delivered human turn, never a latest-chat lookup.
 if(["reply","edit_message","react"].includes(tool)){
  // M-4370: a react on a Hub room question isn't a post in the owner's chat: it goes on to the Hub checks (the hub-react
  // permit), where its owner admits only that question's agent. M-4356: any other channel action says why, and
  // report_result to agend-hub instead.
  if(hub)return tool==="react"&&typeof args.message_id==="string"&&isHubReactionTarget(args.message_id)
   ?hubOperation(context,tool,args,read,locale,input.hubTeam):refuse("hubturn");
  if(!input.replyRoute||input.replyRoute.binding!==lease.snapshot.token||!input.replyRoute.current())return refuse("destination");
  return {kind:"ordinary",tool,args,context};
 }
 // Initial shared rollout cannot create durable outside derivatives without their parent contract.
 if(context.ingress!=="owner"&&(DERIVATIVES.has(tool)||tool==="task"&&!read))return refuse(hub?tool==="task"?"tasks":tool.endsWith("_schedule")?"schedules":["create_instance","deploy_template"].includes(tool)?"agents":tool==="create_team"?"teams":"decisions":"outside");
 if(context.initiatingActor.kind==="unknown"&&!read&&!CONTACTS.has(tool))return refuse("settings");
 if(context.initiatingActor.kind==="unknown"){
  if(hub&&tool==="hub_room_history")return refuse("room");
  if(hub&&!localRecoveryAudience(context))return refuse("uncovered");
  if(hub&&HUB_PRIVATE_READS.has(tool))return refuse("fleet");
  if(["send_to_instance","request_information","report_result"].includes(tool)&&(args.target_instance??args.instance_name)!=="agend-hub"){
   if(hasForward(args))return refuse("forwards");
   if(args.steer!==undefined&&args.steer!==false||args.requestedKind==="steer"||args.kind==="steer"||args.type==="steer")return refuse("steer");
   if(args.request_kind==="task")return refuse("deferred");
   return {kind:"needs-approval",tool,args,context};
  }
  if(hub&&read)return {kind:"read",tool,args,context};
  if(hub)return refuse(tool==="broadcast"?"broadcast":"uncovered");
 }
 if(!hub&&tool==="hub_owner_note")return refuse("settings");
 if(!hub)return {kind:"ordinary",tool,args,context};
 if(tool===CONNECTOR_CALL_TOOL)return input.connectorsInHub===true?{kind:"ordinary",tool,args,context}:refuse("settings"); // S-339, C7
 return hubOperation(context,tool,args,read,locale,input.hubTeam);
}
/** Additional restriction for an administrator-defined sharing policy, scoped to the
 * daemon-owned Hub input. The ordinary Hub route still verifies and delivers the result. */
export function assertSharingPolicyAnswer(correlationId: string, tool: string, args: Record<string, unknown>): void {
 const call = expandCompositeCall(tool, args);
 if ("error" in call) throw new RequestContextPolicyError("settings");
 // M-4356: a channel post in this (known) Hub answer turn says why and what to do. A react on the Hub room question stays
 // refused with its earlier text: under a sharing policy a group turn answers only with report_result (M-4370 decision).
 if (["reply","edit_message","react"].includes(call.name) && !(call.name==="react" && typeof call.args.message_id==="string" && /^hub-room-[a-f0-9-]{36}$/.test(call.args.message_id)))
  throw new RequestContextPolicyError("hubturn");
 // A note only fills the current turn's owner slot. Fleet rechecks the route after the turn ends.
 if (call.name === "hub_owner_note" && HubOwnerNoteArgs.safeParse(call.args).success) return;
 if (call.name !== "report_result") throw new RequestContextPolicyError("settings");
 if (hasForward(call.args)) throw new RequestContextPolicyError("forwards");
 if (call.args.target_instance !== "agend-hub" || call.args.correlation_id !== correlationId) {
  throw new RequestContextPolicyError("audience");
 }
}
function hubOperation(context:RequestContextV1,tool:string,args:Record<string,unknown>,read:boolean,locale:Locale,hubTeam?:RequestHubTeam):RequestContextOperationPermit {
 const refuse=(code:RequestContextPolicyCode):never=>{throw new RequestContextPolicyError(code,locale);};
 if(!("platform"in context.initiatingActor)||context.initiatingActor.platform!=="hub")return refuse("uncovered");
 if(tool==="hub_room_history"&&context.sourceAudience.kind!=="room")return refuse("room");
 if(tool==="hub_room_history"&&args.room!==context.sourceAudience.ref)throw new RequestContextPolicyError("room",locale,`${HUB_HISTORY_ROOM_ID[locale]}${context.sourceAudience.ref}`);
 if(HUB_PRIVATE_READS.has(tool))return refuse("fleet");
 if(tool==="broadcast")return refuse("broadcast");
 if(CONTACTS.has(tool)){
  if(hasForward(args))return refuse("forwards");
  if(args.steer!==undefined&&args.steer!==false||args.requestedKind==="steer"||args.kind==="steer"||args.type==="steer")return refuse("steer");
  const target=args.target_instance??args.instance_name;
  // #4972: only the shared agent the Hub reached (the root context's source) may hand a task, and only to another
  // instance on its own Fleet team, read now. A teammate's turn has its own source, so it can never pass a task on;
  // it reports back. The task carries this Hub context and its restrictions; only the shared agent answers the Hub.
  if(tool==="delegate_task"||args.request_kind==="task"){
   // The root context is the Hub turn itself (stored only once it contacts someone); a child's root is always stored first.
   const shared=context.ref.contextId===context.ref.rootContextId?context.source.instance:hubTeam?.rootSource(context.ref.rootContextId);
   if(typeof target!=="string"||target==="agend-hub"||typeof shared!=="string"||context.source.instance!==shared||target===shared||hubTeam?.sameTeam(shared,target)!==true)return refuse("team");
  }
  return {kind:target==="agend-hub"?"hub-answer":"relay",tool,args,context};
 }
 if(read)return {kind:"read",tool,args,context};
 if(tool==="hub_owner_note"&&context.ref.contextId===context.ref.rootContextId)return {kind:"ordinary",tool,args,context};
 if(tool==="hub_room_post"){
  if(hasForward(args))return refuse("forwards");
  const audience=context.returnAudience??context.sourceAudience;
  if(!["hub","room"].includes(audience.kind)||args.room!==audience.ref)return refuse("audience");
  return {kind:"hub-post",tool,args,context}; // The real Hub owner must also check issuer/current sharing/room/mute.
 }
 if(tool==="react"&&typeof args.message_id==="string"&&isHubReactionTarget(args.message_id))return {kind:"hub-react",tool,args,context}; // Owning adapter checks exact question, never the prefix alone.
 return refuse("settings");
}

export interface RequestContextPolicyPort {
 assert(input:RequestContextOperation):RequestContextOperationPermit;
 /** L's one publication predicate. Staged ports are not an installed Fleet. Never read from model/config arguments. */
 installed?():boolean;
 installedMode?():"active"|"draining"|"off"|null;
 /** Rendering only: an exact fenced replacement may stage its launch instructions before publication. Never serving authority. */
 instructionMode?():"active"|"draining"|"off"|null;
}
/** Mode is required for serving decisions; a capable Off/Draining installation is not Active. */
export function requestContextInstalledMode(policy:RequestContextPolicyPort|undefined):"active"|"draining"|"off"|null {
 try {
  if(policy?.installedMode){const mode=policy.installedMode();return mode==="active"||mode==="draining"||mode==="off"?mode:null;}
  // Compatibility for H's explicit trusted test/embedding port. L supplies the mode-aware publication.
  return policy?.installed?.()===true?"active":null;
 }catch{return null;}
}
export function requestContextPolicyInstalled(policy:RequestContextPolicyPort|undefined):boolean {return requestContextInstalledMode(policy)!==null;}
/** Instructions/managed skills only. An explicit candidate mode never changes installedMode or admission. */
export function requestContextInstructionMode(policy:RequestContextPolicyPort|undefined):"active"|"draining"|"off"|null {
 try {
  const mode=policy?.instructionMode?policy.instructionMode():requestContextInstalledMode(policy);
  return mode==="active"||mode==="draining"||mode==="off"?mode:null;
 }catch{return null;}
}
export interface RequestContextPolicyContext {requestContextPolicy?:RequestContextPolicyPort;readonly requestContextCallAdmission?:RequestContextCallAdmission}
export function requireRequestContextPolicy(ctx:RequestContextPolicyContext,instance:string,tool:string,args:Record<string,unknown>,admission?:RequestContextCallAdmission,replyRoute?:TurnReplyRouteLease,connectorsInHub?:boolean):RequestContextOperationPermit|undefined {
 return ctx.requestContextPolicy?.assert({instance,tool,args,admission:admission??ctx.requestContextCallAdmission,replyRoute,...(connectorsInHub?{connectorsInHub}:{})});
}
/** Immutable persisted images have no live originating lease after a hold; only static constraints are revalidated here. */
export function assertRequestHubContactImage(context:RequestContextV1,binding:RequestOperationBindingV1,delivery:Pick<NewOutboxDelivery,"payload"|"forwards"|"kind"|"requestedKind">,hubTeam?:RequestHubTeam):boolean {
 if(context.ingress!=="hub")return false;
 if(context.initiatingActor.kind==="unknown"){
  if(!localRecoveryAudience(context))throw new RequestContextPolicyError("uncovered");
  const payload=delivery.payload,meta=payload.meta;
  if(!["send_to_instance","request_information","report_result"].includes(binding.verb)||binding.target.instance==="agend-hub"||delivery.kind!=="fleet_inbound"||delivery.requestedKind==="steer"||payload.type!=="fleet_inbound"||typeof payload.content!=="string"||!meta||typeof meta!=="object"||Array.isArray(meta)||Object.values(meta).some(value=>typeof value!=="string"))throw new RequestContextPolicyError("invalid");
  if(hasForward({forwards:delivery.forwards,meta}))throw new RequestContextPolicyError("forwards");
  if((meta as Record<string,string>).request_kind==="task")throw new RequestContextPolicyError("deferred");
  const routing=meta as Record<string,string>,prefix=labelUnprovedRequest(context,"",routing);
  if(!payload.content.startsWith(prefix))throw new RequestContextPolicyError("invalid");
  labelUnprovedRequest(context,payload.content.slice(prefix.length),routing);
  return false; // Unknown Hub recovery always needs its own decision; it is never M-3661 pass-through.
 }
 if(!("platform"in context.initiatingActor)||context.initiatingActor.platform!=="hub")return false;
 const payload=delivery.payload as Record<string,unknown>,meta=payload.meta;
 if(!meta||typeof meta!=="object"||Array.isArray(meta)||Object.values(meta).some(value=>typeof value!=="string")||typeof payload.content!=="string")throw new RequestContextPolicyError("invalid");
 const permit=hubOperation(context,binding.verb,{forwards:delivery.forwards,meta,steer:delivery.kind==="steer"||delivery.requestedKind==="steer"||payload.type==="steer",request_kind:(meta as Record<string,string>).request_kind,target_instance:binding.target.instance},false,getLocale(),hubTeam);
 if(permit.kind!=="relay"&&permit.kind!=="hub-answer")throw new RequestContextPolicyError("invalid");
 const routing=meta as Record<string,string>,prefix=labelHubRequest(context,"",routing).content;
 if(!payload.content.startsWith(prefix))throw new RequestContextPolicyError("invalid");
 labelHubRequest(context,payload.content.slice(prefix.length),routing);return true;
}
