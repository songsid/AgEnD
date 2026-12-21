/**
 * SemVer 2.0.0, strictly (https://semver.org/): numeric identifiers without
 * leading zeros, alphanumeric prerelease identifiers containing a non-digit,
 * no empty identifiers. A leading `v` and surrounding space are tolerated, as
 * npm prints them.
 */
const NUM = "(?:0|[1-9]\\d*)";
const PRE_ID = `(?:${NUM}|\\d*[A-Za-z-][0-9A-Za-z-]*)`;
const BUILD_ID = "[0-9A-Za-z-]+";
const SEMVER = new RegExp(`^v?(${NUM})\\.(${NUM})\\.(${NUM})(?:-(${PRE_ID}(?:\\.${PRE_ID})*))?(?:\\+${BUILD_ID}(?:\\.${BUILD_ID})*)?$`);

interface ParsedSemver { core: [string, string, string]; pre: string[] }

export function parseSemver(version: string): ParsedSemver | null {
  const m = SEMVER.exec(version.trim());
  if (!m) return null;
  return { core: [m[1], m[2], m[3]], pre: m[4] ? m[4].split(".") : [] };
}

/** A version npm will accept as an exact version (strict SemVer). */
export function isExactVersion(version: string): boolean {
  return parseSemver(version) !== null;
}

/** A semver prerelease (`x.y.z-<pre>`): a beta (or rc, alpha…) install. Anything that does not parse is not one. */
export function isPrereleaseVersion(version: string): boolean {
  return (parseSemver(version)?.pre.length ?? 0) > 0;
}

/** Two numeric identifiers, exactly at any size: no leading zeros, so the longer is the larger. */
function compareNumeric(a: string, b: string): number {
  if (a.length !== b.length) return a.length < b.length ? -1 : 1;
  return a === b ? 0 : a < b ? -1 : 1;
}

/**
 * Semver order: -1 when a < b, 0 when equal, 1 when a > b; null when either
 * does not parse. A prerelease ranks below its own release (2.1.10-beta.6 <
 * 2.1.10); numeric identifiers compare as exact integers (no float rounding),
 * below alphanumeric ones, which compare in ASCII order.
 */
export function compareSemver(a: string, b: string): number | null {
  const pa = parseSemver(a), pb = parseSemver(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < 3; i++) {
    const order = compareNumeric(pa.core[i], pb.core[i]);
    if (order !== 0) return order;
  }
  if (pa.pre.length === 0 || pb.pre.length === 0) return Math.sign(pb.pre.length - pa.pre.length);
  for (let i = 0; i < Math.min(pa.pre.length, pb.pre.length); i++) {
    const x = pa.pre[i], y = pb.pre[i];
    if (x === y) continue;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) return compareNumeric(x, y);
    if (nx !== ny) return nx ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return Math.sign(pa.pre.length - pb.pre.length);
}
