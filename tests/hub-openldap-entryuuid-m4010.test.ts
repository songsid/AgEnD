/**
 * M-4010: on an OpenLDAP Hub, person search (grants, rooms, roles…) and the people index asked ldapts for the id attribute
 * (`entryUUID`) as bytes (`explicitBufferAttributes: [shape.idAttribute]`), while readObjectId takes OpenLDAP's id as text —
 * so search refused every answer and the index left out every person. Both now ask for the profile's binary attributes only
 * (AD: objectGUID; OpenLDAP: none), as every other read does.
 *
 * The real ldapts client converts each answer (Client.search / searchPaginated → _sendSearch → SearchEntry.toObject with the
 * request's explicitBufferAttributes); only the transport (`_send`, connect) is replaced, and each attribute goes through
 * ldapts's own BER write and parse, the way a server's answer arrives. AD's binary objectGUID stays covered.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
const f = vi.hoisted(() => ({ people: [] as Array<Record<string, string | Buffer>>, requests: [] as Array<{ paged: boolean; binary: string[] }> }));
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
  // _send and _ensureConnected are private in the library's types; the search and paging loops above them are the real ones.
  class FakeTransportClient extends (real.Client as unknown as new (options: unknown) => Record<string, any>) {
    private fake = false;
    private socketMaker: () => unknown;
    constructor(options: any) { super(options); this.socketMaker = options.createSecureConnection; }
    get isConnected() { return this.fake; }
    async bind() { (this as any).socket = this.socketMaker(); this.fake = true; }
    async unbind() { this.fake = false; }
    async _ensureConnected() { /* bound above */ }
    async _send(req: any) {
      const paged = (req.controls as any[]).find(c => c instanceof real.PagedResultsControl) as any;
      f.requests.push({ paged: !!paged, binary: [...(req.explicitBufferAttributes ?? [])] });
      return new real.SearchResponse({ messageId: req.messageId, status: real.MessageResponseStatus.Success, searchEntries: f.people.map(entry), searchReferences: [],
        ...(paged ? { controls: [new real.PagedResultsControl({ value: { size: 0, cookie: Buffer.alloc(0) } })] } : {}) });
    }
  }
  return { ...real, Client: FakeTransportClient };
});
import { createHubDirectory } from "../src/hub/directory/directory.js";
import { guidStringToBytes } from "../src/hub/directory/profiles.js";

const UUID_1 = "6f9619ff-8b86-4011-b42d-00c04fc964f1", UUID_2 = "6f9619ff-8b86-4011-b42d-00c04fc964f2";
const OPENLDAP_BASE = "dc=example,dc=test", AD_BASE = "DC=corp,DC=example";
const openldap = () => createHubDirectory({ realm: "lab", url: "ldaps://directory.example.test:636", baseDn: OPENLDAP_BASE, bindDn: `cn=reader,${OPENLDAP_BASE}`, profile: "openldap" },
  { bindPassword: "owned-fixture" });
const ad = () => createHubDirectory({ realm: "corp", url: "ldaps://directory.example.test:636", baseDn: AD_BASE, bindDn: `CN=Reader,${AD_BASE}`, profile: "ad" },
  { bindPassword: "owned-fixture" });
const ldapPerson = (uuid: string, uid: string, name: string) => ({ dn: `uid=${uid},ou=people,${OPENLDAP_BASE}`, entryUUID: uuid, uid, displayName: name, cn: name, mail: `${uid}@example.test` });
const adPerson = (uuid: string, login: string, name: string) => ({ dn: `CN=${name},OU=Staff,${AD_BASE}`, objectGUID: Buffer.from(guidStringToBytes(uuid)!), sAMAccountName: login,
  displayName: name, mail: `${login}@example.test`, userAccountControl: "512", accountExpires: "0" });
beforeEach(() => { f.people = []; f.requests = []; });

describe("OpenLDAP: entryUUID arrives as text", () => {
  it("person search finds people by their entryUUID (grant search was refused: every id came back as bytes)", async () => {
    f.people = [ldapPerson(UUID_1, "alex", "Alex Example"), ldapPerson(UUID_2, "alba", "Alba Example")];
    const directory = openldap();
    const out = await directory.searchGrantPeople!("al", {});
    await directory.close();
    expect(out).toEqual({ ok: true, truncated: false, people: [
      { person: { realm: "lab", objectId: UUID_1 }, login: "alex", displayName: "Alex Example" },
      { person: { realm: "lab", objectId: UUID_2 }, login: "alba", displayName: "Alba Example" }] });
    expect(f.requests).toEqual([{ paged: false, binary: [] }]);
  });
  it("the people index keeps everyone the user filter admits, by entryUUID (it left every one out)", async () => {
    f.people = [ldapPerson(UUID_1, "alex", "Alex Example"), ldapPerson(UUID_2, "alba", "Alba Example")];
    const directory = openldap();
    const out = await directory.readIndexPeople!({ all: true }, 100);
    await directory.close();
    expect(out.ok && out.people.map(p => [p.objectId, p.login])).toEqual([[UUID_1, "alex"], [UUID_2, "alba"]]);
    expect(f.requests).toEqual([{ paged: true, binary: [] }]);
  });
});

describe("AD: objectGUID still arrives as bytes", () => {
  it("person search and the people index read the binary GUID", async () => {
    f.people = [adPerson(UUID_1, "alex", "Alex Example")];
    const directory = ad();
    const found = await directory.searchGrantPeople!("al", {});
    const index = await directory.readIndexPeople!({ all: true }, 100);
    await directory.close();
    expect(found.ok && found.people.map(p => [p.person.objectId, p.login])).toEqual([[UUID_1, "alex"]]);
    expect(index.ok && index.people.map(p => [p.objectId, p.login])).toEqual([[UUID_1, "alex"]]);
    expect(f.requests).toEqual([{ paged: false, binary: ["objectGUID"] }, { paged: true, binary: ["objectGUID"] }]);
  });
});
