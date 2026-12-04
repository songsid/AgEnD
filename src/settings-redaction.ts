import { SETTINGS_SECRET_KEY } from "./settings-change.js";
import { KNOWN_BACKENDS } from "./config-validator.js";
import { validCredentialProfileName } from "./runtime-credential-profiles.js";

/**
 * #1490 (row 18): what Settings shows in place of a credential written inline in fleet.yaml (a hand-written
 * `bot_token`, say). #1496 keeps Settings from adding or changing one; this keeps it from reading one back out.
 */
export const REDACTED_SECRET = "[configured - redacted]";

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
/** Sets an own property, even one named `__proto__` (a plain assignment would hit the prototype setter instead). */
const own = (out: Record<string, unknown>, key: string, value: unknown): void => {
  Object.defineProperty(out, key, { value, writable: true, enumerable: true, configurable: true });
};
const credential = (key: string | undefined, value: unknown): value is string =>
  key !== undefined && SETTINGS_SECRET_KEY.test(key) && typeof value === "string" && value !== "";

/** A copy of `value` with every credential-named string replaced by REDACTED_SECRET. */
export function redactInlineSecrets<T>(value: T): T {
  if (Array.isArray(value)) return value.map(item => redactInlineSecrets(item)) as T;
  if (!record(value)) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value)) own(out, key, credential(key, child) ? REDACTED_SECRET : redactInlineSecrets(child));
  return out as T;
}

/**
 * A write built from a redacted read carries REDACTED_SECRET back under a credential-named key: put the value it
 * stands for in its place, from `previous` at the same path, so a save never writes the placeholder over a real
 * credential. A placeholder with no credential behind it (a new key, or one the save moved) is refused: `{ path }`
 * names it. Under any other key the same text is an ordinary string, saved as sent.
 */
export function restoreRedactedSecrets<T>(next: T, previous: unknown): { value: T } | { path: string } {
  const walk = (value: unknown, before: unknown, key: string | undefined, at: string): { value: unknown } | { path: string } => {
    if (value === REDACTED_SECRET && key !== undefined && SETTINGS_SECRET_KEY.test(key)) {
      return credential(key, before) ? { value: before } : { path: at };
    }
    if (Array.isArray(value)) {
      const out: unknown[] = [];
      for (const [index, item] of value.entries()) {
        const step = walk(item, Array.isArray(before) ? before[index] : undefined, undefined, `${at}[${index}]`);
        if ("path" in step) return step;
        out.push(step.value);
      }
      return { value: out };
    }
    if (!record(value)) return { value };
    const out: Record<string, unknown> = {};
    for (const [child, item] of Object.entries(value)) {
      const step = walk(item, record(before) && Object.hasOwn(before, child) ? before[child] : undefined, child, at ? `${at}.${child}` : child);
      if ("path" in step) return step;
      own(out, child, step.value);
    }
    return { value: out };
  };
  return walk(next, previous, undefined, "") as { value: T } | { path: string };
}

const REDACTED = "[redacted]";
/** A key that names a credential anywhere in it (an agent's read only; Settings keeps its exact-name list). */
const AGENT_SECRET_WORD = /token|secret|password|passwd|api_?key|signing_?key|private_?key|credential|cookie/i;
/** Keys whose value is an endpoint: a value there that does not parse as a URL is withheld whole (fail closed). */
const ENDPOINT_KEY = /^(?:url|uri|endpoint|webhook|webhook_url|dsn|href|base_url|api_root)$|_url$|_uri$|_endpoint$/i;
/**
 * Prism #4561 (R1, R2): the one non-secret value at a typed path that the credential word would otherwise hide — the
 * account profile label an agent runs under, which the credential-profiles skill tells agents to read with this tool.
 * Only at `backend_options.<backend>.credential_profile` of an agent or of the defaults (`defaults.` in the settings
 * view), for a known backend, and only a valid profile name (validCredentialProfileName); anything else is redacted.
 */
const KEEP = (path: readonly string[], value: unknown): boolean => {
  const at = path.length === 4 && path[0] === "defaults" ? path.slice(1) : path;
  return at.length === 3 && at[0] === "backend_options" && KNOWN_BACKENDS.includes(at[1]!) && at[2] === "credential_profile"
    && validCredentialProfileName(value);
};
/** A URL's secret parts gone: its userinfo and query, and — for a webhook, whose path is its secret — everything after the host. */
function redactUrl(text: string, wholePath: boolean): string {
  let url: URL;
  try { url = new URL(text); } catch { return REDACTED; }                  // unparsable: fail closed
  if (wholePath) return `${url.protocol}//${url.host}/${REDACTED}`;
  if (!url.username && !url.password && !url.search && !url.hash) return text;
  return `${url.protocol}//${url.username || url.password ? `${REDACTED}@` : ""}${url.host}${url.pathname}${url.search ? `?${REDACTED}` : ""}`;
}

/**
 * M-3694 (S-266; Fable #4561 F1, Prism #4561 R1): what an AGENT may read of the configuration. Settings' own key-name
 * redaction (redactInlineSecrets), then, failing closed:
 * - under a key that names a credential (client_secret, smtp_password, auth, cookies…): the whole value, whatever its
 *   type — a map or a list of credentials goes as one `[redacted]` (only booleans, null and "" stay: they hold none);
 * - every header value (an `Authorization: Bearer …`);
 * - every webhook URL past its host (Discord's and Slack's carry their secret in the path);
 * - any other URL's userinfo (`user:pass@`), query and fragment; a URL-looking text that does not parse, and any
 *   endpoint-named value that is not a plain URL, go whole.
 * Known non-secret values at typed paths (KEEP) stay.
 */
export function redactForAgent<T>(value: T): T {
  const walk = (v: unknown, path: string[], inWebhook: boolean): unknown => {
    const key = path.at(-1);
    if (KEEP(path, v)) return v;
    if (key !== undefined && AGENT_SECRET_WORD.test(key) && v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && v !== REDACTED_SECRET) return REDACTED;
    if (typeof v === "string") {
      if (/^[a-z][a-z0-9+.-]*:\/\//i.test(v)) return redactUrl(v, inWebhook && key === "url");
      if (key !== undefined && ENDPOINT_KEY.test(key) && v !== "") return REDACTED;   // an endpoint that is no plain URL
      return v;
    }
    if (Array.isArray(v)) return v.map((item, index) => walk(item, [...path, String(index)], inWebhook || key === "webhooks"));
    if (!record(v)) return v;
    const out: Record<string, unknown> = {};
    for (const [k, child] of Object.entries(v)) {
      own(out, k, k === "headers" && record(child) ? Object.fromEntries(Object.keys(child).map(h => [h, REDACTED]))
        : k === "headers" && child !== null && child !== undefined ? REDACTED : walk(child, [...path, k], inWebhook));
    }
    return out;
  };
  return walk(redactInlineSecrets(value), [], false) as T;
}
