/** M-5838 (#6110): which address a request came in on. Every name in it must agree; anything unclear is refused. */
import { describe, expect, it } from "vitest";
import { hubAddressOf, isPrivateAddress, isPublicAddress, safeReturnPath, type HubAddressRules, networkOf } from "../src/hub/device-gate/address.js";

const HUB = "https://hub.corp.example.com:8443", OFFICE = "https://office.example.com", OUT = "https://hub.example.org", OPEN = "https://open.example.org";
const rules: HubAddressRules = { webOrigin: HUB, internal: [OFFICE], external: [OUT, OPEN], gated: [OUT] };
const at = (host: string | string[], more: { url?: string; from?: string; headers?: Record<string, string> } = {}, r = rules) => hubAddressOf({ url: more.url ?? "/ui/hub",
  remoteAddress: more.from ?? "192.168.1.20", rawHeaders: [...[host].flat().flatMap(h => h.startsWith(":") ? [":authority", h.slice(1)] : ["Host", h]), ...Object.entries(more.headers ?? {}).flat()] }, r);
const refused = (reason: string) => ({ kind: "refused", reason });

describe("which address", () => {
  it("shows the gate only at an external address with its switch on", () => {
    expect(at("hub.example.org")).toEqual({ kind: "gate", origin: OUT });
    expect(at("open.example.org")).toEqual({ kind: "open" });
    expect(at("hub.corp.example.com:8443")).toEqual({ kind: "open" });
    expect(at("office.example.com", { headers: { "X-Forwarded-For": "10.0.0.9" } })).toEqual({ kind: "open" });
  });
  it("reads a name without case, with the default port, and never with a trailing dot or odd characters", () => {
    for (const name of ["HUB.Example.org", "hub.example.org:443", ":hub.example.org"]) expect(at(name), name).toEqual({ kind: "gate", origin: OUT });
    expect(at("hub.example.org:8443")).toEqual(refused("unlisted"));
    for (const name of ["hub.example.org.", "", "hub.example.org/x", "a@hub.example.org", "hub%2eexample.org", "hub.example.org, x"]) expect(at(name), name).toEqual(refused("names"));
  });
  it("needs every name to agree", () => {
    expect(at([])).toEqual(refused("names"));
    expect(at([":hub.example.org", "hub.example.org"])).toEqual({ kind: "gate", origin: OUT });
    expect(at([":hub.corp.example.com:8443", "hub.example.org"])).toEqual(refused("names"));
    expect(at(["hub.corp.example.com:8443", "hub.example.org"])).toEqual(refused("names"));
    expect(at("hub.corp.example.com:8443", { url: "https://hub.example.org/ui/hub" })).toEqual(refused("names"));
    expect(at("hub.example.org", { url: "https://hub.example.org/ui/hub" })).toEqual({ kind: "gate", origin: OUT });
    for (const url of ["*", "ftp://hub.example.org/", "hub.example.org:443"]) expect(at("hub.example.org", { url }), url).toEqual(refused("names"));
  });
  it("refuses Cloudflare's visitors at an address without a gate", () => {
    for (const header of ["CF-Connecting-IP", "cf-ray"]) for (const host of ["hub.corp.example.com:8443", "office.example.com", "192.168.1.218:8443"])
      expect(at(host, { headers: { [header]: "203.0.113.9" } }), `${header} ${host}`).toEqual(refused("cloudflare"));
    expect(at("hub.example.org", { headers: { "CF-Ray": "x" } })).toEqual({ kind: "gate", origin: OUT });
    expect(at("open.example.org", { headers: { "CF-Ray": "x" } })).toEqual({ kind: "open" });
  });
  it("accepts an unlisted name only as a private IP address, from a private connection, with nothing forwarded", () => {
    for (const from of ["192.168.1.20", "10.2.3.4", "172.31.0.1", "127.0.0.1", "::1", "::ffff:192.168.1.20"]) expect(at("192.168.1.218:8443", { from }), from).toEqual({ kind: "open" });
    expect(at("[::1]:8443", { from: "::1" })).toEqual({ kind: "open" });
    for (const from of ["203.0.113.9", "172.32.0.1", "100.64.0.1", "169.254.1.1", "fd00::1", "fe80::1%eth0", ""]) expect(at("192.168.1.218:8443", { from }), from).toEqual(refused("unlisted"));
    for (const host of ["tunnel.example.net", "localhost:8443", "203.0.113.5", "100.64.0.1"]) expect(at(host), host).toEqual(refused("unlisted"));
    for (const header of ["X-Forwarded-For", "X-Forwarded-Host", "Forwarded", "Via", "X-Real-IP", "True-Client-IP"]) expect(at("192.168.1.218:8443", { headers: { [header]: "10.0.0.1" } }), header).toEqual(refused("unlisted"));
  });
  it("lets an internal address through from the internet, and says so", () => {
    expect(at("hub.corp.example.com:8443", { from: "203.0.113.9" })).toEqual({ kind: "open", publicAt: HUB });
    expect(at("office.example.com", { headers: { "X-Forwarded-For": "203.0.113.9:4711, 10.0.0.1" } })).toEqual({ kind: "open", publicAt: OFFICE });
    expect(at("office.example.com", { headers: { Forwarded: 'for="[2606:4700::1]:80";proto=https' } })).toEqual({ kind: "open", publicAt: OFFICE });
    expect(at("office.example.com", { headers: { "X-Forwarded-For": "10.1.1.1" } })).toEqual({ kind: "open" });
    expect(at("hub.example.org", { from: "203.0.113.9" })).toEqual({ kind: "gate", origin: OUT });
  });
  it("does nothing while no switch is on", () => {
    const off = { ...rules, gated: [] };
    for (const host of ["hub.example.org", "anything.example.net", "", "a b"]) expect(at(host, { from: "203.0.113.9", headers: { "CF-Ray": "x" } }, off)).toEqual({ kind: "open" });
  });
  it("tells private, public and neither apart", () => {
    expect([isPrivateAddress("::ffff:10.0.0.1"), isPublicAddress("::ffff:10.0.0.1")]).toEqual([true, false]);
    for (const ip of ["100.64.0.1", "169.254.0.1", "fd00::1", "fe80::1", "unknown", undefined]) expect([isPrivateAddress(ip), isPublicAddress(ip)], String(ip)).toEqual([false, false]);
    expect(isPublicAddress("8.8.8.8")).toBe(true);
  });
});

