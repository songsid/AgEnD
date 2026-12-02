import { z } from "zod";
import type { HubMemberLink } from "./client.js";
import { uuid } from "./validation.js";

/** Delivery progress only. It contains no question, policy, identity or authority to deliver. */
export const HUB_SHARING_WAIT_CAPABILITY = "sharing-policy-wait-v1";
export const sharingWaitSchema = z.strictObject({
  scope: z.enum(["direct", "room"]), exposureId: uuid, messageId: uuid, waiting: z.boolean(), reason: z.literal("owner-decision").optional(),
});
export type HubSharingWait = z.infer<typeof sharingWaitSchema>;

export async function sendSharingPolicyWait(link: HubMemberLink, requestId: string, payload: HubSharingWait): Promise<void> {
  if (link.current() && link.features.has(HUB_SHARING_WAIT_CAPABILITY))
    await link.send({ v: 1, type: "sharing-policy.wait", requestId, linkEpoch: link.linkEpoch, payload });
}

export function sharingWaitReason(body: HubSharingWait) {
  return body.reason === "owner-decision" ? "sharing-owner-decision" : "sharing-policy-wait";
}

export function expiredSharingWait(reason: string | null | undefined): "sharing-policy-expired" | "sharing-owner-expired" | null {
  if (reason === "sharing-owner-decision") return "sharing-owner-expired";
  return reason === "sharing-policy-wait" ? "sharing-policy-expired" : null;
}
