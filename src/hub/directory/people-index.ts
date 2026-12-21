/**
 * M-3975: the Hub's people-search index. The user chose (hmsg-4334727e) a Hub-side snapshot of the people who can join,
 * searched locally, over a live LDAP query per keystroke.
 *
 * - **Suggestions only.** Nothing here is an identity, eligibility or grant fact. Every add, grant, sign-in and check
 *   still reads the live directory by immutable id; a person found here who has left or been disabled is refused there.
 * - **Scope.** The members of the AD groups the Hub's policy names, including nested members only for groups
 *   whose rule enables them, or, while the policy names no group, everyone the directory's user filter admits; plus the people the Hub
 *   already lists. Never the whole directory beyond that.
 * - **Minimal fields.** Immutable id, account, display name, email and department.
 * - **Bounded.** At most HUB_PEOPLE_INDEX_CAP people; a larger scope fails the refresh rather than storing a cut list.
 * - **Admin switch, off by default.** One private file under the Hub home (removed when the index is turned off; it goes
 *   with the Hub's own state). The snapshot is bound to the directory realm and generation: a changed directory never
 *   serves the old one.
 * - **Refresh.** An admin's Refresh now, a nightly refresh, and one after the policy's groups change. Each refresh
 *   replaces the whole snapshot or leaves the previous one.
 */
import { existsSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "../../atomic-write.js";
import { sha256 } from "../identity.js";
import { ensurePrivateDirectory, privatePath, readPrivateFile } from "../private-files.js";
import { validPeopleQuery } from "../people-query.js";
import { GRANT_RESOLVE_MAX, type GrantPersonResolve, type GrantPersonSearch, type IndexPeopleRead, type IndexPerson, type HubDirectory, type PeopleOptions } from "./types.js";

export const HUB_PEOPLE_INDEX_CAP = 20_000;
export const HUB_PEOPLE_INDEX_FILE = "hub/people-index.json";
const MAX_FILE = 16 * 1024 * 1024;
const RESULTS = 20;
const DAY = 24 * 60 * 60 * 1000;
/** How often the timer looks whether a nightly or a scope-change refresh is due. */
export const HUB_PEOPLE_INDEX_TICK_MS = 15 * 60 * 1000;

export type HubPeopleIndexState = "off" | "empty" | "refreshing" | "ready" | "failed";
export type HubPeopleIndexFailure = "too-many" | "unsupported" | "unknown";
export interface HubPeopleIndexStatus {
  readonly enabled: boolean;
  readonly state: HubPeopleIndexState;
  /** People in the snapshot being served. */
  readonly count: number;
  readonly refreshedAt?: number;
  /** The last refresh failed (the previous snapshot, if any, is still served). */
  readonly failure?: HubPeopleIndexFailure;
  readonly failedAt?: number;
  /** Groups the policy names that the directory no longer has, at the last refresh. */
  readonly missingGroups: number;
  readonly cap: number;
}
export type HubPeopleIndexScope = Parameters<NonNullable<HubDirectory["readIndexPeople"]>>[0];

interface Saved {
  readonly v: 1;
  readonly binding: string;
  readonly scope: string;
  readonly refreshedAt: number;
  readonly missingGroups: number;
  readonly people: readonly IndexPerson[];
}

const fold = (s: string) => s.normalize("NFKC").toLowerCase();

const plain = (v: unknown, max = 256): v is string => typeof v === "string" && v.length >= 1 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function parseSaved(text: string): Saved | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  const r = raw as Partial<Saved> | null;
  if (!r || r.v !== 1 || typeof r.binding !== "string" || typeof r.scope !== "string" || !Number.isSafeInteger(r.refreshedAt)
    || !Number.isSafeInteger(r.missingGroups) || !Array.isArray(r.people) || r.people.length > HUB_PEOPLE_INDEX_CAP) return null;
  const seen = new Set<string>();
  for (const p of r.people as Partial<IndexPerson>[]) {
    if (!p || typeof p.objectId !== "string" || !UUID.test(p.objectId) || seen.has(p.objectId) || !plain(p.login) || !plain(p.displayName)
      || (p.email !== undefined && !plain(p.email)) || (p.department !== undefined && !plain(p.department))) return null;
    seen.add(p.objectId);
  }
  return r as Saved;
}

