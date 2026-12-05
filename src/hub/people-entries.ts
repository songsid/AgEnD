/**
 * A pasted people list's entries, as the browser's grant search and owner-manage-v1's `search` accept them. A leaf module:
 * owner-manage-model.ts is loaded by protocol.ts, which identity.ts loads, so it cannot import people-resolve.ts
 * (which imports identity.ts) without a cycle.
 */
import { z } from "zod";
import { GRANT_RESOLVE_MAX } from "./directory/types.js";

export const resolveEntries = z.array(z.string().max(256).regex(/^[^\u0000-\u001f\u007f]*$/)).min(1).max(GRANT_RESOLVE_MAX);
