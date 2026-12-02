/**
 * M-3993 follow-up: on the pilot the first refresh after the fix stored exactly 100 people, the page size of the paged
 * member read. This drives the real ldapts paging loop (Client.searchPaginated → _sendSearch, cookie handling) with an
 * AD-shaped answer at a domain root: every page carries the partitions' continuation references, and a page's
 * PagedResultsControl cookie asks for the next one. Only the transport (_send / connect) is replaced, and each attribute
 * goes through ldapts's own BER write and parse, the way a server's answer arrives.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const ROOT = "DC=corp,DC=example";
const PARTITION_REFS = [`ldap://corp.example/DC=DomainDnsZones,${ROOT}`, `ldap://corp.example/DC=ForestDnsZones,${ROOT}`, `ldap://corp.example/CN=Configuration,${ROOT}`];
const f = vi.hoisted(() => ({ members: [] as Array<Record<string, string | Buffer>>, group: null as null | Record<string, string | Buffer>,
  cookiesSent: [] as string[], pageSize: 0, refsOnlyLastPage: false }));
vi.mock("node:tls", async original => {
  const { EventEmitter } = await import("node:events");
  return { ...await original<typeof import("node:tls")>(), connect: () => Object.assign(new EventEmitter(), { authorized: true, encrypted: true, destroyed: false, closed: false,
    destroy() { this.destroyed = true; this.closed = true; queueMicrotask(() => (this as any).emit("close")); return this; } }) };
});
vi.mock("ldapts", async original => {
  const real = await original<typeof import("ldapts")>();
  const attr = (type: string, value: string | Buffer) => {
    const w = new real.BerWriter(); new real.Attribute({ type, values: [value] as Buffer[] }).write(w);
    const a = new real.Attribute(); a.parse(new real.BerReader(w.buffer)); return a;
  };
  const entry = (record: Record<string, string | Buffer>) => new real.SearchEntry({ messageId: 0,
    name: String(record.dn), attributes: Object.entries(record).filter(([k]) => k !== "dn").map(([k, v]) => attr(k, v)) });
  const refs = () => PARTITION_REFS.map(uri => new real.SearchReference({ messageId: 0, uris: [uri] }));
  // _send and _ensureConnected are private in the library's types; the paging loop above them is the real one.
  class PagingClient extends (real.Client as unknown as new (options: unknown) => Record<string, any>) {
    private fake = false;
    private socketMaker: () => unknown;
    constructor(options: any) { super(options); this.socketMaker = options.createSecureConnection; }
    get isConnected() { return this.fake; }
    async bind() { (this as any).socket = this.socketMaker(); this.fake = true; }
    async unbind() { this.fake = false; }
    async _ensureConnected() { /* bound above */ }
    async _send(req: any) {
      const text = req.filter.toString();
      if (!/memberOf=/i.test(text)) { // the group, found by its GUID (non-paged search)
        return new real.SearchResponse({ messageId: req.messageId, status: real.MessageResponseStatus.Success, searchEntries: [entry(f.group!)], searchReferences: refs() });
      }
      const paged = (req.controls as any[]).find(c => c instanceof real.PagedResultsControl) as any;
      const cookie = paged?.value?.cookie?.length ? paged.value.cookie.toString("utf8") : "";
      f.cookiesSent.push(cookie); f.pageSize = paged.value.size;
      const from = cookie ? Number(cookie) : 0, size = paged.value.size as number;
      let page = f.members.slice(from, from + size), next = from + size < f.members.length ? String(from + size) : "";
      // AD can end a paged search with a page that holds only the continuation references.
      if (f.refsOnlyLastPage && from >= f.members.length) { page = []; next = ""; }
      else if (f.refsOnlyLastPage && !next) next = String(f.members.length);
      return new real.SearchResponse({ messageId: req.messageId, status: real.MessageResponseStatus.Success, searchEntries: page.map(entry), searchReferences: refs(),
        controls: [new real.PagedResultsControl({ value: { size: 0, cookie: Buffer.from(next, "utf8") } })] });
    }
  }
  return { ...real, Client: PagingClient };
});
import { createHubDirectory, type HubDirectoryDiagnostic } from "../src/hub/directory/directory.js";
import { guidStringToBytes } from "../src/hub/directory/profiles.js";

const uuidOf = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const GROUP = "6f9619ff-8b86-d011-b42d-00c04fc964ff";
const person = (n: number) => ({ dn: `CN=Person ${n},OU=Staff,${ROOT}`, objectGUID: Buffer.from(guidStringToBytes(uuidOf(n))!),
  sAMAccountName: `user${n}`, displayName: `Person ${n}`, mail: `user${n}@example.test`, userAccountControl: "512", accountExpires: "0" });
let diagnostics: HubDirectoryDiagnostic[] = [];
const make = () => createHubDirectory({ realm: "corp", url: "ldaps://directory.example.test:636", baseDn: ROOT, bindDn: `CN=Reader,${ROOT}`, profile: "ad" },
  { bindPassword: "owned-fixture" }, { onDiagnostic: d => diagnostics.push(d) });
beforeEach(() => {
  f.group = { dn: `CN=Pilot,OU=Groups,${ROOT}`, objectGUID: Buffer.from(guidStringToBytes(GROUP)!), groupType: "-2147483646", cn: "Pilot" };
  f.cookiesSent = []; f.pageSize = 0; f.refsOnlyLastPage = false; diagnostics = [];
});

describe("the index follows the paging cookie past pages that carry continuation references", () => {
  it.each([[250, ["", "100", "200"]], [101, ["", "100"]], [100, [""]], [99, [""]]] as const)("%i members → every page read (cookies %j)", async (n, cookies) => {
    f.members = Array.from({ length: n }, (_, i) => person(i + 1));
    const directory = make();
    const out = await directory.readIndexPeople!({ groups: [{ realm: "corp", objectId: GROUP }] }, 20_000);
    await directory.close();
    expect(out.ok && out.people.length).toBe(n);
    expect(out.ok && new Set(out.people.map(p => p.login)).size).toBe(n);
    expect(f.pageSize).toBe(100);
    expect(f.cookiesSent).toEqual(cookies);
    expect(diagnostics).toEqual([{ op: "index-read", outcome: "ok", referencesSkipped: 3 * cookies.length }]);
  });
  it("a last page holding only the references still ends the read with everyone", async () => {
    f.members = Array.from({ length: 200 }, (_, i) => person(i + 1)); f.refsOnlyLastPage = true;
    const directory = make();
    const out = await directory.readIndexPeople!({ groups: [{ realm: "corp", objectId: GROUP }] }, 20_000);
    await directory.close();
    expect(out.ok && out.people.length).toBe(200);
    expect(f.cookiesSent).toEqual(["", "100", "200"]);
  });
  it("a room roster reads every page too", async () => {
    f.members = Array.from({ length: 250 }, (_, i) => person(i + 1));
    const directory = make();
    const out = await directory.roomGroupMembers!({ realm: "corp", objectId: GROUP });
    await directory.close();
    expect(out.ok && out.people.length).toBe(250);
    expect(f.cookiesSent).toEqual(["", "100", "200"]);
  });
});
