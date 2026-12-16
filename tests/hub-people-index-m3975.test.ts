/**
 * M-3975: the Hub's people-search index — the directory snapshot read (inert TLS/LDAP peers), and the index itself
 * (private file, search, refresh, switch, nightly timer), plus the directory wrapper every Hub component holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const f = vi.hoisted(() => ({ sockets: [] as any[], searches: [] as any[], pages: [] as any[], groups: new Map<string, any[]>(), members: new Map<string, any[]>(), all: [] as any[] }));
vi.mock("node:tls", async original => {
  const { EventEmitter } = await import("node:events");
  return { ...await original<typeof import("node:tls")>(), connect: () => {
    const socket = Object.assign(new EventEmitter(), { authorized: true, encrypted: true, destroyed: false, closed: false,
      destroy() { this.destroyed = true; this.closed = true; queueMicrotask(() => (this as any).emit("close")); return this; } });
    f.sockets.push(socket); return socket;
  } };
});
vi.mock("ldapts", async original => ({ ...await original<typeof import("ldapts")>(), Client: class {
  isConnected = false;
  socket: any;
  constructor(private options: any) {}
  async bind() { this.socket = this.options.createSecureConnection(); this.isConnected = true; }
  async search(base: string, options: any) {
    f.searches.push({ base, ...options });
    const text = String(options.filter);
    for (const [guidHex, entries] of f.groups) if (text.includes(guidHex)) return { searchEntries: entries, searchReferences: [] };
    return { searchEntries: [], searchReferences: [] };
  }
  async *searchPaginated(base: string, options: any) {
    f.pages.push({ base, ...options });
    const text = String(options.filter);
    const match = /\(memberOf=([^)]*)\)/.exec(text);
    const entries = match ? f.members.get(match[1]!) ?? [] : f.all;
    for (let i = 0; i < Math.max(entries.length, 1); i += 100) yield { searchEntries: entries.slice(i, i + 100), searchReferences: [] };
  }
  async unbind() { this.isConnected = false; }
} }));
import { createHubDirectory } from "../src/hub/directory/directory.js";
import { guidStringToBytes } from "../src/hub/directory/profiles.js";
import { createHubPeopleIndex, withHubPeopleIndex, HUB_PEOPLE_INDEX_CAP, HUB_PEOPLE_INDEX_FILE, type HubPeopleIndexOptions } from "../src/hub/directory/people-index.js";
import { validPeopleQuery } from "../src/hub/people-query.js";
import type { IndexPerson, IndexPeopleRead } from "../src/hub/directory/types.js";

const uuidOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const guidFilterHex = (id: string) => [...guidStringToBytes(id)!].map(b => `\\${b.toString(16).padStart(2, "0")}`).join("");
const person = (n: number, name: string, extra: Record<string, string> = {}) => ({ dn: `CN=${name},OU=Staff,DC=example,DC=test`,
  objectGUID: guidStringToBytes(uuidOf(n)), sAMAccountName: `user${n}`, displayName: name, mail: `user${n}@example.test`, department: "Design",
  userAccountControl: "512", accountExpires: "0", ...extra });
const GROUP = "6f9619ff-8b86-d011-b42d-00c04fc964ff";
const groupEntry = { dn: "CN=Pilot,OU=Groups,DC=example,DC=test", objectGUID: guidStringToBytes(GROUP), groupType: "-2147483646", cn: "Pilot" };
let directory: ReturnType<typeof createHubDirectory> | undefined;
const make = () => directory = createHubDirectory({ realm: "corp", url: "ldaps://directory.example.test:636", baseDn: "DC=example,DC=test",
  bindDn: "CN=Reader,DC=example,DC=test", profile: "ad" }, { bindPassword: "owned-fixture" });
beforeEach(() => { f.sockets = []; f.searches = []; f.pages = []; f.groups = new Map(); f.members = new Map(); f.all = []; });
afterEach(async () => { await directory?.close(); directory = undefined; vi.useRealTimers(); });

describe("the directory snapshot read (readIndexPeople)", () => {
  it("reads the direct members of each group, found by its immutable GUID, with only the needed fields; disabled people are left out", async () => {
    f.groups.set(guidFilterHex(GROUP), [groupEntry]);
    f.members.set(groupEntry.dn.replace(/[*()\\\u0000]/g, c => `\\${c.charCodeAt(0).toString(16)}`), [person(1, "TX5-王小明"), person(2, "Alex Chan"), person(3, "Gone", { userAccountControl: "514" })]);
    const out = await make().readIndexPeople!({ groups: [{ realm: "corp", objectId: GROUP }] }, 100);
    expect(out).toEqual({ ok: true, missingGroups: 0, people: [
      { objectId: uuidOf(1), login: "user1", displayName: "TX5-王小明", email: "user1@example.test", department: "Design" },
      { objectId: uuidOf(2), login: "user2", displayName: "Alex Chan", email: "user2@example.test", department: "Design" }] });
    expect(f.pages).toHaveLength(1);
    expect(f.pages[0]).toMatchObject({ base: "DC=example,DC=test", scope: "sub", derefAliases: "never", sizeLimit: 0, paged: { pageSize: 100 } });
    expect(f.pages[0].filter).toBe("(&(&(objectClass=person)(!(objectClass=computer)))(memberOf=CN=Pilot,OU=Groups,DC=example,DC=test))");
    expect(f.pages[0].attributes).not.toContain("memberOf");
    expect(f.sockets.every(s => s.closed)).toBe(true);
  });
  it("counts a group that is gone and keeps the rest; refuses keys from another realm", async () => {
    const d = make();
    expect(await d.readIndexPeople!({ groups: [{ realm: "corp", objectId: GROUP }] }, 100)).toEqual({ ok: true, people: [], missingGroups: 1 });
    expect(await d.readIndexPeople!({ groups: [{ realm: "other", objectId: GROUP }] }, 100)).toEqual({ ok: false, reason: "unknown" });
  });
  it("with no groups reads everyone the user filter admits", async () => {
    f.all = [person(1, "A One"), person(2, "B Two")];
    const out = await make().readIndexPeople!({ all: true }, 100);
    expect(out.ok && out.people.map(p => p.login)).toEqual(["user1", "user2"]);
    expect(f.pages[0].filter).toBe("(&(objectClass=person)(!(objectClass=computer)))");
  });
  it("over the cap is 'too-many', never a cut list", async () => {
    f.all = Array.from({ length: 12 }, (_, i) => person(i + 1, `P ${i}`));
    expect(await make().readIndexPeople!({ all: true }, 10)).toEqual({ ok: false, reason: "too-many" });
  });
});

describe("validPeopleQuery", () => {
  it("takes one CJK character (a surname) but needs two Latin ones", () => {
    expect(validPeopleQuery("王")).toBe(true); expect(validPeopleQuery("김")).toBe(true);
    expect(validPeopleQuery("a")).toBe(false); expect(validPeopleQuery("al")).toBe(true);
    expect(validPeopleQuery(" ")).toBe(false); expect(validPeopleQuery("a\u0000b")).toBe(false); expect(validPeopleQuery("a".repeat(65))).toBe(false);
  });
});

describe("the people index", () => {
  let home = "";
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), "m3975-")); chmodSync(home, 0o700); mkdirSync(join(home, "hub"), { mode: 0o700 }); });
  afterEach(() => { rmSync(home, { recursive: true, force: true }); });
  const people: IndexPerson[] = [
    { objectId: uuidOf(1), login: "xming", displayName: "TX5-王小明", email: "xiaoming.wang@example.test", department: "TX5" },
    { objectId: uuidOf(2), login: "awang", displayName: "Alex Wang", email: "alex.wang@example.test", department: "Sales" },
    { objectId: uuidOf(3), login: "wangd", displayName: "Dana Lee", department: "HR" },
    { objectId: uuidOf(4), login: "cwu", displayName: "TX6-王大同" },
  ];
  const setup = (over: Partial<HubPeopleIndexOptions> = {}, read: () => Promise<IndexPeopleRead> = async () => ({ ok: true, people, missingGroups: 0 })) => {
    const calls = { read: 0 }; let alive = true;
    const index = createHubPeopleIndex({ home, realm: "corp", generation: "g1", scope: () => ({ groups: [{ realm: "corp", objectId: GROUP }] }),
      read: async () => { calls.read++; return read(); }, current: () => alive, now: () => 1_000_000, ...over });
    return { index, calls, retire: () => { alive = false; } };
  };
  it("#5359 limits directory feedback to exact admin misses and leaves both copies of the index alone", async () => {
    const { index } = setup(); index.setEnabled(true); await index.refresh();
    const saved = () => readFileSync(join(home, HUB_PEOPLE_INDEX_FILE), "utf8"), before = saved();
    const d = withHubPeopleIndex(make(), index), search = d.searchGrantPeople!.bind(d);
    const check = vi.fn(), exactAdmin = vi.fn(async () => check);
    f.all = [person(9, "Outside")];
    await search("Xming", { exactAdmin }); await search("alex.wang@example.test", { exactAdmin });
    await search("Alex Wang", { exactAdmin }); await search("u*", { exactAdmin });
    expect(exactAdmin).not.toHaveBeenCalled();
    expect(await search("user9")).toMatchObject({ people: [] });
    expect(await search("user9", { exactAdmin: async () => null })).toMatchObject({ people: [] });
    expect(f.pages).toHaveLength(0);
    expect(await search("user", { exactAdmin })).toMatchObject({ people: [] });
    expect(f.pages[0].filter).toBe("(&(&(objectClass=person)(!(objectClass=computer)))(|(sAMAccountName=user)))");
    const response = await search("USER9", { exactAdmin });
    expect(response).toEqual({ ok: true, truncated: false, people: [{ person: { realm: "corp", objectId: uuidOf(9) },
      displayName: "Outside", login: "user9", fromDirectory: true }] });
    expect(check).toHaveBeenCalledTimes(4);
    f.pages = [];
    expect(await d.resolveGrantPeople!(["xming", "user9", "USER9@example.test"], { exactAdmin, includeDepartment: true }))
      .toMatchObject({ rows: [{ match: "exact" }, ...Array(2).fill({ match: "exact", people: [{ fromDirectory: true, department: "Design" }] })] });
    expect(f.pages).toHaveLength(1);
    expect(f.pages[0].filter).toContain("(mail=USER9@example.test)");
    expect(f.pages[0].filter).not.toContain("xming");
    expect(index.search("user9")).toMatchObject({ people: [] }); expect(saved()).toBe(before);
  });
  it("#5359 excludes outside-base entries and refuses ambiguous, disabled or expired accounts without exposing them", async () => {
    const { index } = setup(); index.setEnabled(true); await index.refresh();
    const d = withHubPeopleIndex(make(), index), opts = { exactAdmin: async () => () => {} };
    f.all = [person(9, "Secret", { dn: "CN=Secret,DC=unrelated" })];
    expect(await d.searchGrantPeople!("user9", opts)).toEqual({ ok: true, truncated: false, people: [] });
    for (const rows of [[person(9, "Disabled", { userAccountControl: "514" })], [person(9, "Expired", { accountExpires: "1" })],
      [person(9, "One"), person(10, "Two", { sAMAccountName: "user9" })]]) {
      f.all = rows;
      expect(await d.searchGrantPeople!("user9", opts)).toEqual({ ok: true, truncated: false, people: [], accountUnavailable: true });
      expect(await d.resolveGrantPeople!(["user9"], opts)).toEqual({ ok: true, rows: [{ entry: "user9", match: "none", people: [], accountUnavailable: true }] });
    }
  });
  it("is off by default and serves nothing; turning it on writes a private file and a refresh fills it", async () => {
    const { index } = setup();
    expect(index.status()).toMatchObject({ enabled: false, state: "off", count: 0 });
    expect(index.search("王")).toBeNull();
    index.setEnabled(true);
    expect(statSync(join(home, HUB_PEOPLE_INDEX_FILE)).mode & 0o777).toBe(0o600);
    expect(index.status().state).toBe("empty");
    expect(await index.refresh()).toMatchObject({ enabled: true, state: "ready", count: 4, refreshedAt: 1_000_000, cap: HUB_PEOPLE_INDEX_CAP });
    const saved = JSON.parse(readFileSync(join(home, HUB_PEOPLE_INDEX_FILE), "utf8"));
    expect(Object.keys(saved.people[0]).sort()).toEqual(["department", "displayName", "email", "login", "objectId"]);
  });
  it("matches any part of the name, account or email; a surname alone finds people", async () => {
    const { index } = setup(); index.setEnabled(true); await index.refresh();
    const names = (q: string) => { const r = index.search(q); return r && r.ok ? r.people.map(p => p.displayName) : r; };
    expect(names("王")).toEqual(["TX5-王小明", "TX6-王大同"]);
    expect(names("小明")).toEqual(["TX5-王小明"]);
    expect(names("tx5 王")).toEqual(["TX5-王小明"]);
    expect(names("WANG")).toEqual(["Dana Lee", "Alex Wang", "TX5-王小明"]);
    expect(names("awang")).toEqual(["Alex Wang"]);
    expect(names("a")).toEqual({ ok: false, reason: "unknown" });
    expect(index.search("Alex")).toEqual({ ok: true, truncated: false, people: [{ person: { realm: "corp", objectId: uuidOf(2) }, login: "awang", displayName: "Alex Wang" }] });
    expect(index.search("Alex", { includeDepartment: true })).toMatchObject({ people: [{ department: "Sales" }] });
  });
  it("ranks an exact account first, then a name or account that starts with the text, then a word start, then anything containing it", async () => {
    const { index } = setup(); index.setEnabled(true); await index.refresh();
    const r = index.search("wang"); expect(r && r.ok && r.people.map(p => p.login)).toEqual(["wangd", "awang", "xming"]);
    const s = index.search("wangd"); expect(s && s.ok && s.people[0]!.login).toBe("wangd");
  });
  it("caps results at 20 and says so", async () => {
    const many = Array.from({ length: 25 }, (_, i) => ({ objectId: uuidOf(i + 10), login: `chen${i}`, displayName: `Chen ${i}` }));
    const { index } = setup({}, async () => ({ ok: true, people: many, missingGroups: 0 })); index.setEnabled(true); await index.refresh();
    const r = index.search("chen"); expect(r && r.ok && [r.people.length, r.truncated]).toEqual([20, true]);
  });
  it("a failed refresh keeps the previous list and reports why", async () => {
    let fail = false;
    const { index } = setup({}, async () => fail ? { ok: false, reason: "too-many" } : { ok: true, people, missingGroups: 2 });
    index.setEnabled(true); await index.refresh(); fail = true;
    expect(await index.refresh()).toMatchObject({ state: "ready", count: 4, failure: "too-many", missingGroups: 2 });
    expect(index.search("王")).toMatchObject({ ok: true });
  });
  it("the people the Hub already lists are added, but never past the cap", async () => {
    const extra = { objectId: uuidOf(99), login: "zz", displayName: "Zed Known" };
    const { index } = setup({ known: () => [extra, people[0]!] }); index.setEnabled(true);
    expect((await index.refresh()).count).toBe(5);
    const full = Array.from({ length: HUB_PEOPLE_INDEX_CAP }, (_, i) => ({ objectId: uuidOf(i + 1000), login: `u${i}`, displayName: `U ${i}` }));
    const big = setup({ known: () => [extra] }, async () => ({ ok: true, people: full, missingGroups: 0 }));
    expect(await big.index.refresh()).toMatchObject({ state: "ready", failure: "too-many", count: 5 }); // the list before stays
  });
  it("another directory generation never serves the old list; turning it off deletes the file", async () => {
    const first = setup(); first.index.setEnabled(true); await first.index.refresh();
    const other = setup({ generation: "g2" });
    expect(other.index.status()).toMatchObject({ enabled: true, state: "empty", count: 0 }); expect(other.index.search("王")).toBeNull();
    const same = setup(); expect(same.index.status()).toMatchObject({ state: "ready", count: 4 });
    same.index.setEnabled(false);
    expect(existsSync(join(home, HUB_PEOPLE_INDEX_FILE))).toBe(false); expect(same.index.search("王")).toBeNull();
  });
  it("a tampered or unreadable file is never served", async () => {
    const first = setup(); first.index.setEnabled(true); await first.index.refresh();
    const file = join(home, HUB_PEOPLE_INDEX_FILE), saved = JSON.parse(readFileSync(file, "utf8"));
    saved.people.push({ ...saved.people[0] });
    writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
    expect(setup().index.status()).toMatchObject({ enabled: true, state: "empty" });
  });
  it("writes and serves nothing once its mount is replaced", async () => {
    const { index, retire } = setup(); index.setEnabled(true); await index.refresh(); retire();
    expect(index.search("王")).toBeNull(); expect(() => index.setEnabled(false)).toThrow();
  });
  it("refreshes when the same group's nested mode changes in either direction", async () => {
    let at = new Date(2026, 10, 30, 14).getTime();
    let nested = false;
    const group = { realm: "corp", objectId: GROUP };
    const scopes: unknown[] = [];
    const { index } = setup({ now: () => at, scope: () => ({ groups: [nested ? { ...group, includeNested: true } : group] }),
      read: async scope => { scopes.push(scope); return { ok: true, people: nested ? people : [], missingGroups: 0 }; } });
    index.setEnabled(true);
    await index.refresh();
    for (const enabled of [true, false]) {
      nested = enabled;
      at += 61 * 60 * 1000;
      index.tick();
      expect(index.status().state).toBe("refreshing");
      await index.refresh();
      expect(index.status().count).toBe(enabled ? people.length : 0);
    }
    expect(scopes).toEqual([{ groups: [group] }, { groups: [{ ...group, includeNested: true }] }, { groups: [group] }]);
  });
  it("the timer refreshes a missing list, a changed scope, at night, and not more than once an hour", async () => {
    let at = new Date(2026, 10, 30, 14, 0).getTime(), groups = [GROUP];
    const { index, calls } = setup({ now: () => at, scope: () => ({ groups: groups.map(objectId => ({ realm: "corp", objectId })) }) });
    index.tick(); expect(calls.read).toBe(0);                   // off
    index.setEnabled(true); index.tick(); await index.refresh(); expect(calls.read).toBe(1); // no list yet → one refresh (joined)
    at += 30 * 60 * 1000; index.tick(); expect(calls.read).toBe(1);          // fresh, daytime
    groups = [uuidOf(77)]; index.tick(); expect(calls.read).toBe(1);         // scope changed, but within the hour
    at += 31 * 60 * 1000; index.tick(); await index.refresh(); expect(calls.read).toBe(2);  // scope changed → refresh
    at = new Date(2026, 12 - 1, 1, 3, 0).getTime(); index.tick(); await index.refresh(); expect(calls.read).toBe(3); // nightly
  });
});

describe("the directory every component holds", () => {
  class Directory {
    realm = "corp"; closed = false;
    async searchGrantPeople(q: string) { return { ok: true as const, people: [{ person: { realm: "corp", objectId: uuidOf(5) }, login: `live-${q}`, displayName: "Live" }], truncated: false }; }
    async checkEligibility() { return this.closed ? "closed" : "ok"; }
    async close() { this.closed = true; }
  }
  it("answers from the index while it serves, from the live directory otherwise, with stable function identity and the original's other methods", async () => {
    const home = mkdtempSync(join(tmpdir(), "m3975-")); chmodSync(home, 0o700); mkdirSync(join(home, "hub"), { mode: 0o700 });
    try {
      const index = createHubPeopleIndex({ home, realm: "corp", generation: "g", scope: () => ({ all: true }), current: () => true,
        read: async () => ({ ok: true, people: [{ objectId: uuidOf(6), login: "idx", displayName: "Indexed Person" }], missingGroups: 0 }) });
      const raw = new Directory(), wrapped = withHubPeopleIndex(raw, index);
      const fn = wrapped.searchGrantPeople;
      expect(wrapped.searchGrantPeople).toBe(fn);
      expect(await wrapped.searchGrantPeople!("pers")).toMatchObject({ people: [{ login: "live-pers" }] });
      index.setEnabled(true); await index.refresh();
      expect(await wrapped.searchGrantPeople!("pers")).toMatchObject({ people: [{ login: "idx" }] });
      expect(wrapped.realm).toBe("corp"); await wrapped.close(); expect(await wrapped.checkEligibility()).toBe("closed");
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