interface Row { readonly person: IndexPerson; readonly name: string; readonly login: string; readonly email: string; readonly words: readonly string[] }
const toRow = (person: IndexPerson): Row => {
  const name = fold(person.displayName);
  return { person, name, login: fold(person.login), email: fold(person.email ?? ""), words: name.split(/[\s\-_.·,()（）]+/u).filter(Boolean) };
};

export interface HubPeopleIndexOptions {
  readonly home: string;
  /** The directory realm and generation the snapshot belongs to; another value never serves it. */
  readonly realm: string;
  readonly generation: string;
  /** Which people can join, read when a refresh starts. */
  scope(): HubPeopleIndexScope;
  /** The live directory read (`HubDirectory.readIndexPeople`). */
  read(scope: HubPeopleIndexScope, cap: number): Promise<IndexPeopleRead>;
  /** People the Hub already lists (signed in, or picked before); merged into each refresh. */
  known?(): readonly IndexPerson[];
  /** False once the mount that owns this index is replaced: nothing is written or served after that. */
  current(): boolean;
  now?(): number;
  /** Local hour 0–23 for the nightly refresh. */
  hour?(at: number): number;
}

export interface HubPeopleIndex {
  status(): HubPeopleIndexStatus;
  hasIdentifier(entry: string): boolean;
  setEnabled(on: boolean): HubPeopleIndexStatus;
  /** One refresh at a time; a second call joins the running one. */
  refresh(): Promise<HubPeopleIndexStatus>;
  /** Null while the index is off or holds no snapshot: the caller keeps its live directory search. */
  search(q: string, options?: { readonly includeDepartment?: boolean }): GrantPersonSearch | null;
  /** A pasted list, one row per entry; null while the index is off or holds no snapshot. */
  resolve(entries: readonly string[], options?: { readonly includeDepartment?: boolean }): GrantPersonResolve | null;
  /** Timer step: starts a nightly or scope-change refresh when one is due. */
  tick(): void;
  close(): void;
}

