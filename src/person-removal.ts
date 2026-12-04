/**
 * #4567 (review 7376353133 §7): the one Fleet-side hook that runs when a person is removed, so data kept for them —
 * their Test Room scenes, saved scene state and pack-set selections — goes with them.
 *
 * A person is who the fleet lets sign in with an account: an admin on a chat connection's `access.allowed_users`, or a
 * guest with a grant under `web.guests.grants`. Their key is the web person key (web-profile.ts webPersonKey):
 * `person:<connection id>:<user id>`. After every fleet.yaml save (fleet-manager saveFleetConfig) the people before and
 * after are compared; each key that is gone runs every registered cleanup, once. A cleanup that throws is logged and the
 * others still run.
 *
 * Test Room access today comes only from allowed_users and guest grants (the admin dashboard session), so those two are
 * the people this file knows. Any future sign-in path must register its own removal here, or its people's data outlives them.
 */
import { webPersonKey } from "./web-profile.js";

interface ChannelLike { id?: unknown; type?: unknown; access?: { allowed_users?: unknown } | null }
interface FleetLike {
  channel?: ChannelLike | null;
  channels?: ChannelLike[] | null;
  web?: { guests?: { grants?: Record<string, unknown> | null } | null } | null;
}

/** Every person a fleet config lets sign in with an account, as web person keys. */
export function fleetPeople(config: unknown): Set<string> {
  const c = (config && typeof config === "object" ? config : {}) as FleetLike;
  const out = new Set<string>();
  const channels = Array.isArray(c.channels) ? c.channels : c.channel ? [c.channel] : [];
  for (const ch of channels) {
    const id = typeof ch?.id === "string" && ch.id ? ch.id : typeof ch?.type === "string" ? ch.type : null;
    const users = ch?.access?.allowed_users;
    if (!id || !Array.isArray(users)) continue;
    for (const u of users) if ((typeof u === "string" && u) || typeof u === "number") out.add(webPersonKey({ adapterId: id, userId: String(u) }));
  }
  const grants = c.web?.guests?.grants;
  if (grants && typeof grants === "object") {
    for (const [key, grant] of Object.entries(grants)) {
      const at = key.indexOf(":");
      if (at > 0 && at < key.length - 1 && grant !== null) out.add(webPersonKey({ adapterId: key.slice(0, at), userId: key.slice(at + 1) }));
    }
  }
  return out;
}

/** The people in `before` that `after` no longer has. */
export function removedPeople(before: unknown, after: unknown): string[] {
  const now = fleetPeople(after);
  return [...fleetPeople(before)].filter(p => !now.has(p));
}

export type PersonCleanup = (person: string) => void;

export class PersonRemoval {
  private readonly cleanups = new Map<string, PersonCleanup>();
  constructor(private readonly warn: (err: unknown, name: string, person: string) => void = () => undefined) {}
  /** Register a cleanup under a name (a second registration under the same name replaces the first). */
  register(name: string, cleanup: PersonCleanup): void { this.cleanups.set(name, cleanup); }
  /** A person was removed: every cleanup runs for them. Returns the names that ran without throwing. */
  removed(person: string): string[] {
    const ran: string[] = [];
    for (const [name, cleanup] of this.cleanups) {
      try { cleanup(person); ran.push(name); } catch (err) { this.warn(err, name, person); }
    }
    return ran;
  }
  /** A fleet.yaml save: everyone the old config had and the new one does not is removed. */
  configChanged(before: unknown, after: unknown): string[] {
    const gone = removedPeople(before, after);
    for (const p of gone) this.removed(p);
    return gone;
  }
}
