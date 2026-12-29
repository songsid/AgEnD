import {HUB_ROOM_HISTORY_CAPABILITY,roomHistorySchema,roomHistoryResultSchema,type RoomHistoryOptions,type HubRoomHistoryResult} from "../room-history-model.js";
import {requestHubHistoryMatches,requestHubRoomMatches,type RequestHubOutputScope} from "../../request-hub-output.js";
import {HUB_ROOM_MEMBERS_CAPABILITY,type RoomMemberOptions} from "../room-members-model.js";
import type Database from "better-sqlite3";
import {HUB_DIRECT_POST_CAPABILITY} from "../direct-posts-model.js";
import {HubFileRefusal,type HubMemberFiles,type HubFilePut} from "./attachments.js";
import {HUB_ROOM_POST_FILES_CAPABILITY} from "../room-post-files-model.js";
import {HUB_ANY_FILE_CAPABILITY} from "../any-file-model.js";
import type {HubAttachmentRef,HubRoomPost} from "../types.js";
import { HUB_ROOM_POST_CAPABILITY, attachmentRefSchema, roomPostSchema, roomPostResultSchema, roomListResultSchema,
  roomMembersSchema, roomMembersResultSchema, peopleSearchSchema, peopleSearchResultSchema } from "../protocol.js";
import type { HubRoomListResult, HubRoomPostResult, HubRoomMembersResult, HubPeopleSearchResult, HubRoomPostAnswer } from "../types.js";
import {HUB_ROOM_MENTION_FEEDBACK_CAPABILITY,type HubRoomMentionFeedback} from "../room-mention-feedback-model.js";
import type {RoomFeedbackSource} from "./room-mention-feedback.js";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { ROOM_HUMAN_RECEIPT, type RoomReceiptProof } from "./room-post-receipt.js";
import { HubRoomPostAnswers, verifyRoomPostAnswers, type RoomPostAnswerLink, type RoomPostNotification, type RoomPostSource } from "./room-post-answers.js";
/** Server-private history scope for Off-mode reads; tool arguments never construct this. */
export type RoomHistoryTurnScope =
  | { readonly kind: "owner"; current(): boolean }
  | { readonly kind: "room"; readonly roomId: string; readonly hubId?: string; current(): boolean };
export interface RoomCaller { agent: string; current(): boolean; requestScope?:RequestHubOutputScope; historyScope?: RoomHistoryTurnScope }
function historyScopeMatches(caller: RoomCaller, hubId: string | undefined, room: string): boolean {
  if (caller.requestScope) return requestHubHistoryMatches(caller.requestScope, hubId, room);
  const scope = caller.historyScope;
  if (!scope || !scope.current()) return false;
  if (scope.kind === "owner") return true;
  return scope.roomId === room && scope.hubId === hubId;
}
export interface RoomIdentity { exposureId: string; revision: number; consentId: string; token: string }
/**
 * M-3543: the agent is shared, but its share's consent no longer matches it — its backend or folder changed (#3147: consent
 * never carries over). Said instead of a bare "unavailable", so the agent can tell the person what to do.
 */
export interface ShareLapsed { ok: false; code: "share_needs_reshare"; message: string }
export const SHARE_LAPSED_MESSAGE = "Your Hub share lapsed when your backend, working folder or runtime changed. Ask the person to share you again on the Hub (My shared agents → Share again).";
export const shareLapsed = (): ShareLapsed => ({ ok: false, code: "share_needs_reshare", message: SHARE_LAPSED_MESSAGE });
/**
 * M-3543: lapsed = a published share whose consent names this agent, while the agent's current token (non-null) is another.
 * No share, a withdrawn one, a consent of another agent or no token at all is not "lapsed" (those stay what they were).
 */
export function isShareLapsed(agent: string, committed: { consentId: string; exposure: { state: string } } | null | undefined,
  consent: { agent: string; token: string } | null | undefined, token: string | null): boolean {
  return !!committed && committed.exposure.state === "published" && !!consent && consent.agent === agent && token !== null && token !== consent.token;
}
export type RoomListResult = HubRoomListResult | { ok:false; code:"unavailable"|"stale" } | ShareLapsed;
export type RoomPostResult = HubRoomPostResult | { ok:false; code:"uncertain" }
  | { ok:false; code:"denied"; reason:string } | ShareLapsed;
