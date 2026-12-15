/**
 * M-4147 (user, hmsg-a920bf8b): adding a whole AD group — to a room (create, add members, the group preview and
 * search) or as an agent's "who may ask" grant (and its group search) — is a Hub admin's (hub.admin) only. Anyone else
 * picks people or teams. Existing group members and grants are untouched: they keep applying, stay listed and their
 * owner can still remove them.
 */
import type { HubCore } from "./http/core.js";
import type { HubRequestContext } from "./types.js";
import { HubProtocolError } from "./validation.js";

/**
 * The caller's Hub admin permit as a re-check, or `refused()` when the caller is not a Hub admin (`denied`).
 * Every other failure (revoked, unavailable…) is thrown as it came.
 */
export async function hubAdminForGroups(core: HubCore, ctx: HubRequestContext, refused: () => Error = () => new HubProtocolError("denied")): Promise<() => void> {
  try {
    const permit = await core.management(ctx, "hub.admin");
    permit.assertCurrent();
    return () => permit.assertCurrent();
  } catch (error) {
    if (error instanceof HubProtocolError && error.code === "denied") throw refused();
    throw error;
  }
}

/** Check the additional Hub-admin authority only for an indexed miss. Denial
 * leaves the caller with precisely the ordinary index results. */
export function exactPickerAdmin(authorize: () => Promise<{ assertCurrent(): void }>) {
  let proof: { assertCurrent(): void } | undefined;
  return {
    async exactAdmin() {
      try { proof = await authorize(); }
      catch (error) {
        if (error instanceof HubProtocolError && error.code === "denied") return null;
        throw error;
      }
      return () => proof!.assertCurrent();
    },
    check() { proof?.assertCurrent(); },
  };
}
