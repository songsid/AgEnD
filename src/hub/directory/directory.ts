/**
 * The Hub's directory client (S-43). The mounted Hub may reuse service-bound TLS sockets for
 * sign-in searches and eligibility reads. Every search still goes to the directory.
 *
 * Transport rules:
 * - ldaps:// only (decision 7e5b8a8f); the certificate is verified against the configured CA (or Node's roots) and the
 *   host name, always. A plain ldap:// socket is never created: createConnection refuses outright.
 * - One TLS connection per client. ldapts would otherwise reconnect transparently after a drop; a broken socket
 *   is discarded. Never replay an operation or a password on a replacement socket.
 * - The library is imported lazily, so it never loads while the Hub is off.
 *
 * Passwords: the user's password is used for exactly one bind and is never stored, logged or returned. An empty
 * password is refused before the network (to LDAP it would be an unauthenticated bind that "succeeds").
 */
import { ServicePool } from "./service-pool.js";
import { GRANT_RESOLVE_MAX } from "./types.js";
import { validPeopleQuery } from "../people-query.js";
import { isIP } from "node:net";
import { X509Certificate } from "node:crypto";
import { AD_EXTENDED_DN, MAX_POLICY_MEMBERSHIPS, extendedGroupIds, type DirectoryFailure, type PolicyGroupLookup, type PolicyGroupFacts, type PolicyGroupSearch } from "./groups.js";
import * as net from "node:net";
import * as tls from "node:tls";
import type { Client as LdapClient, Control, Entry, Filter } from "ldapts";
import { HubDirectoryConfigError, resolveDirectoryConfig, type ResolvedDirectoryConfig } from "./config.js";
import { PROFILES, escapeFilterValue, isDisabled, objectIdMatch, readObjectId, readText, readTextList } from "./profiles.js";
import type { DirectoryPerson, DirectoryLookupResult, Eligibility, HubDirectory, IndexPeopleRead, IndexPerson, InitializationLookupResult, PersonKey, SignInResult, RoomGroupRoster } from "./types.js";

export interface HubDirectorySecrets {
  /** The service account's password (resolved by the caller from the Hub's secret store). */
  readonly bindPassword: string;
}

export interface HubDirectoryDiagnostic {
  readonly op: "sign-in" | "eligibility" | "initialization-lookup" | "pairing-owner-lookup" | "grant-recipient-lookup" | "device-code-lookup" | "group-lookup" | "group-membership" | "group-search" | "person-search" | "room-group-members" | "index-read";
  readonly outcome: string;
  /** The underlying error's message, for the technical log. Never contains a password. */
  readonly error?: string;
  /** M-2724: for a group call, which step failed. */
  readonly failure?: DirectoryFailure;
  /** M-3993: for the people-index read, the step that ended it (a fixed code, never a DN, name or server text). */
  readonly step?: IndexReadStep;
  /** M-3993: continuation references the people-index read skipped (counts only). */
  readonly referencesSkipped?: number;
  /** M-3993: the thrown error's class name only (e.g. IncompleteDirectoryResult), safe for the host log. */
  readonly errorName?: string;
  /** M-3993: entries the people-index read left out (no usable id, or outside the base). */
  readonly entriesSkipped?: number;
}
export type IndexReadStep = "bad-scope" | "connect" | "group-lookup" | "group-not-unique" | "group-not-security" | "member-read" | "everyone-read" | "deadline" | "closed" | "unsupported" | "too-many";

export interface HubDirectoryOptions {
  readonly poolServiceReads?: boolean;
  /** Called once per refused or failed operation. */
  readonly onDiagnostic?: (event: HubDirectoryDiagnostic) => void;
  /** Test seam for expiry checks. */
  readonly now?: () => number;
  /** Internal settings proof only: normal TLS checks PLUS the exact leaf confirmed for a changed target/trust. */
  readonly expectedServerFingerprint?: string;
}

class InsecureTransportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InsecureTransportError";
  }
}

function membershipFilter(groupDn: string, includeNested = false): string {
  const attribute = includeNested ? "memberOf:1.2.840.113556.1.4.1941:" : "memberOf";
  return `(${attribute}=${escapeFilterValue(groupDn)})`;
}

/** Compare base RDN boundaries, tolerating formatting after commas without splitting escaped commas. */
function withinGroupBase(dn: string, base: string): boolean {
  const parts = (text: string): string[] => {
    const out: string[] = []; let part = "", escaped = false;
    for (const c of text) {
      if (c === "," && !escaped) { out.push(part.trimStart().toLowerCase()); part = ""; }
      else part += c;
      escaped = c === "\\" && !escaped;
    }
    out.push(part.trimStart().toLowerCase()); return out;
  };
  const child = parts(dn), parent = parts(base);
  return child.length > parent.length && parent.every((rdn, i) => rdn.length > 0 && child[child.length - parent.length + i] === rdn);
}

type Ldapts = typeof import("ldapts");
let ldaptsModule: Promise<Ldapts> | undefined;
function loadLdapts(): Promise<Ldapts> {
  ldaptsModule ??= import("ldapts").then(m => { noteLdaptsErrorClasses(m); return m; });
  return ldaptsModule;
}
/**
 * M-3993: the class of an error for the host log, from a fixed list (ldapts's error classes, ours, the built-ins), keyed by
 * prototype. Never the error's own `name`, which anyone can set to any text.
 */
const errorClasses = new Map<object, string>([[Error.prototype, "Error"], [TypeError.prototype, "TypeError"], [RangeError.prototype, "RangeError"],
  [SyntaxError.prototype, "SyntaxError"]]);
function noteLdaptsErrorClasses(m: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(m)) {
    if (typeof value === "function" && value.prototype instanceof Error && /^[A-Z][A-Za-z0-9]{0,63}$/.test(key)) errorClasses.set(value.prototype, key);
  }
}
export function errorClassName(err: unknown): string {
  if (!(err instanceof Error)) return "non-error";
  return errorClasses.get(Object.getPrototypeOf(err) as object) ?? "other";
}

const LOGIN_MAX = 256;
const PASSWORD_MAX = 1024;
// A login is matched by the directory, not parsed by us; refuse only what can never be a login.
const LOGIN_SHAPE = /^[^\u0000-\u001f\u007f\s](?:[^\u0000-\u001f\u007f]*[^\u0000-\u001f\u007f\s])?$/;

function validLogin(login: unknown): login is string {
  return typeof login === "string" && login.length > 0 && login.length <= LOGIN_MAX && LOGIN_SHAPE.test(login);
}

function validPassword(password: unknown): password is string {
  return typeof password === "string" && password.length > 0 && password.length <= PASSWORD_MAX && !password.includes("\u0000");
}

/** One verified-TLS LDAP connection that refuses to reconnect. */
class Session {
  private connections = 0;
  private tlsSocket: tls.TLSSocket | undefined;

  private constructor(
    private readonly cfg: ResolvedDirectoryConfig,
    readonly client: LdapClient,
  ) {}

