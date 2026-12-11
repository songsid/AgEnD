/**
 * M-4372: which agent created which, bound to nonces, never to names (#5104 review, design B).
 *
 * Three Fleet-written keys on an agent's own fleet.yaml entry, committed with the config in the same save:
 * - `agent_nonce`: this agent's own random nonce, minted the first time it creates an agent;
 * - `created_by` and `creator_nonce`: the agent that created it, and that agent's nonce at the time.
 * An agent is a child's creator only while its own nonce is the one the child recorded. A later agent given a removed
 * or replaced agent's name has no nonce, or a fresh one (replace_instance drops all three keys in its save), so nothing
 * the old one made or was made by carries over, before or after a restart.
 *
 * Settings, update_instance_config and fleet defaults can't write them (FLEET_WRITTEN_INSTANCE_KEYS, like deployed_by):
 * only a create's commit does. Editing fleet.yaml by hand is the owner's own authority.
 *
 * A create pins its caller at admission (`pinCreator`): the caller's entry object (the Fleet keeps an agent's entry
 * object across saves; a replace, a removal or a reload makes a new one) and its nonce. The child is stamped at the
 * commit only while that pin still holds (`stampChild`), so a caller replaced meanwhile is credited with nothing. A
 * deploy pins once for all its members. A creator delete carries a grant (`creatorGrant`) pinned to the target's entry
 * and the caller's nonce, asked again before every destructive step.
 */
import { randomBytes } from "node:crypto";

export const PROVENANCE_KEYS = ["agent_nonce", "created_by", "creator_nonce"] as const;

interface Entry { agent_nonce?: unknown; created_by?: unknown; creator_nonce?: unknown }
type Instances = Readonly<Record<string, Entry | undefined>> | null | undefined;

const NONCE = /^[0-9a-f]{32}$/;
const newNonce = (): string => randomBytes(16).toString("hex");
const nonceOf = (value: unknown): string | undefined => (typeof value === "string" && NONCE.test(value) ? value : undefined);
const entryOf = (instances: Instances, name: string): Entry | undefined =>
  instances && Object.hasOwn(instances, name) ? instances[name] ?? undefined : undefined;

/** Whether `caller` is the agent that created `target`: the target's recorded creator nonce is the caller's own. */
export function isCreator(instances: Instances, caller: string, target: string): boolean {
  if (caller === target) return false;
  const child = entryOf(instances, target), parent = entryOf(instances, caller);
  const recorded = nonceOf(child?.creator_nonce), own = nonceOf(parent?.agent_nonce);
  return !!child && !!recorded && !!own && child.created_by === caller && recorded === own;
}

/** A create's caller, pinned at admission. `nonce` is filled in when the caller's first create mints it. */
export interface CreatorPin { readonly caller: string; readonly entry: Entry; nonce: string | undefined }

/** At a create's admission, before any await: the calling agent as it is now. Null when it isn't an agent of the fleet. */
export function pinCreator(instances: Instances, caller: string): CreatorPin | null {
  const entry = entryOf(instances, caller);
  return entry ? { caller, entry, nonce: nonceOf(entry.agent_nonce) } : null;
}

/** Whether the pinned caller is still the same agent: the same entry, with the nonce it had (or minted since). */
function pinHolds(instances: Instances, pin: CreatorPin): boolean {
  const entry = entryOf(instances, pin.caller);
  return !!entry && entry === pin.entry && (pin.nonce === undefined || nonceOf(entry.agent_nonce) === pin.nonce);
}

/**
 * At a create's commit, before its config save (so all of it is written in that one save): `child`'s entry gets its
 * own nonce and its creator, while the pin still holds. A caller with no nonce yet gets one now, on its entry, in the
 * same save. Whatever `child` carried in these keys is replaced or dropped. Whether the child was credited.
 */
export function stampChild(instances: Instances, child: Entry, pin: CreatorPin | null): boolean {
  for (const key of PROVENANCE_KEYS) delete child[key];
  if (!pin || !pinHolds(instances, pin) || child === pin.entry) return false;
  const creatorNonce = nonceOf(pin.entry.agent_nonce) ?? (pin.entry.agent_nonce = newNonce());
  pin.nonce = creatorNonce;
  child.agent_nonce = newNonce();
  child.created_by = pin.caller;
  child.creator_nonce = creatorNonce;
  return true;
}

/**
 * replace_instance: the replacement is a new agent, neither its predecessor's children's creator nor its creator's
 * child. It gets a fresh nonce of its own and no creator.
 */
export function renewProvenance(entry: Entry): void {
  for (const key of PROVENANCE_KEYS) delete entry[key];
  entry.agent_nonce = newNonce();
}

/**
 * A creator delete's grant: asked again before every destructive step of the removal. It holds only while the target
 * is the agent it was granted on (the same entry) and `caller` is still its creator. The caller needs no entry pin of
 * its own: a caller replaced, or removed and made again, never has the nonce its child recorded.
 */
export function creatorGrant(instances: () => Instances, caller: string, target: string): (() => boolean) | null {
  const now = instances();
  if (!isCreator(now, caller, target)) return null;
  const targetEntry = entryOf(now, target);
  return () => {
    const live = instances();
    return entryOf(live, target) === targetEntry && isCreator(live, caller, target);
  };
}
