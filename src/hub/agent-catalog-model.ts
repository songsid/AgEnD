/** Legacy owner inventory. It does not consume a member hello slot. */
import { z } from "zod";
import { hash, plain, uuid } from "./validation.js";

export const HUB_AGENT_CATALOG_CAPABILITY = "agent-catalog-v1";
/** Historical catalogs may flag shares whose backend or folder changed since consent. */
export const HUB_AGENT_CATALOG_LAPSE_CAPABILITY = "agent-catalog-lapse-v1";
export const HUB_AGENT_CATALOG_MAX = 128;
const instance = plain(128).refine(s => !!s && s === s.trim() && !/[\u0000-\u001f\u007f]/.test(s));
const label = (max: number) => plain(max).refine(s => !/[\u0000-\u001f\u007f]/.test(s));
const reason = z.enum(["delivery-unavailable", "remote-windows", "ambiguous-agent"]);
export const exposurePointerSchema = z.strictObject({ id: uuid, revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER), state: z.enum(["published", "withdrawn", "frozen"]) });
/** A row's exposure: the pointer, and (agent-catalog-lapse-v1) whether a published share lapsed. */
export const catalogExposureSchema = exposurePointerSchema.extend({ lapsed: z.literal(true).optional() });
const rowBase = z.strictObject({ instance, displayName: label(256), description: label(512),
  avatar: z.strictObject({ emoji: label(64).nullable(), color: z.string().regex(/^#[a-f0-9]{6}$/i).nullable() }).nullable(),
  kind: z.enum(["agent", "classic-room"]), general: z.boolean(), exposure: catalogExposureSchema.nullable().optional() });
export const agentCatalogRowSchema = z.union([
  rowBase.extend({ shareable: z.literal(true) }),
  rowBase.extend({ shareable: z.literal(false), reason }),
]);
export const agentCatalogSchema = z.strictObject({ revision: hash, enabled: z.boolean(),
  // Keep the shape of historical catalog rows readable.
  requests: z.boolean(), agents: z.array(agentCatalogRowSchema).max(HUB_AGENT_CATALOG_MAX) })
  .refine(v => new Set(v.agents.map(a => a.instance)).size === v.agents.length)
  .refine(v => v.enabled || v.agents.length === 0)
  .refine(v => v.agents.every(row => v.requests ? Object.hasOwn(row, "exposure") : !Object.hasOwn(row, "exposure")));
export const agentCatalogRefreshSchema = z.strictObject({});
export type HubAgentCatalogRow = z.infer<typeof agentCatalogRowSchema>;
export type HubAgentCatalog = z.infer<typeof agentCatalogSchema>;
