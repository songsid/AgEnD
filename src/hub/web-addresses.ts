/**
 * M-5838 (#6110): the Hub's other browser addresses, as two lists. Internal ones (`hub.webInternal`) are office names and
 * proxies, with no device gate. External ones (`hub.webAliases`, as before) may face the internet, and each has a switch
 * in `hub.webAliasGates`: "on" asks a new browser for a device pass, "off" was chosen, "unset" was never chosen.
 *
 * No `webAliasGates` key at all is a Hub from before the switch existed: its addresses are "unset", so an update changes
 * nothing. Once the key exists it names every external address, and one it doesn't name counts as "on" (Fable): an address
 * added later is never open by omission. These keys and optional webAliasPreviews are part of the sealed digest. Design: docs/design/hub-device-gate.md.
 */
import { HubWebAliasError, hubPreviewOriginOf, parseHubWebAliases } from "./web-aliases.js";

export type HubVerify = "on" | "off" | "unset";
export interface HubExternalAddress { readonly origin: string; readonly verify: HubVerify; readonly preview?: string }
export interface HubWebAddresses { readonly external: readonly HubExternalAddress[]; readonly internal: readonly string[] }
export type HubEmailState = "ready" | "no-email" | "stopped";

const VERIFY = new Set<unknown>(["on", "off", "unset"]);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});

function lists(external: unknown, internal: unknown, hub: Record<string, unknown>): { external: string[]; internal: string[] } {
  const parse = (list: unknown) => parseHubWebAliases(list, String(hub.webOrigin), String(hub.memberOrigin), hubPreviewOriginOf(hub.webOrigin, hub.web));
  const out = { external: parse(external), internal: parse(internal) }, both = out.internal.find(origin => out.external.includes(origin));
  if (both) throw new HubWebAliasError("other-list", both);
  return out;
}
/** Preview hosts are dedicated even across ports (cookies are scoped to hosts).
 * Never promote a preview name to a sign-in alias or reuse it for a second pair. */
export function previewHostTaken(hub: Record<string, unknown>, origin: string): boolean {
  return Object.values(obj(hub.webAliasPreviews)).some(value =>
    typeof value === "string" && new URL(value).hostname === new URL(origin).hostname);
}

