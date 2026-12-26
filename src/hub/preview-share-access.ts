/**
 * #5914: whether a shared preview link may open right now. Asked on every open, about the person who shared it, not about
 * the reader (who is anonymous) and not about a browser session: signing out doesn't end a link.
 *
 * A link opens only while its sharer could open that answer themselves, may still share, and the answer is there.
 * - "open": all of that holds.
 * - "ended": the Hub knows that it doesn't. The caller ends the link for good.
 * - "later": the Hub can't tell now (the directory doesn't answer, or the Hub is busy or stopping), or group permissions are
 *   switched off for the whole Hub, which gives everyone back what they had once they are on again. Nothing is shown and
 *   nothing ends.
 */
import type Database from "better-sqlite3";
import { randomUUID } from "node:crypto";
import { HubGroupAuthorizationError } from "./group-policy/authorization.js";
import { personFromString, type HubCore } from "./http/core.js";
import type { HubAudiencePolicy } from "./mcp/policy.js";
import { HubRoomRefusal } from "./rooms/service.js";
import type { HubRequestContext } from "./types.js";
import { HubProtocolError } from "./validation.js";

export type PreviewShareSource = Readonly<{ sharer: string; kind: "direct" | "group"; room: string; answer: string }>;
export type PreviewShareAccess = "open" | "ended" | "later";
/** Resolves to the check that runs inside the transaction; both throw when the sharer can't open the answer. */
type OpenCheck = (ctx: HubRequestContext, room: string, answer: string) => Promise<(db: Database.Database) => void>;

const KNOWN_REFUSALS = new Set(["denied", "revoked", "not-found"]);

export function createPreviewShareAccess(core: HubCore, policy: Pick<HubAudiencePolicy, "authorize">, rooms: Record<PreviewShareSource["kind"], OpenCheck>) {
  return async (source: PreviewShareSource): Promise<PreviewShareAccess> => {
    const current = () => core.live();
    try {
      const person = personFromString(source.sharer);
      const eligible = async () => {
        // An outage must not read as "no longer eligible": it throws "unavailable" here.
        if (!await core.eligibleOrUnavailable(person)) throw new HubProtocolError("revoked");
        return person;
      };
      const ctx: HubRequestContext = {
        requestId: randomUUID(), isCurrent: current, requirePerson: eligible,
        current: async () => ({ kind: "directory", person: await eligible(), sessionId: "" }),
        requireAdmin: async () => { throw new HubProtocolError("denied"); },
      };
      await eligible();
      const permit = await policy.authorize(person, current);
      const check = await rooms[source.kind](ctx, source.room, source.answer);
      core.readAtomic(db => { permit.assertCurrent(); check(db); });
      return "open";
    } catch (error) {
      if (!current()) return "later";
      const refused = error instanceof HubRoomRefusal ? error.status === 403 || error.status === 404   // not a member, no such post
        : error instanceof HubProtocolError && KNOWN_REFUSALS.has(error.code);
      const switchedOff = error instanceof HubProtocolError && error.cause instanceof HubGroupAuthorizationError && error.cause.switchedOff;
      return refused && !switchedOff ? "ended" : "later";
    }
  };
}
