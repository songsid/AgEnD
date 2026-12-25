/** M-5075: one question about the address. What the setup may learn about this computer's network, and who may ask. No outside name is ever resolved here. */
import { EventEmitter } from "node:events";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { hubAddressPlace, hubListenAddresses } from "../src/hub/init/address.js";
import { handleHubWebInitHttp } from "../src/hub/init/web-http.js";
import { createHubWebInitializer } from "../src/hub/init/web.js";
import { tempDir } from "./support/hub-init-fixtures.js";

const homes: string[] = []; afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
const nic = (address: string, internal = false) => ({ address, internal, family: address.includes(":") ? "IPv6" : "IPv4", netmask: "", mac: "", cidr: null }) as any;
const NETS = { lo: [nic("127.0.0.1", true), nic("::1", true)], eth0: [nic("2001:db8::5"), nic("fe80::1"), nic("192.0.2.10")], wlan0: [nic("198.51.100.7"), nic("169.254.3.4")], docker0: [nic("172.17.0.1")], "br-1a2b": [nic("172.18.0.1")], gone: undefined };
const at = (answers: string[] | Error, host = "hub.example.test") => { const resolve = vi.fn(async () => { if (answers instanceof Error) throw answers; return answers; }); return hubAddressPlace(host, { interfaces: () => NETS, resolve }).then(place => ({ place, asked: resolve.mock.calls.length })); };

describe("this computer's addresses", () => {
  it("only those others can use, IPv4 first, without loopback, link-local or container bridges", () => {
    expect(hubListenAddresses(NETS)).toEqual(["192.0.2.10", "198.51.100.7", "2001:db8::5"]);
    expect(hubListenAddresses({})).toEqual([]);
    expect(hubListenAddresses({ many: Array.from({ length: 40 }, (_, i) => nic(`192.0.2.${i + 1}`)) })).toHaveLength(12);
  });
});
describe("where an entered name leads", () => {
  it.each([
    ["one of this computer's addresses", ["198.51.100.7"], { place: "here", listen: "198.51.100.7" }],
    ["several, one of them here", ["203.0.113.9", "192.0.2.10"], { place: "here", listen: "192.0.2.10" }],
    ["IPv6 and IPv4, both here: IPv4", ["2001:db8::5", "192.0.2.10"], { place: "here", listen: "192.0.2.10" }],
    ["another computer: its address is not told", ["203.0.113.9"], { place: "elsewhere" }],
    ["this computer's own name, which leads to loopback on it", ["127.0.1.1"], { place: "self" }],
    ["no address", [], { place: "unresolved" }],
  ] as const)("%s", async (_name, answers, place) => { expect(await at([...answers])).toEqual({ place, asked: 1 }); });
  it("a name that doesn't resolve, or not in time, says so after one lookup", async () => {
    expect(await at(Error("ENOTFOUND"))).toEqual({ place: { place: "unresolved" }, asked: 1 });
    let end!: (a: string[]) => void; const slow = vi.fn(() => new Promise<string[]>(yes => { end = yes; }));
    expect(await hubAddressPlace("slow.example.test", { interfaces: () => NETS, resolve: slow, deadlineMs: 5 })).toEqual({ place: "unresolved" }); expect(slow).toHaveBeenCalledTimes(1); end([]);
  });
  it("a lookup counts until it has really returned, not until the deadline: with two out, no third is started", async () => {
    const ends: Array<{ yes: (a: string[]) => void; no: (e: Error) => void }> = [], slow = vi.fn(() => new Promise<string[]>((yes, no) => { ends.push({ yes, no }); }));
    const ask = () => hubAddressPlace("slow.example.test", { interfaces: () => NETS, resolve: slow, deadlineMs: 5 });
    expect([await ask(), await ask(), await ask()]).toEqual(Array(3).fill({ place: "unresolved" })); expect(slow).toHaveBeenCalledTimes(2);
    expect((await at(["192.0.2.10"])).asked).toBe(0); expect((await at([], "192.0.2.10")).place).toEqual({ place: "here", listen: "192.0.2.10" });   // an address needs no lookup
    ends[0]!.yes(["192.0.2.10"]); ends[1]!.no(Error("late")); await new Promise(r => setTimeout(r, 0));                                          // both returned, one with an error
    expect(await at(["192.0.2.10"])).toEqual({ place: { place: "here", listen: "192.0.2.10" }, asked: 1 });
  });
  it.each([["192.0.2.10", { place: "here", listen: "192.0.2.10" }], ["172.17.0.1", { place: "here", listen: "172.17.0.1" }], ["203.0.113.9", { place: "elsewhere" }], ["localhost", { place: "this-computer", listen: "127.0.0.1" }], ["127.0.0.1", { place: "this-computer", listen: "127.0.0.1" }], ["::1", { place: "this-computer", listen: "::1" }]] as const)("%s needs no lookup", async (host, place) => { expect(await at(["203.0.113.1"], host)).toEqual({ place, asked: 0 }); });
});