  static async open(cfg: ResolvedDirectoryConfig, expectedServerFingerprint?: string): Promise<Session> {
    const { Client } = await loadLdapts();
    let session: Session | undefined;
    const tlsOptions = (): tls.ConnectionOptions => ({
      ...(cfg.caPem !== undefined ? { ca: cfg.caPem } : {}),
      rejectUnauthorized: true,
      minVersion: "TLSv1.2",
      host: cfg.host,
      ...(isIP(cfg.host) ? {} : { servername: cfg.host }),
      checkServerIdentity: (name, cert) => {
        const error = tls.checkServerIdentity(name, cert);
        if (error) return error;
        if (expectedServerFingerprint && (!cert.raw || new X509Certificate(cert.raw).fingerprint256.replace(/:/g, "").toUpperCase() !== expectedServerFingerprint)) {
          return new InsecureTransportError("hub directory: the confirmed server certificate changed");
        }
        return undefined;
      },
    });
    const client = new Client({
      url: cfg.url,
      timeout: cfg.timeoutMs,
      connectTimeout: cfg.timeoutMs,
      strictDN: true,
      autoRebind: false,
      // Never a plaintext socket, whatever the URL parsing inside the library decides.
      createConnection: (() => {
        throw new InsecureTransportError("hub directory: refusing a plaintext LDAP connection");
      }) as typeof net.connect,
      // Verification settings come from here only; anything the library passes is ignored.
      createSecureConnection: (() => {
        session!.claimConnection();
        const socket = tls.connect({ ...tlsOptions(), port: cfg.port });
        session!.tlsSocket = socket;
        return socket;
      }) as typeof tls.connect,
    });
    session = new Session(cfg, client);
    return session;
  }

  private claimConnection(): void {
    this.connections += 1;
    if (this.connections > 1) throw new InsecureTransportError("hub directory: connection lost; refusing to reconnect within one operation");
  }

  /** Throws unless the live connection is the one verified TLS socket this session made. */
  private assertSecure(): void {
    const s = this.tlsSocket;
    if (!s || s.destroyed || !s.authorized || !s.encrypted || this.connections !== 1 || !this.client.isConnected) {
      throw new InsecureTransportError("hub directory: no verified TLS connection; refusing to send credentials");
    }
  }

  healthy(): boolean {
    try {
      this.assertSecure();
      const socket = this.tlsSocket!;
      return socket.readable && socket.writable && Date.parse(socket.getPeerCertificate().valid_to) > Date.now();
    } catch { return false; }
  }

  async bind(dn: string, password: string): Promise<void> {
    // ldapts connects lazily inside bind(): a fresh session's first bind opens the socket through
    // createSecureConnection above (verified TLS, or no connection at all), and the bind is written only after
    // 'secureConnect'. A session that already has a socket must still be on that one verified socket.
    if (this.connections > 0) this.assertSecure();
    await this.client.bind(dn, password);
    this.assertSecure();
  }

  async search(filter: string | Filter, attributes: string[], binary: readonly string[], scope: "sub" | "base" = "sub", base = this.cfg.baseDn, controls?: Control[], complete = false): Promise<Entry[]> {
    this.assertSecure();
    const { searchEntries, searchReferences } = await this.client.search(base, {
      scope,
      filter,
      attributes,
      explicitBufferAttributes: [...binary],
      sizeLimit: 2,
      derefAliases: "never",
    }, controls);
    // M-2724: AD answers every subtree search at a domain root with continuation references (its DNS-zone and Configuration
    // partitions). An entry found by objectGUID — unique in the forest — is the whole answer whatever else is referenced; only a
    // conclusion of absence (nothing found) needs a result with no part elsewhere.
    if (complete && searchReferences?.length && searchEntries.length === 0) throw new IncompleteDirectoryResult();
    return searchEntries;
  }
  async groupPrefix(q: string): Promise<Entry[]> {
    this.assertSecure();
    const literal = escapeFilterValue(q);
    const { searchEntries } = await this.client.search(this.cfg.baseDn, {
      scope: "sub", derefAliases: "never", sizeLimit: 20, timeLimit: 5,
      filter: `(&(objectCategory=group)(groupType:1.2.840.113556.1.4.803:=2147483648)(|(cn=${literal}*)(sAMAccountName=${literal}*)))`,
      attributes: ["objectGUID", "cn", "distinguishedName"], explicitBufferAttributes: ["objectGUID"],
    });
    // Suggestions never establish absence/eligibility. Continuation references are not followed.
    return searchEntries;
  }
  async personPrefix(q: string, attributes: readonly string[], binary: readonly string[]): Promise<Entry[]> {
    this.assertSecure(); const literal = escapeFilterValue(q);
    const { searchEntries } = await this.client.search(this.cfg.baseDn, {
      scope: "sub", derefAliases: "never", sizeLimit: 20, timeLimit: 5,
      filter: `(&${this.cfg.userFilter}(|(displayName=${literal}*)(cn=${literal}*)(${this.cfg.loginAttribute}=${literal}*)))`,
      attributes: [...attributes], explicitBufferAttributes: [...binary],
    });
    return searchEntries; // Feedback only; referrals are never followed or interpreted as an absence proof.
  }
  async roomMembers(dn: string, attributes: readonly string[], binary: readonly string[], includeNested = false): Promise<Entry[]> {
    return this.pagedPeople(`(&${this.cfg.userFilter}${membershipFilter(dn, includeNested)})`, attributes, binary, 4096);
  }
  /** A complete paged read of user entries, or an error: over `cap` throws TooManyEntries, a referral is incomplete. */
  async pagedPeople(filter: string, attributes: readonly string[], binary: readonly string[], cap: number, timeLimit = 5): Promise<Entry[]> {
    return (await this.pagedPeopleRead(filter, attributes, binary, cap, timeLimit, "partitions")).entries;
  }
  /**
   * M-3993: the same paged read with a rule for continuation references. Active Directory answers every subtree search
   * based at a domain root with references to its DomainDnsZones, ForestDnsZones and Configuration partitions, which
   * hold no people; treating those as "incomplete" failed every such read on a real AD.
   * - "partitions" (the room roster, a completeness snapshot, M-2724): those partition references are skipped; any other
   *   reference (a child domain, another naming context that can hold people) still makes the read incomplete.
   * - "skip" (the people-search index, suggestions only): every reference is skipped.
   * References are counted, never followed.
   */
  async pagedPeopleRead(filter: string, attributes: readonly string[], binary: readonly string[], cap: number, timeLimit: number,
    references: "partitions" | "skip"): Promise<{ entries: Entry[]; referencesSkipped: number }> {
    this.assertSecure(); const entries: Entry[] = []; let referencesSkipped = 0;
    // sizeLimit=0 makes ldapts refuse SizeLimitExceeded instead of silently accepting capped entries.
    // Paging bounds each response; the deadline and total cap bound this complete snapshot operation.
    for await (const page of this.client.searchPaginated(this.cfg.baseDn, { scope: "sub", derefAliases: "never", sizeLimit: 0, timeLimit,
      paged: { pageSize: 100 }, filter, attributes: [...attributes], explicitBufferAttributes: [...binary] })) {
      this.assertSecure();
      for (const ref of page.searchReferences) {
        if (references === "partitions" && !isPeoplelessPartitionReference(ref, this.cfg.baseDn)) throw new IncompleteDirectoryResult();
        referencesSkipped++;
      }
      if (entries.length + page.searchEntries.length > cap) throw new TooManyEntries();
      entries.push(...page.searchEntries);
    }
    return { entries, referencesSkipped };
  }
  abort(): void { this.tlsSocket?.destroy(); }

