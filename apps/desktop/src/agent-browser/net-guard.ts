/**
 * Which addresses an agent's browser is kept away from in the "private addresses" experiment: this computer, the
 * local network, and the address ranges that are never a public website.
 *
 * It judges an IP address, never a name: a name is resolved first, and the connection is then made to the very
 * address that was judged (forward-proxy.ts). Judging the name and letting the browser resolve it again would be
 * the DNS-rebinding hole.
 */
import { isIP } from "node:net";

const inRange = (value: number, base: number, bits: number): boolean => (value >>> (32 - bits)) === (base >>> (32 - bits));
const v4 = (a: number, b: number, c: number, d: number): number => ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;

/** IPv4 ranges that are not the public internet (RFC 1122, 1918, 3927, 5737, 6598, 6890 and multicast). */
const PRIVATE_V4: ReadonlyArray<[number, number, string]> = [
  [v4(0, 0, 0, 0), 8, "this network"],
  [v4(10, 0, 0, 0), 8, "private"],
  [v4(100, 64, 0, 0), 10, "carrier-grade NAT"],
  [v4(127, 0, 0, 0), 8, "loopback"],
  [v4(169, 254, 0, 0), 16, "link-local"],
  [v4(172, 16, 0, 0), 12, "private"],
  [v4(192, 0, 0, 0), 24, "protocol assignments"],
  [v4(192, 0, 2, 0), 24, "documentation"],
  [v4(192, 168, 0, 0), 16, "private"],
  [v4(198, 18, 0, 0), 15, "benchmarking"],
  [v4(198, 51, 100, 0), 24, "documentation"],
  [v4(203, 0, 113, 0), 24, "documentation"],
  [v4(224, 0, 0, 0), 4, "multicast"],
  [v4(240, 0, 0, 0), 4, "reserved"],
];

function parseV4(text: string): number | null {
  const parts = text.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) return null;
    const byte = Number(part);
    if (byte > 255) return null;
    value = ((value << 8) | byte) >>> 0;
  }
  return value;
}

/** The 16 bytes of an IPv6 address in its usual text forms, or null. */
function parseV6(text: string): number[] | null {
  let source = text;
  const zone = source.indexOf("%");
  if (zone !== -1) source = source.slice(0, zone);
  // An IPv4 tail (::ffff:1.2.3.4) becomes its two 16-bit groups.
  const lastColon = source.lastIndexOf(":");
  const tail = source.slice(lastColon + 1);
  if (tail.includes(".")) {
    const four = parseV4(tail);
    if (four === null) return null;
    source = `${source.slice(0, lastColon + 1)}${(four >>> 16).toString(16)}:${(four & 0xffff).toString(16)}`;
  }
  const halves = source.split("::");
  if (halves.length > 2) return null;
  const groups = (part: string): string[] => (part === "" ? [] : part.split(":"));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 2 ? missing < 1 : missing !== 0) return null;
  const all = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...rest];
  const bytes: number[] = [];
  for (const group of all) {
    if (!/^[0-9a-fA-F]{1,4}$/.test(group)) return null;
    const value = parseInt(group, 16);
    bytes.push(value >> 8, value & 0xff);
  }
  return bytes.length === 16 ? bytes : null;
}

/**
 * Why `address` is not a public internet address, or null when it is one. Anything that is not an IP address at all
 * is refused too ("not an address"): the caller must resolve names first.
 */
export function privateAddressReason(address: string): string | null {
  const kind = isIP(address);
  if (kind === 4) {
    const value = parseV4(address);
    if (value === null) return "not an address";
    for (const [base, bits, why] of PRIVATE_V4) if (inRange(value, base, bits)) return why;
    return null;
  }
  if (kind === 6) {
    const bytes = parseV6(address);
    if (bytes === null) return "not an address";
    const zeros = (count: number): boolean => bytes.slice(0, count).every(byte => byte === 0);
    if (zeros(16)) return "unspecified";
    if (zeros(15) && bytes[15] === 1) return "loopback";
    // IPv4 inside IPv6 (mapped ::ffff:a.b.c.d, the old compatible form, and NAT64 64:ff9b::/96): judged as that IPv4 address.
    const embedded = `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
    if (zeros(10) && bytes[10] === 0xff && bytes[11] === 0xff) return privateAddressReason(embedded) ?? null;
    if (zeros(12)) return "IPv4-compatible";
    if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes.slice(4, 12).every(byte => byte === 0)) return privateAddressReason(embedded) ?? null;
    if ((bytes[0]! & 0xfe) === 0xfc) return "unique local";
    if (bytes[0] === 0xfe && (bytes[1]! & 0xc0) === 0x80) return "link-local";
    if (bytes[0] === 0xff) return "multicast";
    if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return "documentation";
    return null;
  }
  return "not an address";
}
