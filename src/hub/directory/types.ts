/**
 * AgEnD Hub — directory sign-in (S-43, design issue #3095 §2 and §4 "Revoke or change roles").
 *
 * A person is the directory realm plus the directory's immutable object id (entryUUID, or objectGUID decoded). The login
 * name, display name and email are attributes that can change; they never identify anyone. A renamed account keeps
 * its key; a deleted-and-recreated account with the same login gets a new key and inherits nothing.
 */

/**
 * The only identity the Hub stores or authorizes against. realm: a stable configured id ([a-z][a-z0-9_-]{0,63});
 * objectId: a lowercase canonical UUID. Neither contains "/", so personKeyString is unambiguous.
 */
export interface PersonKey {
  readonly realm: string;
  readonly objectId: string;
}

/**
 * What the directory says about a person right now. Never cached by this module. Server-side only: UI, member and
 * envelope DTOs project it and never forward dn, groups or anything about the service account (S-42 contract).
 */
export interface DirectoryPerson {
  readonly key: PersonKey;
  /** The current login (it changes on a rename). Display only. */
  readonly login: string;
  readonly dn: string;
  readonly displayName?: string;
  readonly email?: string;
  readonly department?: string;
  /** Group DNs from memberOf. Informational in P1: grants are personal (design §4). */
  readonly groups: readonly string[];
}

/**
 * Why a sign-in was refused. For the audit log only: the sign-in page shows one generic refusal for all of them, so it
 * never reveals whether a login exists or is disabled.
 */
export type SignInRefusal =
  | "bad-input" // empty or malformed login/password (an empty password would be an unauthenticated bind)
  | "invalid-credentials" // unknown login, wrong password, or a lock the directory enforces on bind
  | "backpressure" // server-owned resolved-account budget refused before a password bind
  | "not-eligible" // the account exists but is disabled or expired
  | "unavailable"; // the directory could not be reached or answered unexpectedly: fail closed

export type SignInResult =
  | { readonly ok: true; readonly person: DirectoryPerson }
  | { readonly ok: false; readonly reason: SignInRefusal };

/** A service-account lookup does not authenticate the selected person or issue a session. */
export type DirectoryLookupResult =
  | { readonly ok: true; readonly person: DirectoryPerson }
  | { readonly ok: false; readonly reason: "bad-input" | "not-found" | "not-eligible" | "unavailable" };
export interface PeopleOptions {
  readonly includeDepartment?: boolean;
  /** Provided by the authenticated picker, never parsed from request data. */
  readonly exactAdmin?: () => Promise<(() => void) | null>;
}
/** Suggestions only. A selected key/login must be freshly rechecked at grant commit. */
export type GrantPersonSearch = { readonly ok: true; readonly accountUnavailable?: true; readonly people: readonly {
  readonly person: PersonKey; readonly login: string; readonly displayName: string; readonly fromDirectory?: true; readonly department?: string;
}[]; readonly truncated: boolean } | { readonly ok: false; readonly reason: "unknown" };
/** M-3975: one person of the people-search index. Search suggestions only; never an identity, grant or eligibility fact. */
export interface IndexPerson { readonly objectId: string; readonly login: string; readonly displayName: string; readonly email?: string; readonly department?: string }
/** The people who can join: members of the selected groups, direct by default and recursive per opt-in, or everyone the user filter admits when no groups are selected. Complete or nothing. */
export type IndexPeopleRead = { readonly ok: true; readonly people: readonly IndexPerson[]; readonly missingGroups: number }
  | { readonly ok: false; readonly reason: "unsupported" | "too-many" | "unknown" };
/**
 * M-3975: a pasted list, one row per entry. `exact` is one person whose account, email or whole display name is the entry
 * (the picker may tick it); `possible` is one partial match (shown, never ticked by itself); `choose` lists up to 10;
 * `none` found nobody. Suggestions only, like search: adding still resolves the person against the live directory.
 */
export type GrantPersonResolve = { readonly ok: true; readonly rows: readonly {
  readonly entry: string; readonly accountUnavailable?: true; readonly match: "exact" | "possible" | "choose" | "none";
  readonly people: readonly { readonly person: PersonKey; readonly login: string; readonly displayName: string; readonly fromDirectory?: true; readonly department?: string }[];
}[] } | { readonly ok: false; readonly reason: "unsupported" | "unknown" };
export const GRANT_RESOLVE_MAX = 50;
/** Complete roster in the requested membership mode; partial pages/referrals are never a smaller successful roster. */
export type RoomGroupRoster = { readonly ok: true; readonly group: { readonly key: PersonKey; readonly name: string }; readonly people: readonly DirectoryPerson[] }
  | { readonly ok: false; readonly reason: "unsupported" | "unknown" | "not-found" };