  async close(physical = false): Promise<void> {
    const socket = this.tlsSocket;
    const settled = physical && socket && !socket.closed ? new Promise<void>(resolve => socket.once("close", () => resolve())) : Promise.resolve();
    try {
      await this.client.unbind();
    } catch {
      /* already closed */
    }
    if (physical) { socket?.destroy(); await settled; }
  }
}

/** M-2724: nothing found, but part of the subtree lives elsewhere: absence is not proven. */
/**
 * M-3993: a continuation reference to one of AD's naming contexts that never hold user objects, directly under a search
 * base that is a domain root (only DC= RDNs): DC=DomainDnsZones,<base>, DC=ForestDnsZones,<base>, CN=Configuration,<base>,
 * or CN=Schema,CN=Configuration,<base>. The whole DN is compared (from the reference URL, ldap://host/<DN>?…), never a
 * prefix; anything unparsable, escaped, quoted or multi-valued never equals one of them, so a roster read stays incomplete.
 */
export function isPeoplelessPartitionReference(url: unknown, baseDn: string): boolean {
  if (typeof url !== "string" || url.length > 4096) return false;
  const m = /^ldaps?:\/\/[^/]*\/([^?]*)/i.exec(url.trim());
  if (!m) return false;
  let dn: string;
  try { dn = decodeURIComponent(m[1]!); } catch { return false; }
  const ref = plainRdns(dn), base = plainRdns(baseDn);
  if (!ref || !base || !base.every(rdn => rdn.startsWith("dc="))) return false;
  const head = ref.slice(0, ref.length - base.length);
  if (head.length < 1 || !base.every((rdn, i) => ref[head.length + i] === rdn)) return false;
  const shape = head.join(",");
  return shape === "dc=domaindnszones" || shape === "dc=forestdnszones" || shape === "cn=configuration" || shape === "cn=schema,cn=configuration";
}
/**
 * A DN as lower-cased `type=value` RDNs, or undefined when a part is not `type=value`. Escapes, quotes and multi-valued
 * RDNs are left as text: a partition matches only by exact equality with the fixed names and the base RDNs, which never
 * contain them in the AD naming contexts, so such a DN never matches.
 */
function plainRdns(dn: string): string[] | undefined {
  if (!dn || dn.length > 4096) return undefined;
  const out: string[] = [];
  for (const part of dn.split(",")) {
    const m = /^\s*([A-Za-z][A-Za-z0-9-]*)\s*=\s*(\S(?:.*\S)?)\s*$/.exec(part);
    if (!m) return undefined;
    out.push(`${m[1]!.toLowerCase()}=${m[2]!.toLowerCase()}`);
  }
  return out;
}
class IncompleteDirectoryResult extends Error { constructor() { super("incomplete group result"); this.name = "IncompleteDirectoryResult"; } }
class TooManyEntries extends Error { constructor() { super("more entries than the cap"); this.name = "TooManyEntries"; } }
/** M-2724: the service account's own sign-in (bind) was refused, as opposed to the connection or the lookup. */
class ServiceBindError extends Error {
  constructor(readonly cause: unknown) {
    // The cause's own words stay in the message (the technical log, and sign-in's certificate wording read it).
    super(`service account bind failed: ${cause instanceof Error ? `${cause.name}: ${cause.message}` : String(cause)}`); this.name = "ServiceBindError";
  }
}
for (const [cls, name] of [[InsecureTransportError, "InsecureTransportError"], [IncompleteDirectoryResult, "IncompleteDirectoryResult"],
  [TooManyEntries, "TooManyEntries"], [ServiceBindError, "ServiceBindError"]] as const) errorClasses.set(cls.prototype, name);