export interface RoomPostLink {
  features: ReadonlySet<string>; current(): boolean;
  list(exposureId: string): Promise<HubRoomListResult>;
  history?(exposureId:string,room:string,options?:RoomHistoryOptions):Promise<HubRoomHistoryResult>;
  members?(exposureId: string, room: string,options?:RoomMemberOptions&{v2?:true}): Promise<HubRoomMembersResult>;
  people?(exposureId: string, q: string): Promise<HubPeopleSearchResult>;
  ack?(id: string): void | Promise<void>;
  putFile?:HubFilePut;
  post(value: HubRoomPost): Promise<HubRoomPostResult>;
}
export interface AgentRoomPort {
  available(): boolean;
  rooms(caller: RoomCaller): Promise<RoomListResult>;
  history(caller:RoomCaller,room:string,options?:RoomHistoryOptions):Promise<HubRoomHistoryResult|ShareLapsed>;
  members(caller: RoomCaller, room: string,options?:RoomMemberOptions): Promise<HubRoomMembersResult | ShareLapsed>;
  people(caller: RoomCaller, q: string): Promise<HubPeopleSearchResult | ShareLapsed>;
  post(caller: RoomCaller, value: { room: string; text: string; operationId: string; receiptId?: string; files?:string[] }): Promise<RoomPostResult>;
}
export interface RoomPostOptions {
  hubId?:string;
  db: Database.Database; binding: string; encryptionKey: Buffer;
  files?:HubMemberFiles;directRoom?(room:string,local:RoomIdentity):boolean;rememberDirectRoom?(room:string,local:RoomIdentity):void;
  current(): boolean; local(agent: string): RoomIdentity | null;
  /** M-3543: the agent's published share whose consent no longer matches it (shareLapsed). */
  lapsed?(agent: string): boolean;
  receipt?(caller: RoomCaller, receiptId: string): RoomReceiptProof | null;
  notify?(input: RoomPostNotification): Promise<boolean>;
  /** S-244: while an update barrier is up, a queued room reply stays queued. */
  updateHeld?: () => boolean;
  held?(id: string): void;
  changed?(): void;
  feedback?(value:HubRoomMentionFeedback,source:RoomFeedbackSource,operation:string):boolean;
}
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** `files`/`attachments`: a one-to-one post's. A group room's go in `roomFiles`/`roomAttachments` (#5845), which an older Fleet ignores:
 *  it refuses the whole journal when a group post carries `files`, and with it the Hub connection. */
interface Saved { direct?:true; files?:string[]; attachments?:HubAttachmentRef[]; roomFiles?:string[]; roomAttachments?:HubAttachmentRef[]; agent: string; local: RoomIdentity; room: string; text: string; receiptId?: string;
  accepted?: {postId:string;roomId:string}; result?: RoomPostResult }
const aad = (binding: string, id: string) => Buffer.from(JSON.stringify(["agend-room-post-v1", binding, id]));
const savedFiles=(s:Saved)=>s.direct?s.files:s.roomFiles, savedRefs=(s:Saved)=>s.direct?s.attachments:s.roomAttachments;
type JournalOptions = Pick<RoomPostOptions, "db" | "binding" | "encryptionKey">;
function read(options: JournalOptions, id: string, value: string): Saved {
  const bytes = Buffer.from(value, "base64");
  const decipher = createDecipheriv("aes-256-gcm", options.encryptionKey, bytes.subarray(0, 12));
  decipher.setAAD(aad(options.binding, id)); decipher.setAuthTag(bytes.subarray(12, 28));
  const saved = JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString("utf8")) as Saved;
  if (!saved || typeof saved.agent !== "string" || !saved.local || !UUID.test(saved.local.exposureId)
    || typeof saved.local.token !== "string" || typeof saved.local.consentId !== "string"
    || !Number.isSafeInteger(saved.local.revision) || typeof saved.room !== "string" || typeof saved.text !== "string"
    || saved.receiptId !== undefined && !ROOM_HUMAN_RECEIPT.test(saved.receiptId)) throw Error("Invalid room post journal");
  if(saved.direct!==undefined&&saved.direct!==true||saved.files!==undefined&&(!saved.direct||!Array.isArray(saved.files)||saved.files.length>10||saved.files.some(f=>typeof f!=="string"||!f))
    ||saved.attachments!==undefined&&(!saved.direct||!saved.files||saved.attachments.length!==saved.files.length||saved.attachments.some(f=>!attachmentRefSchema.safeParse(f).success)))throw Error("Invalid direct post journal");
  if(saved.roomFiles!==undefined&&(saved.direct||!Array.isArray(saved.roomFiles)||!saved.roomFiles.length||saved.roomFiles.length>10||saved.roomFiles.some(f=>typeof f!=="string"||!f))
    ||saved.roomAttachments!==undefined&&(!saved.roomFiles||saved.roomAttachments.length!==saved.roomFiles.length||saved.roomAttachments.some(f=>!attachmentRefSchema.safeParse(f).success)))throw Error("Invalid room post journal");
  if (saved.result && (!saved.result.ok || !roomPostResultSchema.safeParse(saved.result).success)) throw Error("Invalid saved post result");
  if (saved.accepted && (!UUID.test(saved.accepted.postId) || !UUID.test(saved.accepted.roomId)
    || saved.result?.ok && (saved.result.messageId !== saved.accepted.postId || saved.result.roomId !== saved.accepted.roomId))) throw Error("Conflicting saved post acceptance");
  return saved;
}
/** Authenticate retained posts before any recovery/adoption; never fall back to an empty journal. */
export function verifyRoomPostJournal(options: JournalOptions): void {
  options.db.exec("CREATE TABLE IF NOT EXISTS hub_room_posts(operation_id TEXT PRIMARY KEY,binding TEXT NOT NULL,value TEXT NOT NULL)");
  for (const row of options.db.prepare("SELECT * FROM hub_room_posts").all() as { operation_id: string; binding: string; value: string }[]) {
    if (!UUID.test(row.operation_id) || row.binding !== options.binding) throw Error("Room post journal binding changed");
    read(options, row.operation_id, row.value);
  }
  verifyRoomPostAnswers(options);
}
/** Frozen durable calls; reconnect alone never sends a post. Only the same operation may retry its exact body. */
export class HubRoomPostAdapter implements AgentRoomPort {
  private link: RoomPostLink | null = null;
  private closed = false;
  private directRooms = new Set<string>();
  private pending = new Map<string, Promise<RoomPostResult>>();
  private answers: HubRoomPostAnswers;
  private answerLink: RoomPostAnswerLink | null = null;
  constructor(private options: RoomPostOptions) {
    verifyRoomPostJournal(options);
    this.answers=new HubRoomPostAnswers({...options,source:answer=>this.source(answer),
      current:source=>same(this.local(source.agent),source.local)&&this.available(),deliver:input=>options.notify?.(input)??Promise.resolve(false)});
  }
  private source(answer: HubRoomPostAnswer): RoomPostSource | null {
    const id=answer.idempotencyKey;
    const row=this.options.db.prepare("SELECT binding,value FROM hub_room_posts WHERE operation_id=?").get(id) as {binding:string;value:string}|undefined;
    if(!row || row.binding!==this.options.binding)return null;
    const saved=read(this.options,id,row.value), accepted=saved.result?.ok?{postId:saved.result.messageId,roomId:saved.result.roomId}:saved.accepted;
    if(saved.local.exposureId!==answer.exposureId || saved.receiptId!==answer.receiptId
      || !same(this.local(saved.agent),saved.local) || !this.available()
      || UUID.test(saved.room) && saved.room.toLowerCase()!==answer.roomId.toLowerCase()
      || accepted && (accepted.postId!==answer.postId || accepted.roomId!==answer.roomId))return null;
    // The authenticated Hub identifies its accepted operation, never a guessed latest ask or exposure-only match.
    // Retain only the canonical mapping: the original post timestamp is unknown until its real result arrives.
    if(!accepted)this.write(id,{...saved,accepted:{postId:answer.postId,roomId:answer.roomId}});
    return {agent:saved.agent,local:saved.local,roomId:answer.roomId,...(saved.receiptId?{receiptId:saved.receiptId}:{})};
  }
  connected(link: RoomPostLink | null): void {
    this.link = link;
    this.answerLink=link?.ack?{current:()=>this.link===link&&this.available(),ack:id=>link.ack!(id)}:null;
    this.answers.connected(this.answerLink);this.options.changed?.();
  }
  receiveAnswer(answer: HubRoomPostAnswer, source: RoomPostLink): boolean {
    return source===this.link&&!!this.answerLink&&this.answers.receive(answer,this.answerLink);
  }
  flushAnswers(): Promise<void> { return this.answers.flush(); }
  answersSettled(): Promise<void> { return this.answers.settled(); }
  /** M-5890: authenticated originating room for a `hub-room-post-answer-<id>` notification turn. */
  roomOfPostAnswer(id: string, agent: string): { roomId: string; hubId?: string } | null {
    if (this.closed || !this.available()) return null;
    const roomId = this.answers.roomOfAnswer(id, agent);
    return roomId && UUID.test(roomId) ? { roomId, ...(this.options.hubId ? { hubId: this.options.hubId } : {}) } : null;
  }
  /** M-5890: authenticated originating room for a `post:<opId>:<msgId>` mention-feedback notification turn. */
  roomOfPost(operationId: string, agent: string): { roomId: string; hubId?: string } | null {
    if (this.closed || !this.available() || !UUID.test(operationId)) return null;
    try {
      const row = this.options.db.prepare("SELECT binding,value FROM hub_room_posts WHERE operation_id=?").get(operationId) as { binding: string; value: string } | undefined;
      if (!row || row.binding !== this.options.binding) return null;
      const saved = read(this.options, operationId, row.value);
      if (saved.agent !== agent || !same(this.local(agent), saved.local)) return null;
      const roomId = saved.result?.ok ? saved.result.roomId : saved.accepted?.roomId;
      return roomId && UUID.test(roomId) ? { roomId, ...(this.options.hubId ? { hubId: this.options.hubId } : {}) } : null;
    } catch { return null; }
  }
  deliveryFailed(id: string, agent: string): void { this.answers.deliveryFailed(id,agent); }
  available(): boolean {
    try { return !this.closed && this.options.current() && !!this.link?.current()
      && ["welcome-caps-v1", "room-ask-v1", HUB_ROOM_POST_CAPABILITY].every(cap => this.link!.features.has(cap)); }
    catch { return false; }
  }
  private current(caller: RoomCaller, local: RoomIdentity, link: RoomPostLink): boolean {
    try { return caller.current() && this.available() && link === this.link && same(this.options.local(caller.agent), local); }
    catch { return false; }
  }
  private local(agent: string): RoomIdentity | null { try { const value=this.options.local(agent); return value ? {...value} : null; } catch { return null; } }
  /** M-3543: a caller with no current identity because its share lapsed — said before any other check. */
  private lapse(caller: RoomCaller): ShareLapsed | null {
    try { return !this.local(caller.agent) && this.options.lapsed?.(caller.agent) === true ? shareLapsed() : null; } catch { return null; }
  }
  async rooms(caller: RoomCaller): Promise<RoomListResult> {
    const lapsed = this.lapse(caller); if (lapsed) return lapsed;
    const link = this.link, local = this.local(caller.agent);
    if (!link || !local || !this.current(caller, local, link)) return { ok: false, code: "unavailable" };
    try {
      const result = roomListResultSchema.parse(await link.list(local.exposureId));
      if (!this.current(caller, local, link)) return { ok: false, code: "stale" };
      if (result.exposureId !== local.exposureId) return { ok: false, code: "stale" };
      if(result.ok){if(result.rooms.some(r=>r.kind)&&!link.features.has(HUB_DIRECT_POST_CAPABILITY))throw Error("Unnegotiated direct room");for(const r of result.rooms)if(r.kind==="direct"){this.options.rememberDirectRoom?.(r.id,local);this.directRooms.add(`${local.exposureId}:${local.token}:${r.id}`);while(this.directRooms.size>1024)this.directRooms.delete(this.directRooms.values().next().value!);}}
      return result;
    } catch { return { ok: false, code: "unavailable" }; }
  }
  async history(caller:RoomCaller,room:string,options:RoomHistoryOptions={}):Promise<HubRoomHistoryResult|ShareLapsed>{
    const lapsed=this.lapse(caller);if(lapsed)return lapsed;
    if(!historyScopeMatches(caller,this.options.hubId,room))return {ok:false,code:"denied"};
    const link=this.link,local=this.local(caller.agent);
    if(!link?.history||!link.features.has(HUB_ROOM_HISTORY_CAPABILITY)||!local||!this.current(caller,local,link))return {ok:false,code:"unavailable"};
    if(!roomHistorySchema.safeParse({exposureId:local.exposureId,room,...options}).success)return {ok:false,code:"invalid"};
    try{
      const result=roomHistoryResultSchema.parse(await link.history(local.exposureId,room,options));
      if(!this.current(caller,local,link)||!historyScopeMatches(caller,this.options.hubId,room))return {ok:false,code:"stale"};
      // IDs are authoritative; a name selection is resolved and membership checked by the Hub.
      if(result.ok&&UUID.test(room)&&result.roomId!==room)return {ok:false,code:"stale"};
      return result;
    }catch{return {ok:false,code:"unavailable"};}
  }
  async members(caller: RoomCaller, room: string,options:RoomMemberOptions={}): Promise<HubRoomMembersResult | ShareLapsed> {
    const lapsed = this.lapse(caller); if (lapsed) return lapsed;
    const link=this.link,local=this.local(caller.agent);
    const modern=link?.features?.has(HUB_ROOM_MEMBERS_CAPABILITY);
    if(!modern&&Object.values(options).some(v=>v!==undefined))return {ok:false,code:"unavailable",message:"This Hub does not support bounded room-member lookup yet."};
    if(!roomMembersSchema.safeParse({exposureId:local?.exposureId,room,...(modern?{v2:true,...options}:{})}).success)return {ok:false,code:"invalid"};
    if(!link?.members||!local||!this.current(caller,local,link))return {ok:false,code:"unavailable"};
    try{const result=roomMembersResultSchema.parse(await (modern?link.members(local.exposureId,room,{v2:true,...options}):link.members(local.exposureId,room)));
      if(modern&&(Buffer.byteLength(JSON.stringify(result))>8192||result.ok&&!("v2" in result))||!modern&&result.ok&&"v2" in result)return {ok:false,code:"unavailable"};
      return this.current(caller,local,link)?result:{ok:false,code:"stale"};}catch{return {ok:false,code:"unavailable"};}
  }
  async people(caller: RoomCaller, q: string): Promise<HubPeopleSearchResult | ShareLapsed> {
    const lapsed = this.lapse(caller); if (lapsed) return lapsed;
    const link=this.link,local=this.local(caller.agent);
    if(!peopleSearchSchema.safeParse({exposureId:local?.exposureId,q}).success)return {ok:false,code:"invalid"};
    if(!link?.people||!local||!this.current(caller,local,link))return {ok:false,code:"unavailable"};
    try{const result=peopleSearchResultSchema.parse(await link.people(local.exposureId,q));
      return this.current(caller,local,link)?result:{ok:false,code:"stale"};}catch{return {ok:false,code:"unavailable"};}
  }
  private write(id: string, saved: Saved): void {
    const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.options.encryptionKey, iv);
    cipher.setAAD(aad(this.options.binding, id));
    const content = Buffer.concat([cipher.update(JSON.stringify(saved)), cipher.final()]);
    const value = Buffer.concat([iv, cipher.getAuthTag(), content]).toString("base64");
    this.options.db.prepare("INSERT INTO hub_room_posts VALUES(?,?,?) ON CONFLICT(operation_id) DO UPDATE SET value=excluded.value").run(id, this.options.binding, value);
  }
  async post(caller: RoomCaller, input: { room: string; text: string; operationId: string; receiptId?: string; files?:string[] }): Promise<RoomPostResult> {
    if(!requestHubRoomMatches(caller.requestScope,this.options.hubId,input.room)||caller.requestScope&&input.receiptId)return {ok:false,code:"denied",reason:"Not sent: this reply must stay in its original Hub conversation."};
    const lapsed = this.lapse(caller); if (lapsed) return lapsed;
    const link = this.link, local = this.local(caller.agent), id = input.operationId;
    const direct=!!local&&(this.options.directRoom?.(input.room,local)||this.directRooms.has(`${local.exposureId}:${local.token}:${input.room}`));
    if(direct&&input.receiptId)return {ok:false,code:"invalid",message:"receipt_id is for group-room posts; a one-to-one message is sent as this agent."};
    if(direct&&!link?.features.has(HUB_DIRECT_POST_CAPABILITY))return {ok:false,code:"unavailable",message:"This Hub is too old for agent messages in one-to-one chats."};
    if(input.files?.length&&(!this.options.files||!link?.putFile||!link.features.has("attachments-v1")||!direct&&!link.features.has(HUB_ROOM_POST_FILES_CAPABILITY)))return {ok:false,code:"invalid",message:"Not sent: this Hub can't take files in this chat yet. Send the text alone, or attach the files to an answer."};
    if (!UUID.test(id) || !roomPostSchema.safeParse({exposureId:local?.exposureId,room:input.room,text:input.text,idempotencyKey:id,...(direct?{direct:true}:{}),...(input.files?.length?{attachments:[{id,sha256:"0".repeat(64),size:1,name:"file.txt",mime:"text/plain"}]}:{})}).success
      || input.receiptId !== undefined && !ROOM_HUMAN_RECEIPT.test(input.receiptId)) return { ok: false, code: "invalid" };
    if (!link || !local || !this.current(caller, local, link)) return { ok: false, code: "unavailable" };
    try {
      const proof = input.receiptId ? this.options.receipt?.(caller, input.receiptId) : undefined;
      if (input.receiptId && (!proof || proof.receiptId !== input.receiptId || !proof.current())) return {ok:false,code:"denied"};
      const authorized = () => requestHubRoomMatches(caller.requestScope,this.options.hubId,input.room) && this.current(caller, local, link) && (!proof || proof.current());
      const row = this.options.db.prepare("SELECT binding,value FROM hub_room_posts WHERE operation_id=?").get(id) as { binding:string; value: string } | undefined;
      if (row && row.binding !== this.options.binding) return {ok:false,code:"uncertain"};
      const saved: Saved = row ? read(this.options, id, row.value) : { agent: caller.agent, local, room: input.room, text: input.text,...(direct?{direct:true as const}:{}),...(input.files?.length?direct?{files:input.files}:{roomFiles:input.files}:{}), ...(input.receiptId ? {receiptId:input.receiptId} : {}) };
      if (saved.agent !== caller.agent || saved.room !== input.room || saved.text !== input.text || saved.receiptId !== input.receiptId || !same(savedFiles(saved)??[],input.files??[]) || !!saved.direct!==direct) return { ok: false, code: "conflict" };
      if (!same(saved.local, local)) return { ok: false, code: "stale" };
      if (saved.result) {
        if(saved.result.ok&&saved.result.mentionRefusals&&(!this.options.feedback||!this.options.feedback(saved.result.mentionRefusals,{...saved.local,agent:saved.agent},`post:${id}:${saved.result.messageId}`)))return {ok:false,code:"uncertain"};
        return saved.result;
      }
      const expired = (): RoomPostResult => ({ok:false,code:"denied",reason:"This instruction is over 24 hours old. Ask your owner again."});
      if (!row && proof && !proof.fresh()) return expired();

      if (!row) this.write(id, saved); // Intent is durable before any bytes can reach the Hub.
      let pending = this.pending.get(id);
      if (!pending) {
        pending = (async (): Promise<RoomPostResult> => {
          try {
            if (!authorized()) return { ok: false, code: "stale" };
            if (!row && proof && !proof.fresh()) return expired();
            const paths=savedFiles(saved);
            if(paths?.length){
              if(!savedRefs(saved)){const prepared=await this.options.files!.prepare(caller.agent,paths,link!.features.has(HUB_ANY_FILE_CAPABILITY));if(!authorized())return {ok:false,code:"stale"};saved[saved.direct?"attachments":"roomAttachments"]=prepared.map(f=>f.ref);this.write(id,saved);}
              const refs=savedRefs(saved)!,prepared=await this.options.files!.prepare(caller.agent,paths,link!.features.has(HUB_ANY_FILE_CAPABILITY));
              if(prepared.length!==refs.length||prepared.some((f,i)=>f.ref.sha256!==refs[i]!.sha256||f.ref.name!==refs[i]!.name||f.ref.size!==refs[i]!.size))return {ok:false,code:"conflict"};
              try{for(const [i,file] of prepared.entries()){if(!authorized())return {ok:false,code:"stale"};await this.options.files!.send({ref:refs[i]!,bytes:file.bytes},c=>{if(!authorized())throw Error("Hub post source changed before file chunk");return link.putFile!(c);});}}
              // The post itself follows its files, so on this operation's first try nothing can have been posted.
              catch(error){if(row)throw error;return {ok:false,code:"unavailable",message:"Not sent: the files didn't reach the Hub. Try again."};}
              if(!authorized())return {ok:false,code:"stale"};
            }
            const result = roomPostResultSchema.parse(await link.post({ exposureId: local.exposureId, room: saved.room, text: saved.text, idempotencyKey: id,...(saved.direct?{direct:true as const}:{}),...(savedRefs(saved)?.length?{attachments:savedRefs(saved)}:{}),
              ...(saved.receiptId ? {onBehalfOf:{receiptId:saved.receiptId}} : {}) }));
            if(result.ok&&result.mentionRefusals&&!link.features.has(HUB_ROOM_MENTION_FEEDBACK_CAPABILITY))throw Error("Unnegotiated mention feedback");
            // A lost owner/link can hide a committed result; never claim that the post failed or retry with a new key.
            if (!authorized()) return { ok: false, code: "uncertain" };
            if (result.ok) {
              const latest=this.options.db.prepare("SELECT value FROM hub_room_posts WHERE operation_id=?").get(id) as {value:string};
              const frozen=read(this.options,id,latest.value);
              if(frozen.accepted && (frozen.accepted.postId!==result.messageId || frozen.accepted.roomId!==result.roomId))return {ok:false,code:"uncertain"};
              const {message:_display,...retained}=result;this.write(id, { ...frozen, result:retained });
              if(result.mentionRefusals&&(!this.options.feedback||!this.options.feedback(result.mentionRefusals,{...frozen.local,agent:frozen.agent},`post:${id}:${result.messageId}`)))return {ok:false,code:"uncertain"};
            }
            return result;
          } catch (error) {
            // A file AgEnD refuses is refused before anything is sent: say which one and why.
            if(error instanceof HubFileRefusal&&!row)return {ok:false,code:"invalid",message:`Not sent: ${error.message}`};
            return { ok: false, code: "uncertain" };
          }
        })();
        this.pending.set(id, pending);
        const work = pending;
        void work.then(() => { if (this.pending.get(id) === work) this.pending.delete(id); });
      }
      const result = await pending;
      if (!authorized()) return { ok: false, code: "uncertain" };
      return result;
    } catch { return { ok: false, code: "uncertain" }; }
  }
  close(): void { this.closed = true; this.answers.close(); this.connected(null); }
}