/** The local initializer retains its existing signature. */
export type InitializationLookupResult = DirectoryLookupResult;

export type IneligibleReason =
  | "gone" // no entry carries this object id any more (deleted, or recreated with a new id)
  | "disabled" // the entry exists but the directory marks it disabled or expired
  | "unavailable"; // could not establish eligibility: fail closed

export type Eligibility =
  | { readonly eligible: true; readonly person: DirectoryPerson }
  | { readonly eligible: false; readonly reason: IneligibleReason };

export interface HubDirectory {
  /** Permission lookup only. Absent on non-AD/GC endpoints; ordinary sign-in still works. */
  readonly groupPolicy?: "ad-direct-guid";
  resolvePolicyGroup?(dn: string): Promise<import("./groups.js").PolicyGroupLookup>;
  searchPolicyGroups?(q: string): Promise<import("./groups.js").PolicyGroupSearch>;
  roomGroupMembers?(key: PersonKey, includeNested?: boolean): Promise<RoomGroupRoster>;
  /** Directory reconfiguration continuity only: security group read by immutable key, not an old DN label. */
  checkPolicyGroup?(key: PersonKey): Promise<import("./groups.js").PolicyGroupLookup>;
  readPolicyGroups?(key: PersonKey, nestedGroupIds?: readonly string[]): Promise<import("./groups.js").PolicyGroupFacts>;
  readonly realm: string;
  /** Verify a login and password with the directory. The password is used for one bind and never kept.
   * The optional server-owned gate reserves a password attempt for the resolved immutable account.
   * It runs after enabled/unique selection, before binding; it is not authentication or an HTTP identity hint. */
  signIn(login: string, password: string, beforePasswordBind?: (person: PersonKey) => boolean): Promise<SignInResult>;
  /** Narrow service-account lookup for local init, never exposed as a browser lookup endpoint. Missing = unavailable. */
  lookupForInitialization?(login: string): Promise<InitializationLookupResult>;
  /** Authenticated Hub-admin pairing selection only; not a public lookup, sign-in or grant. Missing keeps the existing known-person path. */
  lookupForPairing?(login: string): Promise<DirectoryLookupResult>;
  /** Exact owner-authorized grant recipient selection, without sign-in or person/session creation. */
  lookupForGrant?(login: string): Promise<DirectoryLookupResult>;
  /** M-5838: the account a name typed at the device gate means, by the same names sign-in accepts. Its result never reaches the visitor. */
  lookupForSignInName?(login: string): Promise<DirectoryLookupResult>;
  /** Exact lookup for authorized index misses. Department is opt-in for room presentation. */
  exactGrantPeople?(entries: readonly string[], includeDepartment: boolean): Promise<GrantPersonResolve>;
  searchGrantPeople?(q: string, options?: PeopleOptions): Promise<GrantPersonSearch>;
  /** M-3975: resolve a pasted list (at most GRANT_RESOLVE_MAX entries) from the people-search index; "unsupported" while it is off. */
  resolveGrantPeople?(entries: readonly string[], options?: PeopleOptions): Promise<GrantPersonResolve>;
  /** M-3975: the people-search index snapshot (admin refresh or nightly). Bounded by `cap`; over it is "too-many", never a cut list. */
  readIndexPeople?(scope: { readonly groups: readonly (PersonKey & { readonly includeNested?: boolean })[] } | { readonly all: true }, cap: number): Promise<IndexPeopleRead>;
  /** Per-request eligibility (design §4): exists, same immutable id, enabled. No cache; unreachable = not eligible. */
  checkEligibility(key: PersonKey): Promise<Eligibility>;
  /** Release the directory; later calls refuse (unavailable). */
  close(): Promise<void>;
}

export function personKeyString(key: PersonKey): string {
  return `${key.realm}/${key.objectId}`;
}

export function samePerson(a: PersonKey, b: PersonKey): boolean {
  return a.realm === b.realm && a.objectId === b.objectId;
}
