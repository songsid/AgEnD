import { compareSemver, installedChannel, isExactVersion, type UpdateChannel } from "./update-check.js";

interface Range { from: string; until: string }
export interface ForcedUpdateTable {
  schema: 1;
  claudeSerious: (Range & { minAgend: string })[];
  codexMinimum: (Range & { minCodex: string })[];
}
export interface ChannelRules { version: string; table: ForcedUpdateTable }
export interface UpdateLookup { target: string; fromChannel: boolean; rules?: ChannelRules }

function object(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

// A tag resolution must be one exact version. Never accept selectors, flags,
// build aliases, loose npm ranges or strings that need trimming.
function version(v: unknown): v is string {
  return typeof v === "string" && v.length <= 80 && /^[0-9][0-9A-Za-z.-]*$/.test(v)
    && v.trim() === v && isExactVersion(v);
}

function ranges<K extends string>(raw: unknown, key: K): raw is (Range & Record<K, string>)[] {
  if (!Array.isArray(raw) || raw.length > 256) return false;
  let end: string | undefined;
  for (const row of raw) {
    if (!object(row) || Object.keys(row).length !== 3 || !version(row.from) || !version(row.until)
        || !version(row[key]) || compareSemver(row.from, row.until) !== -1
        || (end && compareSemver(row.from, end) === -1)) return false;
    end = row.until;
  }
  return true;
}

export function forcedUpdateTable(raw: unknown): ForcedUpdateTable | undefined {
  if (!object(raw) || Object.keys(raw).length !== 3 || raw.schema !== 1
      || !ranges(raw.claudeSerious, "minAgend") || !ranges(raw.codexMinimum, "minCodex")) return;
  return { schema: 1, claudeSerious: raw.claudeSerious, codexMinimum: raw.codexMinimum };
}

/** A version-only reply still supports the ordinary update check. Never use a
 * stable notice on a preview channel as authority for an automatic install. */
export function channelMetadata(stdout: string, channel: UpdateChannel): { version: string; rules?: ChannelRules } {
  let body: unknown;
  try { body = JSON.parse(stdout); } catch { body = stdout.trim(); }
  const value = object(body) ? body.version : body;
  if (!version(value)) throw Error("Invalid npm version response");
  const table = object(body) && object(body.agend) && (installedChannel(value) === channel || installedChannel(value) === "latest")
    ? forcedUpdateTable(body.agend.forcedUpdates) : undefined;
  return table ? { version: value, rules: { version: value, table } } : { version: value };
}

export function matchingRange<T extends Range>(rows: T[], installed: string | null): T | undefined {
  if (!version(installed)) return;
  return rows.find(r => compareSemver(installed, r.from) !== -1 && compareSemver(installed, r.until) === -1);
}
