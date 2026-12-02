import { z } from "zod";
import { uuid } from "./validation.js";

/** Delivery progress only. It contains no question, policy, identity or authority to deliver. */
export const HUB_SHARING_WAIT_CAPABILITY = "sharing-policy-wait-v1";
export const sharingWaitSchema = z.strictObject({
  scope: z.enum(["direct", "room"]), exposureId: uuid, messageId: uuid, waiting: z.boolean(),
});
export type HubSharingWait = z.infer<typeof sharingWaitSchema>;
