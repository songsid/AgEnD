/**
 * M-3993: the People search index failed every refresh on a real Active Directory (「更新失敗：無法讀取目錄」). A subtree
 * search based at a domain root also answers with continuation references to the DomainDnsZones, ForestDnsZones and
 * Configuration partitions, and the paged member read treated any reference as "incomplete". An inert LDAP peer here
 * answers the way a real AD at a domain root does. Also: room AD-group rosters (same read, completeness kept for other
 * references), every early failure of the index read names its step, and the host log line carries no DN or name.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const ROOT = "DC=corp,DC=example";
const PARTITION_REFS = [`ldap://corp.example/DC=DomainDnsZones,${ROOT}`, `ldap://corp.example/DC=ForestDnsZones,${ROOT}`, `ldap://corp.example/CN=Configuration,${ROOT}`];
const f = vi.hoisted(() => ({ sockets: [] as any[], pages: [] as any[], groups: new Map<string, any[]>(), members: new Map<string, any[]>(), all: [] as any[],
  refs: [] as string[], throwOn: null as null | RegExp, makeError: null as null | (() => unknown) }));
vi.mock("node:tls", async original => {
  const { EventEmitter } = await import("node:events");
  return { ...await original<typeof import("node:tls")>(), connect: () => {
    const socket = Object.assign(new EventEmitter(), { authorized: true, encrypted: true, destroyed: false, closed: false,
      destroy() { this.destroyed = true; this.closed = true; queueMicrotask(() => (this as any).emit("close")); return this; } });
    f.sockets.push(socket); return socket;
  } };
});
vi.mock("ldapts", async original => { const real = await original<typeof import("ldapts")>(); return { ...real, Client: class {
  isConnected = false;
  socket: any;
  constructor(private options: any) {}
  async bind() { this.socket = this.options.createSecureConnection(); this.isConnected = true; }
  async search(_base: string, options: any) {
    const text = String(options.filter);
    for (const [guidHex, entries] of f.groups) if (text.includes(guidHex)) return { searchEntries: entries, searchReferences: f.refs };
    return { searchEntries: [], searchReferences: f.refs };
  }
  // A real AD at a domain root: every page of a subtree search also carries the partitions' continuation references.
  async *searchPaginated(base: string, options: any) {
    f.pages.push({ base, ...options });
    const text = String(options.filter);
    // By default the real ldapts class a server's "undefined attribute type" answer becomes, with the server's text.
    if (f.throwOn?.test(text)) throw f.makeError ? f.makeError() : new real.UndefinedTypeError(`server text with CN=Secret Person,${ROOT}`);
    const match = /\(memberOf=([^)]*)\)/.exec(text);
    const entries = match ? f.members.get(match[1]!) ?? [] : f.all;
    for (let i = 0; i < Math.max(entries.length, 1); i += 100) yield { searchEntries: entries.slice(i, i + 100), searchReferences: f.refs };
  }
  async unbind() { this.isConnected = false; }
} }; });
import { createHubDirectory, errorClassName, isPeoplelessPartitionReference, type HubDirectoryDiagnostic } from "../src/hub/directory/directory.js";
import { guidStringToBytes } from "../src/hub/directory/profiles.js";
import { hubDirectoryDiagnostics } from "../src/hub/runtime.js";

const uuidOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const guidFilterHex = (id: string) => [...guidStringToBytes(id)!].map(b => `\\${b.toString(16).padStart(2, "0")}`).join("");
const escapeDn = (dn: string) => dn.replace(/[*()\\\u0000]/g, c => `\\${c.charCodeAt(0).toString(16)}`);
const person = (n: number, name: string, extra: Record<string, unknown> = {}) => ({ dn: `CN=${name},OU=Staff,${ROOT}`, objectGUID: guidStringToBytes(uuidOf(n)),
  sAMAccountName: `user${n}`, displayName: name, mail: `user${n}@example.test`, userAccountControl: "512", accountExpires: "0", ...extra });
const GROUP = "6f9619ff-8b86-d011-b42d-00c04fc964ff";
const groupEntry = (extra: Record<string, unknown> = {}) => ({ dn: `CN=Pilot,OU=Groups,${ROOT}`, objectGUID: guidStringToBytes(GROUP), groupType: "-2147483646", cn: "Pilot", ...extra });
let directory: ReturnType<typeof createHubDirectory> | undefined;
let diagnostics: HubDirectoryDiagnostic[] = [];
const make = () => directory = createHubDirectory({ realm: "corp", url: "ldaps://directory.example.test:636", baseDn: ROOT, bindDn: `CN=Reader,${ROOT}`, profile: "ad" },
  { bindPassword: "owned-fixture" }, { onDiagnostic: d => diagnostics.push(d) });
const groupScope = { groups: [{ realm: "corp", objectId: GROUP }] };
const withMembers = (members: any[]) => { const g = groupEntry(); f.groups.set(guidFilterHex(GROUP), [g]); f.members.set(escapeDn(g.dn), members); };
beforeEach(() => { f.sockets = []; f.pages = []; f.groups = new Map(); f.members = new Map(); f.all = []; f.refs = [...PARTITION_REFS]; f.throwOn = null; f.makeError = null; diagnostics = []; });
afterEach(async () => { await directory?.close(); directory = undefined; });

describe("the index read on a real AD at a domain root", () => {
  it("lists the group's members although every page carries the partitions' continuation references (the beta.36 failure)", async () => {
    withMembers([person(1, "UX7-王小明"), person(2, "Alex Wang")]);
    const out = await make().readIndexPeople!(groupScope, 100);
    expect(out.ok && out.people.map(p => p.login)).toEqual(["user1", "user2"]);
    expect(diagnostics).toEqual([{ op: "index-read", outcome: "ok", referencesSkipped: 3 }]);
  });
  it("everyone the user filter admits (no group named) reads through the references too", async () => {
    f.all = [person(1, "A One"), person(2, "B Two")];
    const out = await make().readIndexPeople!({ all: true }, 100);
    expect(out.ok && out.people.length).toBe(2);
  });
  it("skips (and counts) a reference that could hold people, since the index is suggestions only", async () => {
    f.refs = [...PARTITION_REFS, `ldap://child.corp.example/DC=child,${ROOT}`];
    withMembers([person(1, "A One")]);
    const out = await make().readIndexPeople!(groupScope, 100);
    expect(out.ok && out.people.length).toBe(1);
    expect(diagnostics.at(-1)).toMatchObject({ op: "index-read", outcome: "ok", referencesSkipped: 4 });
  });
  it("an empty group is an empty list, not a failure", async () => {
    withMembers([]);
    expect(await make().readIndexPeople!(groupScope, 100)).toEqual({ ok: true, people: [], missingGroups: 0 });
  });
  it("an entry without a usable id, or outside the base, is left out and counted, not a silent failure", async () => {
    withMembers([person(1, "A One"), { ...person(2, "No Id"), objectGUID: undefined }, { ...person(3, "Elsewhere"), dn: "CN=Elsewhere,DC=other,DC=test" }]);
    const out = await make().readIndexPeople!(groupScope, 100);
    expect(out.ok && out.people.map(p => p.login)).toEqual(["user1"]);
    expect(diagnostics.at(-1)).toEqual({ op: "index-read", outcome: "ok", referencesSkipped: 3, entriesSkipped: 2 });
  });
});

describe("every way the index read ends without a list names its step (no DN, name or email)", () => {
  it("a member read that throws: step member-read, the error's class name, failure lookup", async () => {
    withMembers([person(1, "A One")]); f.throwOn = /memberOf=/;
    expect(await make().readIndexPeople!(groupScope, 100)).toEqual({ ok: false, reason: "unknown" });
    expect(diagnostics).toEqual([{ op: "index-read", outcome: "unknown", failure: "lookup", step: "member-read", errorName: "UndefinedTypeError" }]);
  });
  it("the class comes from a fixed list keyed by prototype, never the error's own name (Prism P2-2 on #4655)", async () => {
    withMembers([person(1, "A One")]); f.throwOn = /memberOf=/;
    f.makeError = () => Object.assign(new Error("x"), { name: "SyntheticPrivateQuestion" });
    await make().readIndexPeople!(groupScope, 100);
    expect(diagnostics.at(-1)).toMatchObject({ step: "member-read", errorName: "Error" });
    class SyntheticPrivateQuestion extends Error {}
    f.makeError = () => new SyntheticPrivateQuestion("x");
    await directory!.readIndexPeople!(groupScope, 100);
    expect(diagnostics.at(-1)).toMatchObject({ step: "member-read", errorName: "other" });
    f.makeError = () => "a thrown string";
    await directory!.readIndexPeople!(groupScope, 100);
    expect(diagnostics.at(-1)).toMatchObject({ step: "member-read", errorName: "non-error" });
    const { InvalidDNSyntaxError } = await import("ldapts");
    const renamed = Object.assign(new InvalidDNSyntaxError("x"), { name: "SyntheticPrivateQuestion" });
    expect([errorClassName(renamed), errorClassName(new TypeError("x")), errorClassName(Object.create(Error.prototype))]).toEqual(["InvalidDNSyntaxError", "TypeError", "Error"]);
    expect(JSON.stringify(diagnostics)).not.toMatch(/Synthetic|Secret|DC=/);
  });
  it("more people than the cap: too-many, named as a step too", async () => {
    withMembers([person(1, "A One"), person(2, "B Two"), person(3, "C Three")]);
    expect(await make().readIndexPeople!(groupScope, 1)).toEqual({ ok: false, reason: "too-many" });
    expect(diagnostics.at(-1)).toEqual({ op: "index-read", outcome: "too-many", step: "too-many" });
  });
  it("two groups with one GUID: group-not-unique; a group that isn't a security group: group-not-security", async () => {
    f.groups.set(guidFilterHex(GROUP), [groupEntry(), groupEntry()]);
    await make().readIndexPeople!(groupScope, 100);
    expect(diagnostics.at(-1)).toEqual({ op: "index-read", outcome: "unknown", step: "group-not-unique" });
    f.groups.set(guidFilterHex(GROUP), [groupEntry({ groupType: "2" })]);
    await directory!.readIndexPeople!(groupScope, 100);
    expect(diagnostics.at(-1)).toEqual({ op: "index-read", outcome: "unknown", step: "group-not-security" });
  });
  it("a scope from another realm or a cap out of range: bad-scope", async () => {
    await make().readIndexPeople!({ groups: [{ realm: "other", objectId: GROUP }] }, 100);
    await directory!.readIndexPeople!(groupScope, 0);
    expect(diagnostics.map(d => d.step)).toEqual(["bad-scope", "bad-scope"]);
  });
  it("the host log line has the step, the class name and counts, never the server's text", () => {
    const lines: any[] = [], log = hubDirectoryDiagnostics((level: string, message: string, meta?: Record<string, unknown>) => lines.push({ level, message, meta }));
    log({ op: "index-read", outcome: "unknown", failure: "lookup", step: "member-read", errorName: "UndefinedTypeError", error: `CN=Secret Person,${ROOT}` });
    log({ op: "index-read", outcome: "ok", referencesSkipped: 3, entriesSkipped: 1 });
    expect(lines).toEqual([
      { level: "warn", message: "Hub directory call failed", meta: { op: "index-read", outcome: "unknown", failure: "lookup", step: "member-read", errorName: "UndefinedTypeError" } },
      { level: "info", message: "Hub people index read skipped some directory results", meta: { op: "index-read", referencesSkipped: 3, entriesSkipped: 1 } }]);
    expect(JSON.stringify(lines)).not.toMatch(/Secret|DC=/);
  });
  it("a read that ends without a list but not by a directory failure (shutdown race, no group support, over the cap) is an info line", () => {
    const lines: any[] = [], log = hubDirectoryDiagnostics((level: string, message: string, meta?: Record<string, unknown>) => lines.push({ level, message, meta }));
    log({ op: "index-read", outcome: "unknown", step: "closed" });
    log({ op: "index-read", outcome: "unsupported", step: "unsupported" });
    log({ op: "index-read", outcome: "too-many", step: "too-many" });
    log({ op: "index-read", outcome: "unknown", step: "group-not-unique" });
    expect(lines.map(l => [l.level, l.meta.step])).toEqual([["info", "closed"], ["info", "unsupported"], ["info", "too-many"], ["warn", "group-not-unique"]]);
  });
});

describe("room AD-group rosters (a completeness snapshot, M-2724)", () => {
  it("read through the partitions' references at a domain root", async () => {
    withMembers([person(1, "A One"), person(2, "B Two")]);
    const out = await make().roomGroupMembers!({ realm: "corp", objectId: GROUP });
    expect(out.ok && out.people.map(p => p.login)).toEqual(["user1", "user2"]);
  });
  it.each([
    `ldap://child.corp.example/DC=child,${ROOT}`,
    // Prism P2-1 on #4655: a partition's name somewhere other than directly under the base proves nothing.
    `ldap://corp.example/CN=Configuration,OU=Staff,${ROOT}`, `ldap://corp.example/CN=Schema,OU=Staff,${ROOT}`,
    "ldap://corp.example/CN=Configuration,not-a-dn", `ldap://corp.example/DC=DomainDnsZones,DC=child,${ROOT}`,
  ])("but any other reference still makes the roster incomplete: %s", async ref => {
    f.refs = [...PARTITION_REFS, ref];
    withMembers([person(1, "A One")]);
    expect(await make().roomGroupMembers!({ realm: "corp", objectId: GROUP })).toEqual({ ok: false, reason: "unknown" });
  });
});

describe("which references are partitions that never hold people", () => {
  it.each([
    [`ldap://corp.example/DC=DomainDnsZones,${ROOT}`, true], [`ldap://corp.example/DC=ForestDnsZones,${ROOT}`, true],
    [`ldap://corp.example/CN=Configuration,${ROOT}`, true], [`ldaps://corp.example/CN=Schema,CN=Configuration,${ROOT}`, true],
    [`ldap://corp.example/dc%3DDomainDnsZones,dc%3Dcorp,dc%3Dexample??sub`, true], [`ldap://corp.example/DC = ForestDnsZones, DC=Corp,dc=EXAMPLE`, true],
    [`ldap://child.corp.example/DC=child,${ROOT}`, false], [`ldap://corp.example/OU=DomainDnsZones,${ROOT}`, false],
    [`ldap://corp.example/CN=Configuration,OU=Staff,${ROOT}`, false], [`ldap://corp.example/CN=Schema,OU=Staff,${ROOT}`, false],
    [`ldap://corp.example/CN=Schema,${ROOT}`, false], ["ldap://corp.example/CN=Configuration,not-a-dn", false],
    [`ldap://corp.example/DC=DomainDnsZones,DC=child,${ROOT}`, false], [`ldap://corp.example/DC=DomainDnsZones,DC=other,DC=test`, false],
    [`ldap://corp.example/DC=DomainDnsZones`, false], [`ldap://corp.example/${ROOT}`, false],
    [`ldap://corp.example/CN=Configuration\\,x,${ROOT}`, false], [`ldap://corp.example/CN=Configuration+OU=x,${ROOT}`, false],
    [`ldap://corp.example/CN=Configuration,${ROOT}%00`, false], [`ldap://corp.example/CN="Configuration",${ROOT}`, false],
    ["DC=DomainDnsZones,DC=corp", false], ["", false], [`ldap://x/%E0%A4%A`, false],
  ])("%s → %s", (url, partition) => { expect(isPeoplelessPartitionReference(url, ROOT)).toBe(partition); });
  it("only under a base that is a domain root (DC= RDNs only)", () => {
    const base = `OU=Staff,${ROOT}`;
    expect(isPeoplelessPartitionReference(`ldap://corp.example/DC=DomainDnsZones,${base}`, base)).toBe(false);
    expect(isPeoplelessPartitionReference(`ldap://corp.example/CN=Configuration,${base}`, base)).toBe(false);
    expect(isPeoplelessPartitionReference(`ldap://corp.example/CN=Configuration,${ROOT}`, "")).toBe(false);
  });
});