it("goes back only to a path on this address", () => {
  for (const path of ["/", "/ui/hub?room=1", "/ui/hub/exposures#x"]) expect(safeReturnPath(path)).toBe(path);
  for (const path of ["//evil.example", "/\\evil.example", "\\\\evil", "https://evil.example", "ui/hub", "/a\r\nSet-Cookie: x", "/" + "a".repeat(3000), "", null, 7]) expect(safeReturnPath(path), String(path).slice(0, 30)).toBe("/");
});
it("counts an IPv6 connection by its /64 and an IPv4 one by its address", () => {
  for (const same of ["2001:db8:1:2::1", "2001:DB8:1:2:ffff:ffff:ffff:ffff", "2001:0db8:0001:0002:0:0:0:9"]) expect(networkOf(same)).toBe("2001:db8:1:2::/64");
  expect(networkOf("2001:db8:1:3::1")).toBe("2001:db8:1:3::/64"); expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0::/64"); expect(networkOf("::1")).toBe("0:0:0:0::/64");
  expect([networkOf("203.0.113.7"), networkOf("::ffff:203.0.113.7")]).toEqual(["203.0.113.7", "203.0.113.7"]);
  expect([networkOf(undefined), networkOf(""), networkOf("made up"), networkOf("something else")]).toEqual(["", "", "other", "other"]);
});