const UNREACHABLE_CODES = new Set(["ECONNREFUSED", "ETIMEDOUT", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ECONNRESET", "EPIPE"]);
const failureOfOne = (err: unknown): DirectoryFailure | undefined => {
  if (!err || typeof err !== "object") return undefined;
  const e = err as { code?: unknown; name?: unknown; message?: unknown };
  const code = typeof e.code === "string" ? e.code : "", name = typeof e.name === "string" ? e.name : "", message = typeof e.message === "string" ? e.message : "";
  if (/CERT|SELF_SIGNED|ALTNAME|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER/.test(code) || /certificate|self.signed/i.test(message)) return "certificate";
  if (UNREACHABLE_CODES.has(code) || /timeout|timed out|connection (?:closed|lost|reset)|socket hang up/i.test(`${name} ${message}`)) return "unreachable";
  return undefined;
};
/** Which step failed (M-2724): a transport or certificate problem wins over the step it happened in. */
export function directoryFailure(err: unknown): DirectoryFailure {
  const inner = err instanceof ServiceBindError ? err.cause : err;
  const transport = failureOfOne(inner) ?? failureOfOne((inner as { cause?: unknown } | null)?.cause);
  if (transport) return transport;
  return err instanceof ServiceBindError ? "service-sign-in" : "lookup";
}

export function createHubDirectory(config: unknown, secrets: HubDirectorySecrets, options: HubDirectoryOptions = {}): HubDirectory {
  const cfg = resolveDirectoryConfig(config);
  const expectedServerFingerprint = options.expectedServerFingerprint?.replace(/:/g, "").toUpperCase();
  if (expectedServerFingerprint !== undefined && !/^[0-9A-F]{64}$/.test(expectedServerFingerprint)) throw new HubDirectoryConfigError("hub directory: invalid server fingerprint");
  if (!secrets || typeof secrets.bindPassword !== "string" || !validPassword(secrets.bindPassword)) {
    throw new HubDirectoryConfigError("hub directory: the service account password is missing");
  }
  const bindPassword = secrets.bindPassword;
  const shape = PROFILES[cfg.profile];
  const now = options.now ?? Date.now;
  const attributes = [shape.idAttribute, cfg.loginAttribute, "displayName", "cn", "mail", shape.departmentAttribute, "memberOf", ...shape.statusAttributes];
  const report = (op: HubDirectoryDiagnostic["op"], outcome: string, error?: unknown, failure?: DirectoryFailure, step?: IndexReadStep, errorName?: string) => {
    if (!options.onDiagnostic) return;
    const message = error instanceof Error ? `${error.name}: ${error.message}` : error === undefined ? undefined : String(error);
    try {
      options.onDiagnostic({ op, outcome, ...(message !== undefined ? { error: message } : {}), ...(failure ? { failure } : {}), ...(step ? { step } : {}), ...(errorName ? { errorName } : {}) });
    } catch {
      /* a diagnostic sink never changes the answer */
    }
  };

  const toPerson = (entry: Entry, objectId: string): DirectoryPerson => {
    const displayName = readText(entry, "displayName") ?? readText(entry, "cn");
    const email = readText(entry, "mail");
    const department = readText(entry, shape.departmentAttribute);
    return Object.freeze({
      key: Object.freeze({ realm: cfg.realm, objectId }),
      login: readText(entry, cfg.loginAttribute) ?? "",
      dn: entry.dn,
      ...(displayName !== undefined ? { displayName } : {}),
      ...(email !== undefined ? { email } : {}),
      ...(department !== undefined ? { department } : {}),
      groups: Object.freeze(readTextList(entry, "memberOf")),
    });
  };

  const openService = async (selected = cfg, observe?: (session: Session) => void): Promise<Session> => {
    const session = await Session.open(selected, expectedServerFingerprint);
    observe?.(session);
    try {
      await session.bind(cfg.bindDn, bindPassword);
      return session;
    } catch (err) {
      await session.close();
      throw new ServiceBindError(err);
    }
  };

  // Never share across mounts, trust changes or settings proofs. Bulk, paged and
  // short-timeout searches keep their own sockets and physical close guarantees.
  const pool = options.poolServiceReads && !expectedServerFingerprint ? new ServicePool<Session>() : undefined;
  const acquire = (observe?: (session: Session) => void) =>
    pool ? pool.take(() => openService(cfg, observe)) : openService(cfg, observe);
  const release = (session: Session | undefined, failed: boolean, physical = false) =>
    session && pool ? pool.release(session, failed) : session?.close(physical);

  const findById = async (session: Session, objectId: string): Promise<Entry[]> => {
    const match = objectIdMatch(cfg.profile, objectId);
    if (!match) return [];
    const { AndFilter, EqualityFilter, FilterParser } = await loadLdapts();
    const filter = new AndFilter({ filters: [FilterParser.parseString(cfg.userFilter), new EqualityFilter(match)] });
    return session.search(filter, attributes, shape.binaryAttributes);
  };

  let closed = false;

  type Selection = { ok: true; entry: Entry; objectId: string }
    | { ok: false; reason: "not-found" | "not-eligible" | "unavailable"; detail?: string };
  // Shared with sign-in so local designation never acquires a weaker identity/eligibility rule.
  const selectLogin = async (service: Session, login: string, signInAliases = false): Promise<Selection> => {
    let found = await service.search(`(&${cfg.userFilter}(${cfg.loginAttribute}=${escapeFilterValue(login)}))`, attributes, shape.binaryAttributes);
    // AD aliases are a sign-in convenience only. Never guess from an email local-part, retry a password,
    // or fall back after an ambiguous/disabled primary match. Keep the configured user filter and size limit.
    if (!closed && found.length === 0 && signInAliases && cfg.profile === "ad") {
      const literal = escapeFilterValue(login);
      found = await service.search(`(&${cfg.userFilter}(|(userPrincipalName=${literal})(mail=${literal})))`, attributes, shape.binaryAttributes);
    }
    if (closed) return { ok: false, reason: "unavailable" };
    if (found.length === 0) return { ok: false, reason: "not-found" };
    if (found.length !== 1) return { ok: false, reason: "unavailable", detail: "the login matches more than one entry" };
    const entry = found[0]!, objectId = readObjectId(cfg.profile, entry);
    if (!objectId) return { ok: false, reason: "unavailable", detail: `the entry has no usable ${shape.idAttribute}` };
    if (isDisabled(cfg.profile, entry, now())) return { ok: false, reason: "not-eligible" };
    return { ok: true, entry, objectId };
  };
  const recheck = async (service: Session, entry: Entry, objectId: string, expectedLogin?: string): Promise<InitializationLookupResult> => {
    const again = await findById(service, objectId), current = again.length === 1 ? again[0] : undefined;
    if (closed || !current || readObjectId(cfg.profile, current) !== objectId
      || current.dn.toLowerCase() !== entry.dn.toLowerCase()
      || (expectedLogin !== undefined && readText(current, cfg.loginAttribute)?.toLowerCase() !== expectedLogin.toLowerCase())) return { ok: false, reason: "unavailable" };
    if (isDisabled(cfg.profile, current, now())) return { ok: false, reason: "not-eligible" };
    return { ok: true, person: toPerson(current, objectId) };
  };

  const lookup = async (login: string, operation: "initialization-lookup" | "pairing-owner-lookup" | "grant-recipient-lookup" | "device-code-lookup"): Promise<DirectoryLookupResult> => {
    if (closed) return { ok: false, reason: "unavailable" };
    if (!validLogin(login)) return { ok: false, reason: "bad-input" };
    let service: Session | undefined;
    try {
      service = await openService();
      const byAlias = operation === "device-code-lookup";
      const selected = await selectLogin(service, login, byAlias);
      if (!selected.ok) return { ok: false, reason: selected.reason };
      // Re-read by immutable id; a rename, deletion or replacement never retargets the selected identity.
      return await recheck(service, selected.entry, selected.objectId, byAlias ? undefined : login);
    } catch (err) {
      // Server-supplied exception text can repeat a login or DN; diagnostics stay bounded.
      const certificate = err instanceof Error && /certificate|self.signed|verify/i.test(err.message);
      report(operation, "unavailable", certificate ? "directory certificate verification failed" : "directory lookup failed");
      return { ok: false, reason: "unavailable" };
    } finally { await service?.close(); }
  };

  const groupSupport = cfg.profile === "ad" && cfg.port === 636;
  const securityGroup = (entry: Entry): boolean => {
    const raw = readText(entry, "groupType");
    const n = raw !== undefined && /^-?\d{1,11}$/.test(raw) ? Number(raw) : NaN;
    return Number.isInteger(n) && n >= -2147483648 && n <= 4294967295 && ((n >>> 0) & 0x80000000) !== 0;
  };
  const groupEntry = (entry: Entry, expectedId?: string) => {
    const id = readObjectId("ad", entry);
    return id && (!expectedId || id === expectedId) && securityGroup(entry) ? id : undefined;
  };

  return {
    realm: cfg.realm,
    ...(groupSupport ? { groupPolicy: "ad-direct-guid" as const } : {}),

    async searchPolicyGroups(q: string): Promise<PolicyGroupSearch> {
      if (!groupSupport) return { ok: false, reason: "unsupported" };
      if (closed || typeof q !== "string" || q.length < 2 || q.length > 64 || /[\u0000-\u001f\u007f]/.test(q)) return { ok: false, reason: "unknown" };
      let service: Session | undefined, expired = false;
      const deadline = setTimeout(() => { expired = true; service?.abort(); }, 5000); deadline.unref();
      try {
        service = await openService({ ...cfg, timeoutMs: Math.min(cfg.timeoutMs, 5000) }, current => {
          service = current;
          if (expired) { current.abort(); throw new InsecureTransportError("group search deadline"); }
        });
        if (closed || expired) return { ok: false, reason: "unknown", failure: "unreachable" };
        const entries = await service.groupPrefix(q);
        if (closed || expired || entries.length > 20) return { ok: false, reason: "unknown" };
        const groups: Array<{ objectId: string; cn: string; dn: string }> = [], seen = new Set<string>();
        for (const entry of entries) {
          const objectId = readObjectId("ad", entry), cn = readText(entry, "cn"), dn = readText(entry, "distinguishedName") ?? entry.dn;
          if (!objectId || !cn || cn.length > 256 || /[\u0000-\u001f\u007f]/.test(cn) || !dn || dn.length > 1024
            || /[\u0000-\u001f\u007f]/.test(dn) || !withinGroupBase(dn, cfg.baseDn) || seen.has(objectId)) return { ok: false, reason: "unknown" };
          seen.add(objectId); groups.push({ objectId, cn, dn });
        }
        // ldapts accepts capped size-limit replies but does not expose their status; reaching 20 is conservatively truncated.
        return { ok: true, groups, truncated: entries.length === 20 };
      } catch (err) { const failure = expired ? "unreachable" : directoryFailure(err); report("group-search", "unknown", undefined, failure); return { ok: false, reason: "unknown", failure }; }
      finally { clearTimeout(deadline); await service?.close(true); }
    },
    async roomGroupMembers(key: PersonKey, includeNested = false): Promise<RoomGroupRoster> {
      const who = key && Object.freeze({ realm: key.realm, objectId: key.objectId });
      if (!groupSupport) return { ok: false, reason: "unsupported" };
      if (closed || !who || who.realm !== cfg.realm || !objectIdMatch("ad", who.objectId)) return { ok: false, reason: "unknown" };
      let service: Session | undefined, expired = false;
      const deadline = setTimeout(() => { expired = true; service?.abort(); }, 5000); deadline.unref();
      try {
        service = await openService({ ...cfg, timeoutMs: Math.min(cfg.timeoutMs, 5000) }, current => {
          service = current; if (expired) { current.abort(); throw new InsecureTransportError("room group deadline"); }
        });
        const { AndFilter, EqualityFilter, FilterParser } = await loadLdapts();
        const filter = new AndFilter({ filters: [FilterParser.parseString("(objectClass=group)"), new EqualityFilter(objectIdMatch("ad", who.objectId)!)] });
        const attrs = ["objectGUID", "groupType", "cn"], found = await service.search(filter, attrs, ["objectGUID"], "sub", cfg.baseDn, undefined, true);
        if (!found.length) return { ok: false, reason: "not-found" };
        const entry = found[0]!, name = readText(entry, "cn");
        if (found.length !== 1 || !groupEntry(entry, who.objectId) || !withinGroupBase(entry.dn, cfg.baseDn) || !name || name.length > 256 || /[\u0000-\u001f\u007f]/.test(name)) return { ok: false, reason: "unknown" };
        const members = await service.roomMembers(entry.dn, attributes, shape.binaryAttributes, includeNested), people: DirectoryPerson[] = [], seen = new Set<string>();
        for (const member of members) {
          const id = readObjectId(cfg.profile, member);
          if (!id || seen.has(id) || !withinGroupBase(member.dn, cfg.baseDn)) return { ok: false, reason: "unknown" };
          seen.add(id); if (!isDisabled(cfg.profile, member, now())) people.push(toPerson(member, id));
        }
        const again = await service.search(filter, attrs, ["objectGUID"], "base", entry.dn, undefined, true);
        if (closed || expired || again.length !== 1 || !groupEntry(again[0]!, who.objectId) || again[0]!.dn.toLowerCase() !== entry.dn.toLowerCase()) return { ok: false, reason: "unknown" };
        return { ok: true, group: { key: who, name }, people };
      } catch { report("room-group-members", "unknown"); return { ok: false, reason: "unknown" }; }
      finally { clearTimeout(deadline); await service?.close(true); }
    },
    async readIndexPeople(scope, cap): Promise<IndexPeopleRead> {
      // M-3975: search suggestions only. Every grant, sign-in and check still reads the live directory by immutable id.
      // M-3993: every way this read ends without a list says which step, in the host log (fixed codes; no DN or name).
      const fail = (step: IndexReadStep, err?: unknown, reason: "unknown" | "unsupported" | "too-many" = "unknown"): IndexPeopleRead => {
        report("index-read", reason, undefined, err === undefined ? undefined : directoryFailure(err), step,
          err === undefined ? undefined : errorClassName(err));
        return { ok: false, reason };
      };
      if (closed) return fail("closed");
      if (!Number.isSafeInteger(cap) || cap < 1 || cap > 20_000) return fail("bad-scope");
      const groups = "groups" in scope ? scope.groups : undefined;
      if (groups && !groupSupport) return fail("unsupported", undefined, "unsupported");
      if (groups && (groups.length > 64 || groups.some(key => !key || key.realm !== cfg.realm || !objectIdMatch("ad", key.objectId)))) return fail("bad-scope");
      let service: Session | undefined, expired = false;
      const deadline = setTimeout(() => { expired = true; service?.abort(); }, 120_000); deadline.unref();
      const fields = [shape.idAttribute, cfg.loginAttribute, "displayName", "cn", "mail", shape.departmentAttribute, ...shape.statusAttributes];
      let step: IndexReadStep = "connect", referencesSkipped = 0, skippedEntries = 0;
      try {
        service = await openService(cfg, current => { service = current; if (expired) { current.abort(); throw new InsecureTransportError("index read deadline"); } });
        const people = new Map<string, IndexPerson>();
        let missingGroups = 0;
        const read = async (filter: string, at: IndexReadStep) => {
          step = at;
          const r = await service!.pagedPeopleRead(filter, fields, shape.binaryAttributes, cap * 2, 60, "skip");
          referencesSkipped += r.referencesSkipped; return r.entries;
        };
        const take = (entries: readonly Entry[]): boolean => {
          for (const entry of entries) {
            const objectId = readObjectId(cfg.profile, entry);
            // An entry without a usable id, or outside the base, is left out (counted), never a reason to fail the list.
            if (!objectId || !withinGroupBase(entry.dn, cfg.baseDn)) { skippedEntries++; continue; }
            if (people.has(objectId) || isDisabled(cfg.profile, entry, now())) continue;
            const login = readText(entry, cfg.loginAttribute) ?? "", displayName = (readText(entry, "displayName") ?? readText(entry, "cn") ?? login).trim();
            const email = readText(entry, "mail")?.trim(), department = readText(entry, shape.departmentAttribute)?.trim();
            const plain = (v: string | undefined) => v === undefined || (v.length <= 256 && !/[\u0000-\u001f\u007f]/.test(v));
            if (!login || !plain(login) || !displayName || !plain(displayName) || !plain(email) || !plain(department)) continue;
            people.set(objectId, Object.freeze({ objectId, login, displayName, ...(email ? { email } : {}), ...(department ? { department } : {}) }));
            if (people.size > cap) throw new TooManyEntries();
          }
          return true;
        };
        if (!groups) {
          take(await read(cfg.userFilter, "everyone-read"));
        } else {
          const { AndFilter, EqualityFilter, FilterParser } = await loadLdapts();
          for (const key of groups) {
            // The group is found by its immutable GUID each time; a renamed group keeps its members, a deleted one has none.
            const filter = new AndFilter({ filters: [FilterParser.parseString("(objectClass=group)"), new EqualityFilter(objectIdMatch("ad", key.objectId)!)] });
            step = "group-lookup";
            const found = await service.search(filter, ["objectGUID", "groupType", "cn"], ["objectGUID"], "sub", cfg.baseDn, undefined, true);
            if (!found.length) { missingGroups++; continue; }
            const entry = found[0]!;
            if (found.length !== 1) return fail("group-not-unique");
            if (!groupEntry(entry, key.objectId) || !withinGroupBase(entry.dn, cfg.baseDn)) return fail("group-not-security");
            take(await read(`(&${cfg.userFilter}${membershipFilter(entry.dn, key.includeNested)})`, "member-read"));
            if (key.includeNested) {
              const again = await service.search(filter, ["objectGUID", "groupType"], ["objectGUID"], "base", entry.dn, undefined, true);
              if (again.length !== 1 || !groupEntry(again[0]!, key.objectId) || again[0]!.dn.toLowerCase() !== entry.dn.toLowerCase()) return fail("group-not-unique");
            }
          }
        }
        if (closed) return fail("closed");
        if (expired) return fail("deadline");
        if (referencesSkipped || skippedEntries) {
          try { options.onDiagnostic?.({ op: "index-read", outcome: "ok", referencesSkipped, ...(skippedEntries ? { entriesSkipped: skippedEntries } : {}) }); } catch { /* never changes the answer */ }
        }
        return { ok: true, people: Object.freeze([...people.values()]), missingGroups };
      } catch (err) {
        if (err instanceof TooManyEntries) return fail("too-many", undefined, "too-many");
        return fail(expired ? "deadline" : step, err);
      } finally { clearTimeout(deadline); await service?.close(true); }
    },
    async resolvePolicyGroup(dn: string): Promise<PolicyGroupLookup> {
      if (!groupSupport) return { ok: false, reason: "unsupported" };
      if (closed) return { ok: false, reason: "unknown" };
      if (typeof dn !== "string" || !/^[^\u0000-\u001f\u007f]{1,1024}$/.test(dn)
        || !withinGroupBase(dn, cfg.baseDn)) return { ok: false, reason: "invalid" };
      let service: Session | undefined;
      try {
        service = await openService();
        const attrs = ["objectGUID", "groupType"];
        const found = await service.search("(objectClass=group)", attrs, ["objectGUID"], "base", dn, undefined, true);
        if (closed || found.length > 1) return { ok: false, reason: "unknown" };
        const entry = found[0];
        if (!entry) return { ok: false, reason: "not-found" };
        if (!withinGroupBase(entry.dn, cfg.baseDn)) return { ok: false, reason: "invalid" };
        const id = groupEntry(entry);
        if (!id) return { ok: false, reason: "not-security-group" };
        const { AndFilter, EqualityFilter, FilterParser } = await loadLdapts();
        const filter = new AndFilter({ filters: [FilterParser.parseString("(objectClass=group)"), new EqualityFilter(objectIdMatch("ad", id)!)] });
        const again = await service.search(filter, attrs, ["objectGUID"], "sub", cfg.baseDn, undefined, true);
        if (closed || again.length !== 1 || !groupEntry(again[0]!, id) || again[0]!.dn.toLowerCase() !== entry.dn.toLowerCase()) return { ok: false, reason: "unknown" };
        return { ok: true, group: Object.freeze({ key: Object.freeze({ realm: cfg.realm, objectId: id }), dn: again[0]!.dn }) };
      } catch (err) { const failure = directoryFailure(err); report("group-lookup", "unknown", undefined, failure); return { ok: false, reason: "unknown", failure }; }
      finally { await service?.close(); }
    },

    async checkPolicyGroup(key: PersonKey): Promise<PolicyGroupLookup> {
      const who = key && Object.freeze({ realm: key.realm, objectId: key.objectId });
      if (!groupSupport) return { ok: false, reason: "unsupported" };
      if (closed || !who || who.realm !== cfg.realm || !objectIdMatch("ad", who.objectId)) return { ok: false, reason: "unknown" };
      let service: Session | undefined;
      try {
        service = await openService();
        const { AndFilter, EqualityFilter, FilterParser } = await loadLdapts();
        const filter = new AndFilter({ filters: [FilterParser.parseString("(objectClass=group)"), new EqualityFilter(objectIdMatch("ad", who.objectId)!)] });
        const attrs = ["objectGUID", "groupType"];
        const found = await service.search(filter, attrs, ["objectGUID"], "sub", cfg.baseDn, undefined, true);
        if (closed || found.length > 1) return { ok: false, reason: "unknown" };
        const entry = found[0];
        if (!entry) return { ok: false, reason: "not-found" };
        if (!withinGroupBase(entry.dn, cfg.baseDn) || !groupEntry(entry, who.objectId)) return { ok: false, reason: "not-security-group" };
        const again = await service.search(filter, attrs, ["objectGUID"], "base", entry.dn, undefined, true);
        if (closed || again.length !== 1 || !groupEntry(again[0]!, who.objectId) || again[0]!.dn.toLowerCase() !== entry.dn.toLowerCase()) return { ok: false, reason: "unknown" };
        return { ok: true, group: Object.freeze({ key: who, dn: again[0]!.dn }) };
      } catch (err) { const failure = directoryFailure(err); report("group-lookup", "unknown", undefined, failure); return { ok: false, reason: "unknown", failure }; }
      finally { await service?.close(); }
    },

    async readPolicyGroups(key: PersonKey, nestedGroupIds: readonly string[] = []): Promise<PolicyGroupFacts> {
      // Capture caller-owned identity before any await; later replacement cannot retarget a result.
      const who = key && Object.freeze({ realm: key.realm, objectId: key.objectId });
      if (!groupSupport || closed || !who || who.realm !== cfg.realm || !objectIdMatch("ad", who.objectId)) return { kind: "unknown" };
      if (!Array.isArray(nestedGroupIds) || nestedGroupIds.length > MAX_POLICY_MEMBERSHIPS || nestedGroupIds.some(id => !objectIdMatch("ad", id))) return { kind: "unknown" };
      const requested = [...new Set(nestedGroupIds)];
      let service: Session | undefined, opening: Session | undefined, failed = false, expired = false;
      const deadline = requested.length ? setTimeout(() => { expired = true; (service ?? opening)?.abort(); }, 5000).unref() : undefined;
      try {
        service = await acquire(current => {
          opening = current;
          if (expired) { current.abort(); throw new IncompleteDirectoryResult(); }
        });
        if (expired || closed) throw new IncompleteDirectoryResult();
        const { Control, AndFilter, EqualityFilter, FilterParser } = await loadLdapts();
        class ExtendedDn extends Control {
          constructor() { super(AD_EXTENDED_DN, { critical: true }); }
          protected override writeControl(writer: import("ldapts").BerWriter): void {
            // LDAP controlValue OCTET STRING contains SEQUENCE { Flags INTEGER(1) }.
            writer.writeBuffer(Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01]), 0x04);
          }
        }
        const filter = new AndFilter({ filters: [FilterParser.parseString(cfg.userFilter), new EqualityFilter(objectIdMatch("ad", who.objectId)!)] });
        const found = await service.search(filter, attributes, ["objectGUID"], "sub", cfg.baseDn, [new ExtendedDn()], true);
        if (closed || expired || found.length > 1) return { kind: "unknown" };
        const entry = found[0], observedAt = now();
        if (!entry) return { kind: "ineligible", person: who, reason: "gone", observedAt };
        if (readObjectId("ad", entry) !== who.objectId) return { kind: "unknown" };
        if (isDisabled("ad", entry, observedAt)) return { kind: "ineligible", person: who, reason: "disabled", observedAt };
        const groups = extendedGroupIds(entry);
        if (!groups) return { kind: "unknown" };
        if (!requested.length) return Object.freeze({ kind: "complete", person: who, groups, observedAt });
        // Extended-DN controls can decorate the entry DN itself. Obtain the plain DN by the same GUID.
        const user = await service.search(filter, attributes, shape.binaryAttributes, "sub", cfg.baseDn, undefined, true);
        if (user.length !== 1 || readObjectId("ad", user[0]!) !== who.objectId || !withinGroupBase(user[0]!.dn, cfg.baseDn)
          || isDisabled("ad", user[0]!, now())) return { kind: "unknown" };
        const userDn = user[0]!.dn;
        const nestedGroups: string[] = [];
        for (const id of requested) {
          const byGroup = new AndFilter({ filters: [FilterParser.parseString("(objectClass=group)"), new EqualityFilter(objectIdMatch("ad", id)!)] });
          const fields = ["objectGUID", "groupType"];
          const matches = await service.search(byGroup, fields, ["objectGUID"], "sub", cfg.baseDn, undefined, true);
          const group = matches[0];
          if (matches.length !== 1 || !group || !groupEntry(group, id) || !withinGroupBase(group.dn, cfg.baseDn)) return { kind: "unknown" };
          const inChain = new AndFilter({ filters: [filter, FilterParser.parseString(membershipFilter(group.dn, true))] });
          const people = await service.search(inChain, attributes, shape.binaryAttributes, "base", userDn, undefined, true);
          if (people.length > 1 || people.some(p => readObjectId("ad", p) !== who.objectId || p.dn.toLowerCase() !== userDn.toLowerCase()
            || isDisabled("ad", p, now()))) return { kind: "unknown" };
          const again = await service.search(byGroup, fields, ["objectGUID"], "base", group.dn, undefined, true);
          if (again.length !== 1 || !groupEntry(again[0]!, id) || again[0]!.dn.toLowerCase() !== group.dn.toLowerCase() || closed || expired) return { kind: "unknown" };
          if (people.length) nestedGroups.push(id);
        }
        // A zero-match base search is meaningful only while the same eligible person still owns that DN.
        const current = await service.search(filter, attributes, shape.binaryAttributes, "base", userDn, undefined, true);
        if (closed || expired || current.length !== 1 || readObjectId("ad", current[0]!) !== who.objectId
          || current[0]!.dn.toLowerCase() !== userDn.toLowerCase() || isDisabled("ad", current[0]!, now())) return { kind: "unknown" };
        return Object.freeze({ kind: "complete", person: who, groups, nestedGroups: Object.freeze(nestedGroups.sort()), observedAt });
      } catch (err) { failed = true; const failure = directoryFailure(err); report("group-membership", "unknown", undefined, failure); return { kind: "unknown", failure }; }
      finally { clearTimeout(deadline); await release(service, failed || expired, !!deadline); }
    },

    async close(): Promise<void> {
      closed = true;
      await pool?.close();
    },

    lookupForInitialization(login: string): Promise<InitializationLookupResult> {
      return lookup(login, "initialization-lookup");
    },
    lookupForPairing(login: string): Promise<DirectoryLookupResult> {
      return lookup(login, "pairing-owner-lookup");
    },
    lookupForGrant(login: string): Promise<DirectoryLookupResult> {
      return lookup(login, "grant-recipient-lookup");
    },
    lookupForSignInName(login: string): Promise<DirectoryLookupResult> {
      return lookup(login, "device-code-lookup");
    },
    // One bounded search per admitted picker request, even for a paste. Never use
    // display-name or prefix matches here. Check equality again after LDAP matching.
    async exactGrantPeople(entries, includeDepartment) {
      if (closed || !entries.length || entries.length > GRANT_RESOLVE_MAX || entries.some(s => !validLogin(s))) return { ok: false, reason: "unknown" };
      let service: Session | undefined, expired = false;
      const deadline = setTimeout(() => { expired = true; service?.abort(); }, 5000).unref();
      try {
        service = await openService({ ...cfg, timeoutMs: Math.min(cfg.timeoutMs, 5000) }, current => {
          service = current; if (expired) { current.abort(); throw new InsecureTransportError("person search deadline"); }
        });
        const clauses = entries.map(value => {
          const literal = escapeFilterValue(value);
          return `(${cfg.loginAttribute}=${literal})` + (value.includes("@") ? `(mail=${literal})` : "");
        });
        const { entries: hits } = await service.pagedPeopleRead(`(&${cfg.userFilter}(|${clauses.join("")}))`,
          [shape.idAttribute, cfg.loginAttribute, "displayName", "cn", "mail", ...shape.statusAttributes,
            ...(includeDepartment ? [shape.departmentAttribute] : [])], shape.binaryAttributes, entries.length * 2, 5, "skip");
        if (closed || expired) return { ok: false, reason: "unknown" };
        const rows = entries.map(entry => {
          const needle = entry.toLowerCase();
          const matches = hits.filter(e => withinGroupBase(e.dn, cfg.baseDn) && (readText(e, cfg.loginAttribute)?.toLowerCase() === needle
            || (needle.includes("@") && readTextList(e, "mail").some(m => m.toLowerCase() === needle))));
          const none = { entry, match: "none" as const, people: [] };
          if (!matches.length) return none;
          const e = matches[0]!, objectId = readObjectId(cfg.profile, e), login = readText(e, cfg.loginAttribute);
          const displayName = readText(e, "displayName") || readText(e, "cn") || login;
          const department = includeDepartment ? readText(e, shape.departmentAttribute)?.trim() : undefined;
          if (matches.length !== 1 || !objectId || !login || !displayName || isDisabled(cfg.profile, e, now())
            || [login, displayName, department].some(v => v && (v.length > 256 || /[\u0000-\u001f\u007f]/.test(v)))) {
            return { ...none, accountUnavailable: true as const };
          }
          return { entry, match: "exact" as const, people: [{ person: { realm: cfg.realm, objectId }, login, displayName,
            fromDirectory: true as const, ...(department ? { department } : {}) }] };
        });
        return { ok: true, rows };
      } catch { return { ok: false, reason: "unknown" }; }
      finally { clearTimeout(deadline); await service?.close(true); }
    },
    async searchGrantPeople(q: string, options) {
      if (closed || !validPeopleQuery(q)) return { ok: false as const, reason: "unknown" as const };
      let service: Session | undefined, expired = false;
      const deadline = setTimeout(() => { expired = true; service?.abort(); }, 5000); deadline.unref();
      try {
        service = await openService({ ...cfg, timeoutMs: Math.min(cfg.timeoutMs, 5000) }, current => {
          service = current; if (expired) { current.abort(); throw new InsecureTransportError("person search deadline"); }
        });
        const entries = await service.personPrefix(q, attributes, shape.binaryAttributes);
        if (closed || expired || entries.length > 20) return { ok: false as const, reason: "unknown" as const };
        const people: Array<{ person: PersonKey; login: string; displayName: string; department?: string }> = [], seen = new Set<string>();
        for (const entry of entries) {
          const objectId = readObjectId(cfg.profile, entry);
          if (!objectId || seen.has(objectId) || !withinGroupBase(entry.dn, cfg.baseDn)) return { ok: false as const, reason: "unknown" as const };
          seen.add(objectId); if (isDisabled(cfg.profile, entry, now())) continue;
          const p = toPerson(entry, objectId), displayName = p.displayName || p.login;
          if (!p.login || p.login.length > 256 || displayName.length > 256 || /[\u0000-\u001f\u007f]/.test(p.login + displayName)) return { ok: false as const, reason: "unknown" as const };
          const department = options?.includeDepartment === true ? p.department?.trim() : undefined;
          if (department && (department.length > 256 || /[\u0000-\u001f\u007f]/.test(department))) return { ok: false as const, reason: "unknown" as const };
          people.push({ person: { ...p.key }, login: p.login, displayName, ...(department ? { department } : {}) });
        }
        return { ok: true as const, people, truncated: entries.length === 20 };
      } catch { report("person-search", "unavailable", "directory lookup failed"); return { ok: false as const, reason: "unknown" as const }; }
      finally { clearTimeout(deadline); await service?.close(true); }
    },

    async signIn(login: string, password: string, beforePasswordBind?: (person: PersonKey) => boolean): Promise<SignInResult> {
      if (closed) return { ok: false, reason: "unavailable" };
      if (!validLogin(login) || !validPassword(password)) {
        report("sign-in", "bad-input");
        return { ok: false, reason: "bad-input" };
      }
      let service: Session | undefined, failed = false;
      try {
        service = await acquire();
        const selected = await selectLogin(service, login, true);
        if (!selected.ok) {
          const reason = selected.reason === "not-found" || cfg.profile === "ad" && selected.detail === "the login matches more than one entry" ? "invalid-credentials" : selected.reason;
          report("sign-in", reason, selected.detail);
          return { ok: false, reason };
        }
        const { entry, objectId } = selected;
        // Only the caller's private rate budget sees this unauthenticated selection; no identity is returned on failure.
        if (beforePasswordBind && !beforePasswordBind(Object.freeze({ realm: cfg.realm, objectId }))) {
          return { ok: false, reason: "backpressure" };
        }

        // The password goes to the directory once, on its own connection, for the DN the service search found.
        const user = await Session.open(cfg, expectedServerFingerprint);
        try {
          await user.bind(entry.dn, password);
        } catch (err) {
          const { InvalidCredentialsError } = await loadLdapts();
          if (err instanceof InvalidCredentialsError) {
            report("sign-in", "invalid-credentials");
            return { ok: false, reason: "invalid-credentials" };
          }
          throw err;
        } finally {
          await user.close(true);
        }

        // The bound DN must still be the same object, still enabled (closes a delete/recreate race during the bind).
        const checked = await recheck(service, entry, objectId);
        if (!checked.ok) {
          const reason = checked.reason === "not-eligible" ? "not-eligible" : "unavailable";
          report("sign-in", reason, reason === "unavailable" ? "the entry changed during sign-in" : undefined);
          return { ok: false, reason };
        }
        return checked;
      } catch (err) {
        failed = true;
        // LDAP refuses 3+ exact matches at the bounded search limit. Ambiguity is the same public
        // sign-in refusal as zero matches, not an infrastructure error or an account-enumeration hint.
        const SizeLimitExceededError = (await ldaptsModule?.catch(() => undefined))?.SizeLimitExceededError;
        if (cfg.profile === "ad" && SizeLimitExceededError && err instanceof SizeLimitExceededError) {
          report("sign-in", "invalid-credentials");
          return { ok: false, reason: "invalid-credentials" };
        }
        report("sign-in", "unavailable", err);
        return { ok: false, reason: "unavailable" };
      } finally {
        await release(service, failed);
      }
    },

    async checkEligibility(key: PersonKey): Promise<Eligibility> {
      if (closed) return { eligible: false, reason: "unavailable" };
      if (!key || key.realm !== cfg.realm || typeof key.objectId !== "string" || !objectIdMatch(cfg.profile, key.objectId)) {
        report("eligibility", "gone", "not a person key of this realm");
        return { eligible: false, reason: "gone" };
      }
      let service: Session | undefined, failed = false;
      try {
        service = await acquire();
        const found = await findById(service, key.objectId);
        if (closed) return { eligible: false, reason: "unavailable" };
        if (found.length > 1) {
          report("eligibility", "unavailable", "the object id matches more than one entry");
          return { eligible: false, reason: "unavailable" };
        }
        const entry = found[0];
        if (!entry || readObjectId(cfg.profile, entry) !== key.objectId) {
          report("eligibility", "gone");
          return { eligible: false, reason: "gone" };
        }
        if (isDisabled(cfg.profile, entry, now())) {
          report("eligibility", "disabled");
          return { eligible: false, reason: "disabled" };
        }
        return { eligible: true, person: toPerson(entry, key.objectId) };
      } catch (err) {
        failed = true;
        report("eligibility", "unavailable", err);
        return { eligible: false, reason: "unavailable" };
      } finally {
        await release(service, failed);
      }
    },
  };
}
