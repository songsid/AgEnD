import {z} from "zod";
import {uuid,epoch} from "../validation.js";
import {HUB_LIMITS} from "../protocol.js";

export const required=["external-agent-v1","receipts-v1","reconcile-v1","room-ask-v1"];
const base={v:z.literal(1),requestId:uuid,linkEpoch:epoch};
const digest=z.string().regex(/^[0-9a-f]{64}$/);
const agent={...base,agentId:uuid};
const question={messageId:uuid};
export const incoming=z.discriminatedUnion("type",[
  z.strictObject({...base,type:z.literal("hello"),linkEpoch:z.literal(0),payload:z.strictObject({
    bridgeBootId:uuid,supportedVersions:z.array(epoch).max(8),capabilities:z.array(z.string().max(64)).max(32),
    agentIds:z.array(uuid).min(1).max(64).refine(ids=>ids.length===new Set(ids).size)
  })}),
  z.strictObject({...agent,type:z.literal("agent.state"),payload:z.strictObject({state:z.enum(["idle","working","paused"])})}),
  z.strictObject({...agent,type:z.literal("receipt"),payload:z.strictObject({...question,
    stage:z.enum(["delivered","consumed","failed","uncertain","answered","rejected"])})}),
  z.strictObject({...agent,type:z.literal("authorize.request"),payload:z.discriminatedUnion("phase",[
    z.strictObject({...question,phase:z.literal("admit")}),
    z.strictObject({...question,phase:z.literal("release-answer"),digest})
  ])}),
  z.strictObject({...agent,type:z.literal("room.answer"),payload:z.strictObject({...question,lease:uuid,
    text:z.string().min(1).refine(t=>!!t.trim()&&Buffer.byteLength(t)<=HUB_LIMITS.answer)})}),
  z.strictObject({...base,type:z.literal("reconcile"),payload:z.strictObject({agentId:uuid,afterReceiptSequence:epoch,
    pending:z.array(z.strictObject({...question,digest:digest.optional()})).max(128)})})
]);
export type Incoming=z.infer<typeof incoming>;
