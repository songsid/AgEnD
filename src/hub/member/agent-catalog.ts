/** The member's agent rows: the local agents a Fleet may share (name, description, exposure). Used for agent intros. */
import type { HubAgentCatalogRow } from "../agent-catalog-model.js";

export type MemberCatalogAgent = HubAgentCatalogRow & { incarnation: string | null };