export function createHubPeopleIndex(options: HubPeopleIndexOptions): HubPeopleIndex {
  const now = options.now ?? Date.now, hour = options.hour ?? ((at: number) => new Date(at).getHours());
  const binding = sha256(JSON.stringify(["people-index", options.realm, options.generation]));
  const file = join(options.home, HUB_PEOPLE_INDEX_FILE);
  const scopeKey = (scope: HubPeopleIndexScope) => sha256(JSON.stringify("all" in scope ? ["all"]
    : [...scope.groups].map(g => `${g.realm}/${g.objectId}${g.includeNested ? ":nested" : ""}`).sort()));
  let enabled = false, saved: Saved | null = null, rows: Row[] = [], running: Promise<HubPeopleIndexStatus> | null = null;
  let failure: { reason: HubPeopleIndexFailure; at: number } | undefined, closed = false, lastAttempt = 0;

  const load = () => {
    if (!existsSync(file)) return;
    try {
      const text = readPrivateFile(options.home, HUB_PEOPLE_INDEX_FILE, MAX_FILE);
      enabled = true;
      const parsed = parseSaved(text);
      // Another directory's snapshot, or an unreadable one, is never served; the switch stays on and the next refresh replaces it.
      if (parsed && parsed.binding === binding && parsed.people.length) { saved = parsed; rows = parsed.people.map(toRow); }
    } catch { enabled = true; }
  };
  load();

  const write = (value: { v: 1; enabled: true } | Saved) => {
    if (!options.current() || closed) throw new Error("people index owner changed");
    ensurePrivateDirectory(options.home, "hub");
    atomicWriteFileSync(file, JSON.stringify(value), { mode: 0o600, beforeRename: () => { if (!options.current() || closed) throw new Error("people index owner changed"); } });
    privatePath(options.home, HUB_PEOPLE_INDEX_FILE);
  };
  const status = (): HubPeopleIndexStatus => Object.freeze({
    enabled,
    state: !enabled ? "off" : running ? "refreshing" : saved ? "ready" : failure ? "failed" : "empty",
    count: saved?.people.length ?? 0,
    ...(saved ? { refreshedAt: saved.refreshedAt } : {}),
    ...(enabled && failure ? { failure: failure.reason, failedAt: failure.at } : {}),
    missingGroups: saved?.missingGroups ?? 0,
    cap: HUB_PEOPLE_INDEX_CAP,
  });

  const refresh = (): Promise<HubPeopleIndexStatus> => {
    if (closed || !options.current()) return Promise.resolve(status());
    if (!enabled) return Promise.resolve(status());
    if (running) return running;
    lastAttempt = now();
    const work = async (): Promise<void> => {
      const scope = options.scope(), key = scopeKey(scope);
      const read = await options.read(scope, HUB_PEOPLE_INDEX_CAP);
      if (closed || !options.current() || !enabled) return;
      if (!read.ok) { failure = { reason: read.reason, at: now() }; return; }
      const people = new Map(read.people.map(p => [p.objectId, p]));
      let known: readonly IndexPerson[] = [];
      try { known = options.known?.() ?? []; } catch { /* the Hub's own list is an extra, never a reason to fail */ }
      for (const p of known) if (!people.has(p.objectId) && UUID.test(p.objectId) && plain(p.login) && plain(p.displayName)) people.set(p.objectId, p);
      if (people.size > HUB_PEOPLE_INDEX_CAP) { failure = { reason: "too-many", at: now() }; return; }
      const next: Saved = { v: 1, binding, scope: key, refreshedAt: now(), missingGroups: read.missingGroups,
        people: [...people.values()].map(p => ({ objectId: p.objectId, login: p.login, displayName: p.displayName,
          ...(p.email ? { email: p.email } : {}), ...(p.department ? { department: p.department } : {}) })) };
      write(next);
      saved = next; rows = next.people.map(toRow); failure = undefined;
    };
    // The status is read after `running` is cleared, so the answer is the settled state.
    running = work().catch(() => { failure = { reason: "unknown", at: now() }; })
      .finally(() => { running = null; }).then(() => status());
    return running;
  };

  const search = (q: string, opts?: { readonly includeDepartment?: boolean }): GrantPersonSearch | null => {
    if (closed || !enabled || !saved || !options.current()) return null;
    if (!validPeopleQuery(q)) return { ok: false, reason: "unknown" };
    const needle = fold(q.trim()), tokens = needle.split(/\s+/u).filter(Boolean);
    const hits: { row: Row; rank: number }[] = [];
    for (const row of rows) {
      const hay = `${row.name}\n${row.login}\n${row.email}`;
      if (!tokens.every(t => hay.includes(t))) continue;
      const rank = row.login === needle || row.email === needle ? 0
        : row.name === needle ? 1
        : row.name.startsWith(needle) || row.login.startsWith(needle) ? 2
        : row.words.some(w => w.startsWith(tokens[0]!)) ? 3 : 4;
      hits.push({ row, rank });
    }
    hits.sort((a, b) => a.rank - b.rank || (a.row.name < b.row.name ? -1 : a.row.name > b.row.name ? 1 : 0)
      || (a.row.person.objectId < b.row.person.objectId ? -1 : 1));
    const realm = options.realm;
    return { ok: true, truncated: hits.length > RESULTS, people: hits.slice(0, RESULTS).map(({ row: { person: p } }) => ({
      person: { realm, objectId: p.objectId }, login: p.login, displayName: p.displayName,
      ...(opts?.includeDepartment === true && p.department ? { department: p.department } : {}),
    })) };
  };

  const resolve = (entries: readonly string[], opts?: { readonly includeDepartment?: boolean }): GrantPersonResolve | null => {
    if (closed || !enabled || !saved || !options.current()) return null;
    if (!Array.isArray(entries) || entries.length < 1 || entries.length > GRANT_RESOLVE_MAX
      || entries.some(e => typeof e !== "string" || e.length > 256 || /[\u0000-\u001f\u007f]/.test(e))) return { ok: false, reason: "unknown" };
    const realm = options.realm;
    const out = (p: IndexPerson) => ({ person: { realm, objectId: p.objectId }, login: p.login, displayName: p.displayName,
      ...(opts?.includeDepartment === true && p.department ? { department: p.department } : {}) });
    return { ok: true, rows: entries.map(raw => {
      const entry = raw.trim(), needle = fold(entry);
      if (!needle) return { entry, match: "none" as const, people: [] };
      // Exact: an account or email, else a whole display name. One holder is "exact"; more is a choice.
      let exact = rows.filter(r => r.login === needle || (r.email !== "" && r.email === needle));
      if (!exact.length) exact = rows.filter(r => r.name === needle);
      if (exact.length === 1) return { entry, match: "exact" as const, people: [out(exact[0]!.person)] };
      if (exact.length > 1) return { entry, match: "choose" as const, people: exact.slice(0, 10).map(r => out(r.person)) };
      const found = validPeopleQuery(entry) ? search(entry, opts) : null;
      const hits = found && found.ok ? found.people : [];
      if (!hits.length) return { entry, match: "none" as const, people: [] };
      return { entry, match: hits.length === 1 ? "possible" as const : "choose" as const, people: hits.slice(0, 10) };
    }) };
  };

  return {
    status,
    hasIdentifier(entry) {
      const key = fold(entry);
      return rows.some(row => row.login === key || row.email === key);
    },
    resolve,
    setEnabled(on: boolean) {
      if (closed || !options.current()) throw new Error("people index owner changed");
      if (on && !enabled) { write({ v: 1, enabled: true }); enabled = true; failure = undefined; }
      if (!on && enabled) {
        enabled = false; saved = null; rows = []; failure = undefined;
        try { unlinkSync(file); } catch (e) { if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e; }
      }
      return status();
    },
    refresh,
    search,
    tick() {
      if (closed || !enabled || running || !options.current()) return;
      const at = now();
      // A failed or due refresh is not retried more often than once an hour.
      if (at - lastAttempt < 60 * 60 * 1000) return;
      let scopeChanged = false;
      try { scopeChanged = !!saved && saved.scope !== scopeKey(options.scope()); } catch { return; }
      const age = saved ? at - saved.refreshedAt : Infinity;
      const nightly = age >= 12 * 60 * 60 * 1000 && hour(at) >= 2 && hour(at) < 5;
      if (!saved || scopeChanged || nightly || age >= 1.5 * DAY) void refresh();
    },
    close() { closed = true; rows = []; saved = null; },
  };
}