function checked(rows: HubExternalAddress[], internal: string[], hub: Record<string, unknown>): HubWebAddresses {
  if (!rows.some(x => x.preview !== undefined)) return { external: rows, internal };
  const names = new Set([String(hub.webOrigin), String(hub.memberOrigin), ...internal, ...rows.map(x => x.origin)]
    .map(origin => new URL(origin).hostname.replace(/\.$/, "")));
  for (const row of rows) {
    if (row.preview === undefined) continue;
    const [origin] = parseHubWebAliases([row.preview], String(hub.webOrigin), String(hub.memberOrigin));
    if (!origin || origin !== row.preview || origin.length > 300) throw new HubWebAliasError("invalid");
    const name = new URL(origin).hostname;
    if (names.has(name)) throw new HubWebAliasError("preview-host", origin);
    names.add(name);
  }
  return { external: rows, internal };
}
/** The addresses a `hub.*` block holds. Throws HubWebAliasError. */
export function hubWebAddressesOf(raw: unknown): HubWebAddresses {
  const hub = obj(raw), { external, internal } = lists(hub.webAliases, hub.webInternal, hub), gates = hub.webAliasGates;
  if (gates !== undefined && (obj(gates) !== gates || Object.entries(obj(gates)).some(([origin, verify]) => !external.includes(origin) || !VERIFY.has(verify)))) throw new HubWebAliasError("invalid");
  const previews = obj(hub.webAliasPreviews);
  if (hub.webAliasPreviews !== undefined && (previews !== hub.webAliasPreviews ||
    Object.entries(previews).some(([key, value]) => !external.includes(key) || typeof value !== "string"))) throw new HubWebAliasError("invalid");
  return checked(external.map(origin => ({
    origin, verify: gates === undefined ? "unset" : Object.hasOwn(gates as object, origin) ? obj(gates)[origin] as HubVerify : "on",
    ...(Object.hasOwn(previews, origin) ? { preview: previews[origin] as string } : {}),
  })), internal, hub);
}
/** What Settings sent, against what is in force. `email` decides whether a switch may be turned on. */
export function nextHubWebAddresses(input: unknown, raw: unknown, email: HubEmailState): HubWebAddresses {
  const hub = obj(raw), before = hubWebAddressesOf(hub), body = obj(input);
  if (Object.keys(body).sort().join() !== "external,internal" || !Array.isArray(body.external) || body.external.length > 64) throw new HubWebAliasError("not-a-list");
  const rows = body.external.map(row => {
    const r = obj(row);
    if (!["origin,verify", "origin,preview,verify"].includes(Object.keys(r).sort().join()) || !VERIFY.has(r.verify)
      || (Object.hasOwn(r, "preview") && typeof r.preview !== "string")) throw new HubWebAliasError("invalid");
    return r as unknown as HubExternalAddress;
  });
  const next = lists(rows.map(r => r.origin), body.internal, hub), was = new Map(before.external.map(x => [x.origin, x.verify]));
  // Moving a name to the other list goes through removing it first, so losing its gate is never a side effect.
  const moved = next.internal.find(origin => was.has(origin)) ?? next.external.find(origin => before.internal.includes(origin));
  if (moved) throw new HubWebAliasError("other-list", moved);
  const external = next.external.map((origin, i): HubExternalAddress => {
    const verify = rows[i]!.verify, old = was.get(origin);
    if (verify === "on" && old !== "on" && email !== "ready") throw new HubWebAliasError(email, origin);
    // A new address starts with its switch on; without Hub email it can't, and stays undecided until someone chooses.
    if (old === undefined && verify !== (email === "ready" ? "on" : "unset")) throw new HubWebAliasError("choice", origin);
    if (old !== undefined && old !== "unset" && verify === "unset") throw new HubWebAliasError("invalid", origin);
    // Pre-update clients omit the key. Only an explicit empty string clears it.
    const preview = rows[i]!.preview ?? before.external.find(x => x.origin === origin)?.preview;
    return { origin, verify, ...(preview ? { preview } : {}) };
  });
  return checked(external, next.internal, hub);
}
/** The address keys as saved. An empty list has no key, so a Hub without other addresses keeps its digest. */
export function withHubWebAddresses(hub: Record<string, unknown>, next: HubWebAddresses): Record<string, unknown> {
  const out: Record<string, unknown> = { ...hub };
  for (const key of ["webAliases", "webAliasGates", "webInternal", "webAliasPreviews"]) delete out[key];
  if (next.external.length) { out.webAliases = next.external.map(x => x.origin); out.webAliasGates = Object.fromEntries(next.external.map(x => [x.origin, x.verify])); }
  const pairs = next.external.filter(x => x.preview);
  if (pairs.length) out.webAliasPreviews = Object.fromEntries(pairs.map(x => [x.origin, x.preview]));
  if (next.internal.length) out.webInternal = [...next.internal];
  return out;
}
export function hubWebAddressPatches(next: HubWebAddresses): ({ path: string[]; value: unknown } | { path: string[]; remove: true })[] {
  const saved = withHubWebAddresses({}, next);
  return ["webAliases", "webAliasGates", "webInternal", "webAliasPreviews"].map(key => saved[key] === undefined ? { path: ["hub", key], remove: true as const } : { path: ["hub", key], value: saved[key] });
}
/** Every other address the Hub answers sign-in at: one address has one role. */
export const hubOtherOrigins = (raw: unknown): string[] => [obj(raw).webAliases, obj(raw).webInternal].flatMap(list => Array.isArray(list) ? list.filter((x): x is string => typeof x === "string") : []);
/** What a change opened: these leave a security notice wherever it was made. */
export function hubProtectionRemoved(from: HubWebAddresses, to: HubWebAddresses): { readonly gateOff: string[]; readonly internal: string[] } {
  const now = new Map(to.external.map(x => [x.origin.toLowerCase(), x.verify])), had = new Set(from.internal.map(x => x.toLowerCase()));
  return { gateOff: from.external.filter(x => x.verify === "on" && (now.get(x.origin.toLowerCase()) ?? "on") !== "on").map(x => x.origin), internal: to.internal.filter(x => !had.has(x.toLowerCase())) };
}