describe("who may ask", () => {
  const drive = async (method: string, path: string, body: unknown, overLink: boolean, control: any) => {
    const req: any = Object.assign(new EventEmitter(), { method, headers: { "content-type": "application/json" }, resume() {}, async *[Symbol.asyncIterator]() { yield Buffer.from(JSON.stringify(body ?? {})); } });
    let status = 0; const res: any = Object.assign(new EventEmitter(), { writeHead: (s: number) => { status = s; } });
    const done = new Promise<any>(yes => { res.end = (b: string) => { res.writableEnded = true; yes(JSON.parse(b)); }; });
    const made = vi.fn(async () => control), owner = { kind: "host-session" as const, ownerKey: {}, sessionId: "s1", authorityEpoch: 1, requestId: "r", current: () => true, ...(overLink ? { overLink: { who: "Alex" } } : {}) };
    expect(handleHubWebInitHttp(req, res, new URL("http://127.0.0.1" + path), { hubSetupSession: () => owner, hubSetup: made })).toBe(true);
    return { answer: await done, status, made: made.mock.calls.length };
  };
  const control = (initialized = false) => ({ inspect: vi.fn(async () => ({ v: 1, initialized, incomplete: false, existingFleet: false })), addresses: vi.fn(() => ["192.0.2.10"]), place: vi.fn(async () => ({ place: "elsewhere" })) });
  const SETUP = "/api/settings/hub/setup";
  it("the setup's own read lists the addresses for this computer's sign-in: not over the fixed link, and not once a Hub is set up", async () => {
    expect((await drive("GET", SETUP, null, false, control())).answer.addresses).toEqual(["192.0.2.10"]);
    for (const [link, set] of [[true, false], [false, true]] as const) { const c = control(set), { answer } = await drive("GET", SETUP, null, link, c); expect(answer).not.toHaveProperty("addresses"); expect(c.addresses).not.toHaveBeenCalled(); }
  });
  it("the lookup: refused over the fixed link before anything is loaded; one plain host name and nothing else", async () => {
    const c = control(), link = await drive("POST", SETUP + "/address", { host: "hub.example.test" }, true, c);
    expect([link.status, link.answer, link.made]).toEqual([403, { error: "host_session_required" }, 0]);
    expect((await drive("POST", SETUP + "/address", { host: "hub.example.test" }, false, c)).answer).toEqual({ place: "elsewhere" });
    for (const body of [{}, { host: "" }, { host: "a".repeat(254) }, { host: "hub.example.test", port: 1 }]) expect((await drive("POST", SETUP + "/address", body, false, c)).status).toBe(400);
    expect(c.place).toHaveBeenCalledTimes(1);
  });
  it("the controller checks the same again: names only, never over the link, and no answer once the session is gone", async () => {
    let live = true; const resolveName = vi.fn(async () => { live = false; return ["192.0.2.10"]; });
    const setup = createHubWebInitializer({ home: (homes.push(tempDir("m5075-")), homes[0]!), readConfig: () => ({}), writeFleet: () => {}, interfaces: () => NETS, resolveName });
    const owner = { kind: "host-session" as const, ownerKey: {}, sessionId: "s1", authorityEpoch: 1, requestId: "r", current: () => live }, link = { ...owner, overLink: { who: "Alex" } };
    expect([setup.addresses(owner).length, setup.addresses(link)]).toEqual([3, []]);
    await expect(setup.place("hub.example.test", link)).rejects.toMatchObject({ code: "denied" });
    for (const host of ["https://hub.example.test", "hub.example.test:443", "a b", "../x"]) await expect(setup.place(host, owner)).rejects.toMatchObject({ code: "invalid" });
    // S-798: "a Hub is set up" as the address list reads it: in the config, or only its keys on disk from a setup that didn't finish.
    for (const made of [(home: string) => writeFileSync(join(home, "fleet.yaml"), "hub:\n  hubId: h1\n"), (home: string) => mkdirSync(join(home, "hub/keys"), { recursive: true })]) {
      const home = tempDir("m5075-"); homes.push(home); made(home); const done = createHubWebInitializer({ home, readConfig: () => ({}), writeFleet: () => {}, interfaces: () => NETS, resolveName });
      expect((await done.inspect(owner)).initialized).toBe(true); await expect(done.place("hub.example.test", owner)).rejects.toMatchObject({ code: "initialized" });
    }
    expect(resolveName).not.toHaveBeenCalled();
    await expect(setup.place("hub.example.test", owner)).rejects.toMatchObject({ code: "denied" });
  });
});