/**
 * The directory every Hub component already holds, with `searchGrantPeople` answered from the index while it serves.
 * The function identities are stable, so a caller's fence (`directory.searchGrantPeople !== lookup`) still holds.
 */
export function withHubPeopleIndex<D extends Pick<HubDirectory, "searchGrantPeople" | "resolveGrantPeople" | "exactGrantPeople">>(
  directory: D, index: HubPeopleIndex): D {
  const live = directory.searchGrantPeople;
  if (typeof live !== "function") return directory;
  // The caller already owns its search bucket and physical directory slot. A paste
  // costs one bounded LDAP query, however many distinct names missed the index.
  const misses = async (entries: readonly string[], options?: PeopleOptions) => {
    const exact = directory.exactGrantPeople;
    if (!options?.exactAdmin || !exact) return null;
    const keys = [...new Set(entries.filter(s => /^[^\s@*()\\]+(?:@[^\s@*()\\]+\.[^\s@*()\\]+)?$/u.test(s)
      && !index.hasIdentifier(s)))];
    if (!keys.length) return null;
    const check = await options.exactAdmin();
    if (!check) return null;
    check();
    const result = await exact.call(directory, keys, options.includeDepartment === true);
    check();
    return result;
  };
  const searchGrantPeople = async (q: string, options?: PeopleOptions): Promise<GrantPersonSearch> => {
    const local = index.search(q, options);
    if (!local) return live.call(directory, q, options);
    if (!local.ok) return local;
    const found = await misses([q.trim()], options);
    if (!found) return local;
    if (!found.ok) return local.people.length ? local : { ok: false, reason: "unknown" };
    const row = found.rows[0], hit = row?.people[0];
    if (row?.accountUnavailable) return { ...local, accountUnavailable: true };
    if (!hit) return local;
    const people = [hit, ...local.people.filter(p => p.person.objectId !== hit.person.objectId)];
    return { ok: true, people: people.slice(0, RESULTS), truncated: local.truncated || people.length > RESULTS };
  };
  const resolveGrantPeople = async (entries: readonly string[], options?: PeopleOptions): Promise<GrantPersonResolve> => {
    const local = index.resolve(entries, options);
    if (!local) return { ok: false, reason: "unsupported" };
    if (!local.ok) return local;
    const found = await misses(local.rows.map(r => r.entry), options);
    if (!found) return local;
    if (!found.ok) return found;
    const hits = new Map(found.rows.filter(r => r.accountUnavailable || r.people.length).map(r => [r.entry, r]));
    return { ok: true, rows: local.rows.map(row => hits.get(row.entry) ?? row) };
  };
  // The original stays the prototype: its other methods, getters and class state are reached unchanged.
  const wrapped = Object.create(directory) as D;
  Object.defineProperty(wrapped, "searchGrantPeople", { value: searchGrantPeople, enumerable: true });
  Object.defineProperty(wrapped, "resolveGrantPeople", { value: resolveGrantPeople, enumerable: true });
  return wrapped;
}
