/**
 * M-5075: what the setup form may learn about this computer's own network, so it can ask one question instead of six: the addresses a Hub
 * can listen on here, and whether one entered name leads to one of them. For the AgEnD computer's own sign-in only (web-http.ts).
 * One lookup by the system's resolver per call; no connection is made, and an address that isn't this computer's is never handed back.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { networkInterfaces } from "node:os";

type Interfaces = ReturnType<typeof networkInterfaces>;
/**
 * `here`: this computer's address in `listen`. `this-computer`: only a loopback address was entered. `self`: the name exists, but on this
 * computer it leads to loopback (its own name often does), so the address isn't known. `elsewhere`, `unresolved`: as they say.
 */
export type HubAddressPlace = { place: "here" | "this-computer"; listen: string } | { place: "self" | "elsewhere" | "unresolved" };
export interface HubAddressDeps { interfaces?: () => Interfaces; resolve?: (host: string) => Promise<string[]>; deadlineMs?: number }

const MAX_ADDRESSES = 12;
/** Bridges that containers and virtual machines make: nobody else reaches a Hub there. */
const VIRTUAL = /^(?:docker|br-|veth|virbr|cni|flannel)/;
const loopback = (a: string) => /^127\./.test(a) || a === "::1" || /^::ffff:127\./i.test(a);
const linkLocal = (a: string) => /^169\.254\./.test(a) || /^fe[89ab]/i.test(a);

/** This computer's addresses that others can use, IPv4 first; no interface names. */
export function hubListenAddresses(interfaces: Interfaces = networkInterfaces()): string[] {
  const found = Object.entries(interfaces).flatMap(([name, list]) => VIRTUAL.test(name) ? [] : list ?? [])
    .filter(a => !a.internal && isIP(a.address) && !loopback(a.address) && !linkLocal(a.address)).map(a => a.address);
  return [...new Set(found)].sort((a, b) => isIP(a) - isIP(b)).slice(0, MAX_ADDRESSES);
}

/**
 * The system's lookup can't be cancelled and holds one of the process's four shared worker threads until it really returns, long after our
 * deadline when a resolver doesn't answer. So at most this many are out at once; with that many out, another name is `unresolved` at once.
 */
const MAX_LOOKUPS = 2;
let lookups = 0;
const systemLookup = async (host: string) => (await lookup(host, { all: true })).map(a => a.address);

export async function hubAddressPlace(host: string, deps: HubAddressDeps = {}): Promise<HubAddressPlace> {
  // Every address of this computer counts here, a virtual one too: somebody may have named it on purpose.
  const own = new Set(Object.values((deps.interfaces ?? networkInterfaces)()).flatMap(list => (list ?? []).map(a => a.address)));
  if (host === "localhost" || isIP(host) && loopback(host)) return { place: "this-computer", listen: isIP(host) ? host : "127.0.0.1" };
  if (isIP(host)) return own.has(host) ? { place: "here", listen: host } : { place: "elsewhere" };
  if (lookups >= MAX_LOOKUPS) return { place: "unresolved" };
  lookups++;
  // Counted until it settles, not until the deadline.
  const asked = (async () => (deps.resolve ?? systemLookup)(host))().finally(() => { lookups--; });
  asked.catch(() => {});
  let timer: ReturnType<typeof setTimeout> | undefined;
  let answers: string[];
  try {
    answers = await Promise.race([asked, new Promise<never>((_, reject) => { timer = setTimeout(() => reject(Error("lookup deadline")), deps.deadlineMs ?? 2000); })]);
  } catch { return { place: "unresolved" }; }
  finally { if (timer) clearTimeout(timer); }
  const listen = answers.filter(a => !loopback(a) && own.has(a)).sort((a, b) => isIP(a) - isIP(b))[0];
  if (listen) return { place: "here", listen };
  if (!answers.length) return { place: "unresolved" };
  return { place: answers.every(loopback) ? "self" : "elsewhere" };
}
