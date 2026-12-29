/**
 * S3c PR B (S-55): the member's "Connect to a Hub" backend — thin, local-admin wrappers over S1's pairing client
 * (pairing-client.ts beginHubPairing / claimHubPairing, profile.ts HubMemberProfileStore), as Sentinel specified:
 * - The projection says only what is known: paired (from the profile: the Hub key's spkiSha256, its origins; no stored
 *   name in that profile; an optional cosmetic cache supplies its label; the link from S5's lifecycle, else offline), pending (the transcript fingerprint and expiry; the Hub
 *   owner's and administrator's confirmations are the Hub's and unknown here: null), held (a local fact), unpaired.
 *   Never key_changed or revoked inferred from an I/O failure; missing or malformed private state holds, never reads as
 *   unpaired.
 * - The local owner's own fingerprint check is a separate private receipt (localConfirmed), never ownerConfirmed. Its
 *   continuation claims, and claims again only after an exact "pending", within the same generation, fingerprint,
 *   profile digest and expiry — bounded and sequential. Any unknown claim outcome stops and holds (no retry).
 * - cancel invalidates the in-flight generation first, then clears the local pending (no Hub cancellation).
 * - disconnect fences the client, saves a local tombstone (the profile is kept: S1 has no revoke; S5 refuses to
 *   reconnect from a disconnected binding), withdraws every exposure, and answers remote "pending" until the Hub's
 *   administrator revokes the fleet there.
 * State: hub-member/state.json (0600, atomic): { hubId, localConfirmed?, held?, disconnected? }.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { atomicWriteFileSync } from "../../atomic-write.js";
import { ensurePrivateDirectory, privatePath, readPrivateFile } from "../private-files.js";
import { beginHubPairing as realBegin, claimHubPairing as realClaim } from "../pairing-client.js";
import { HubMemberProfileStore, type HubMemberProfile } from "../profile.js";
import { HubMemberWebOriginStore } from "../web-origin.js";
import { readHubDisplayName } from "../display-name.js";
import { HubMemberRelocationStore, knownMemberOrigins } from "../member-origin.js";
/** #3429 B: the member address this Fleet dials now (its confirmed relocations' end); pairing.json's own otherwise. */
const memberAnchor = (home: string, p: HubMemberProfile, digest: string | null): string => {
  if (!digest) return p.hub.memberOrigin;
  const r = new HubMemberRelocationStore(home, p.hub.hubId).read(p, digest);
  return r.kind === "corrupt" ? p.hub.memberOrigin : r.anchor;
};
import { httpsOrigin, type HubConnectError, type HubPairingHold, type HubPairingView } from "../../hub-pairing-summary.js";
import { companyBindingSettled, type CompanyBindingMarker } from "../join/local-journal.js";
export { httpsOrigin, pairingSummary } from "../../hub-pairing-summary.js";

export type { HubConnectError, HubPairingHold, HubPairingView } from "../../hub-pairing-summary.js";
interface MemberState { retryReconnect?: { hubId: string; profile: string; identity: string }; hubId?: string; companyJoin?: CompanyBindingMarker; localConfirmed?: { digest: string; at: number }; held?: HubPairingHold; disconnected?: { at: number };
  /** Bindings disconnected and started over: never reconnected automatically (their profiles are kept: S1 has no revoke). */
  retired?: Array<{ hubId: string; profile: string | null }> }

const STATE = "hub-member/state.json";
const HUB_ID = /^[0-9a-f-]{36}$/;
/** The code's shape S1 accepts (pairing-client.ts): checked here only to say "code" rather than "refused". */
const CODE = /^[a-f0-9]{12}$/;

export interface HubMemberPairingDeps {
  home: string;
  notices?(): import("./pairing-notices.js").HubPairingNoticeController | null;
  /** S5's client lifecycle (absent: offline). */
  externalAddresses?(digest: string): import("../types.js").HubExternalLinks | undefined;
  link?(profileDigest?: string | null): "online" | "offline";
  /** M-3887 S3: the Hub's restart notice for this binding while it is still due; null otherwise. */
  hubRestart?(profileDigest?: string | null): { version: string; expectedBy: number } | null;
  /** A composition hold (S5), if any. */
  hold?(profileDigest?: string | null): HubPairingHold | null;
  /** S5: stop and fence the member client now (synchronous). */
  fence?(): void;
  /** S3c: withdraw every exposure locally (saved before it returns). */
  withdrawAll?(): Promise<void> | void;
  /**
   * M-2921 (spec 1.3, S1 member.leave): tell the Hub this Fleet is leaving, over the live member link, before the fence
   * closes it — only when the Hub takes it (member-leave-v1 + welcome-caps-v1; the member client decides). No ack: true
   * once sent. Waited on at most LEAVE_WAIT_MS; offline, refused, slow or a throw: the disconnect goes on without it
   * (the Hub then lists the Fleet as offline until it is removed there). Given the exact pairing being disconnected
   * (boundHub()): S1's HubRuntime.memberLeave(expected) sends only for that saved profile on its current link.
   */
  leave?(expected: { hubId: string; binding: string }): Promise<boolean> | boolean;
  /** Whether hub_member is still on (S5; absent: on). The claim loop stops the moment it is off. */
  enabled?(): boolean;
  /**
   * S5 (dev-claude): told synchronously after the binding changed and was saved — a claim's profile saved (paired), a
   * disconnect's tombstone, a cancel / Start over / abandonment. S5 then fences, closes and rebuilds the member service
   * only for currentBinding(home). A throw here is S5's own; the change stands.
   */
  bindingChanged?(): void;
  now?(): number;
  pollMs?: number; maxPolls?: number;
  sleep?(ms: number): Promise<void>;
  begin?: typeof realBegin; claim?: typeof realClaim;
  profiles?(home: string, hubId: string): Pick<HubMemberProfileStore, "readProfile" | "readPending" | "profileDigest" | "clearPending">;
}

export function createHubMemberPairingApi(deps: HubMemberPairingDeps) {
  const now = () => (deps.now ?? Date.now)();
  const begin = deps.begin ?? realBegin, claim = deps.claim ?? realClaim;
  const profiles = deps.profiles ?? ((home: string, hubId: string) => new HubMemberProfileStore(home, hubId));
  let generation = 0, leaving = false;
  // #3115 r1 P4: an unknown claim outcome is held in memory too — a failed save of the hold must not reopen a retry.
  let unknown: { hubId: string } | null = null;
  const read = (): MemberState => {
    if (!existsSync(join(deps.home, STATE))) return {};
    const s = JSON.parse(readPrivateFile(deps.home, STATE)) as MemberState;      // malformed: throws (held "unsaved")
    if (!s || typeof s !== "object" || (s.hubId !== undefined && !HUB_ID.test(s.hubId))) throw new Error("state");
    return s;
  };
  const write = (s: MemberState) => {
    const dir = ensurePrivateDirectory(deps.home, "hub-member");
    if (existsSync(join(deps.home, STATE))) privatePath(deps.home, STATE);          // an existing one: owned, private, no symlink
    atomicWriteFileSync(join(dir, "state.json"), `${JSON.stringify(s)}\n`, { mode: 0o600 });
  };
  /** #3115 r2: the exact pairing a disconnect is confirmed for — its hub and saved profile (a re-pair is another). */
  const bindingIdOf = (hubId: string, store: { profileDigest(): string | null }) => {
    const d = store.profileDigest();
    return d ? createHash("sha256").update(JSON.stringify(["agend-hub-binding-v1", hubId, d])).digest("hex") : null;
  };
  const boundHub = (): { hubId: string; binding: string | null } | null => {
    try { const h = read().hubId; return h ? { hubId: h, binding: bindingIdOf(h, profiles(deps.home, h)) } : null; } catch { return null; }
  };
  const changed = () => { try { deps.bindingChanged?.(); } catch { /* S5's own failure */ } };
  const files = (hubId: string) => ({ pairing: existsSync(join(deps.home, "hub-member", hubId, "pairing.json")), pending: existsSync(join(deps.home, "hub-member", hubId, "pending.json")) });

  function view(): HubPairingView {
    let s: MemberState;
    try { s = read(); } catch { return { state: "held", hold: "unsaved" }; }
    if (!s.hubId) {
      // No state yet: a member home with Hub files but no state is not "unpaired" (held), an empty one is.
      let dirs: string[] = [];
      try { dirs = existsSync(join(deps.home, "hub-member")) ? readdirSync(join(deps.home, "hub-member")).filter((d) => HUB_ID.test(d) && !(s.retired ?? []).some((r) => r.hubId === d) && (files(d).pairing || files(d).pending)) : []; } catch { return { state: "held", hold: "unsaved" }; }
      return dirs.length ? { state: "held", hold: "unsaved" } : { state: "unpaired" };
    }
    const store = profiles(deps.home, s.hubId), f0 = files(s.hubId);
    // A retired binding's own profile (unchanged since it was retired) is not this pairing's: as if absent.
    let retiredProfile = false;
    try { const r = (s.retired ?? []).find((x) => x.hubId === s.hubId); retiredProfile = !!r && f0.pairing && store.profileDigest() === r.profile; } catch { return { state: "held", hold: "unsaved" }; }
    const f = { pairing: f0.pairing && !retiredProfile, pending: f0.pending };
    let origin: string | undefined;
    const memHold = unknown && unknown.hubId === s.hubId ? "unknown_outcome" as const : null;
    try {
      if (f.pairing) {
        const p = store.readProfile();
        origin = p.hub.memberOrigin;
        const binding = bindingIdOf(s.hubId, store) ?? undefined;
        if (s.disconnected) return { state: "held", hold: "disconnected", memberOrigin: origin, hubId: s.hubId, binding };
        // #3115 r2: a saved profile whose claim never finished settling (the local receipt or the pending claim still
        // there) is not a pairing yet — for every reader, after a restart too: held, never paired.
        const unfinished = !!s.localConfirmed || f.pending || s.companyJoin && !companyBindingSettled(deps.home, s.companyJoin, s.hubId, store.profileDigest()) ? "unknown_outcome" as const : null;
        const held = memHold ?? s.held ?? unfinished ?? deps.hold?.(store.profileDigest()) ?? null;
        if (held) return { state: "held", hold: held, memberOrigin: origin, hubId: s.hubId, binding };
        // M-2901: the Hub's current web address when it told this Fleet (verified against the pinned issuer key), else the
        // one it paired with — every link this Fleet's pages build to the Hub (open, who may ask, the switcher) follows it.
        return { state: "paired", binding, hub: { hubId: p.hub.hubId, name: readHubDisplayName(deps.home, p), memberOrigin: memberAnchor(deps.home, p, store.profileDigest()), webOrigin: new HubMemberWebOriginStore(deps.home, s.hubId).effective(p, knownMemberOrigins(deps.home, p, store.profileDigest())), fingerprint: { kind: "hub-key", digest: p.hub.spkiSha256 } },
          ...(() => {
            const digest = store.profileDigest();
            const link = deps.link?.(digest) === "online" ? "online" as const : "offline" as const;
            const restart = link === "offline" ? deps.hubRestart?.(store.profileDigest()) ?? null : null;
            const externalAddresses = link === "online" && digest ? deps.externalAddresses?.(digest) : undefined;
            return { link, ...(externalAddresses ? { externalAddresses } : {}), ...(restart ? { hubRestart: { version: restart.version, expectedBy: restart.expectedBy } } : {}) };
          })() };
      }
      if (f.pending) {
        const p = store.readPending();
        origin = p.hub.memberOrigin;
        const held = memHold ?? s.held ?? deps.hold?.() ?? (p.expiresAt <= now() ? "expired" : null);
        if (held) return { state: "held", hold: held, memberOrigin: origin, hubId: s.hubId };
        return { state: "pending", memberOrigin: origin, fingerprint: { kind: "pairing", digest: p.fingerprint }, expiresAt: p.expiresAt, ownerConfirmed: null, adminApproved: null,
          localConfirmed: s.localConfirmed?.digest === p.fingerprint };
      }
    } catch { return { state: "held", hold: "unsaved", ...(origin ? { memberOrigin: origin } : {}) }; }
    if (memHold ?? s.held) return { state: "held", hold: (memHold ?? s.held)! };
    return { state: "unpaired" };
  }

  /** The local owner's claim loop: one generation, exact "pending" only, bounded and sequential; anything else holds. */
  async function poll(gen: number, hubId: string, digest: string): Promise<void> {
    const store = profiles(deps.home, hubId), expected = store.profileDigest();
    // #3115 r1 P1: the loop outlives the Settings request that started it. Its authority is the owner's saved local
    // receipt for exactly this fingerprint (revocable: cancel, disconnect, a hold or hub_member off end it), never
    // that request's execution, which closes when the change is applied.
    const consent = () => { try { const st = read(); return st.hubId === hubId && st.localConfirmed?.digest === digest && !st.disconnected && !st.held; } catch { return false; } };
    const live = () => gen === generation && !unknown && (deps.enabled?.() ?? true) && consent();
    for (let i = 0; i < (deps.maxPolls ?? 120); i++) {
      if (!live()) return;
      let r: { status: "pending" | "paired" };
      try { r = await claim({ home: deps.home, hubId, approvedFingerprint: digest, expectedProfileDigest: expected, current: live }); }
      catch {
        if (gen === generation) { unknown = { hubId }; try { write({ ...read(), held: "unknown_outcome" }); } catch { /* the memory hold stands */ } }
        return;
      }
      if (r.status === "paired") {
        // #3115 r2: settling the claim is part of the claim — a failure here leaves the receipt (unfinished: held) and
        // holds in memory too; never an unhandled rejection.
        if (gen === generation) {
          try { const s = read(); delete s.localConfirmed; write(s); }
          catch { unknown = { hubId }; try { write({ ...read(), held: "unknown_outcome" }); } catch { /* the receipt and the memory hold stand */ } }
        }
        changed();
        return;
      }
      if (r.status !== "pending") return;
      let pending; try { pending = store.readPending(); } catch { return; }
      if (pending.fingerprint !== digest || pending.expiresAt <= now() || store.profileDigest() !== expected) return;
      await (deps.sleep ?? ((ms) => new Promise((ok) => setTimeout(ok, ms))))(deps.pollMs ?? 5000);
    }
  }

  return {
    view,
    notices: () => deps.notices?.()?.list() ?? [],
    noticeReviewAvailable: () => !!deps.notices?.(),
    reviewNotice(input: { id: string; binding: unknown; hubId: unknown }, current: () => boolean): void {
      const controller = deps.notices?.();
      const matches = () => {
        const shown = view();
        return current() && deps.notices?.() === controller && shown.state === "paired" &&
          shown.binding === input.binding && shown.hub.hubId === input.hubId;
      };
      if (!controller || !matches()) throw Error("Hub notice binding changed");
      controller.markReviewed(input.id, matches);
    },
    /** Start pairing (a confirmed Settings replay's continuation): S1 persists the pending claim at once. */
    async connect(input: { address: unknown; code: unknown }, current: () => boolean): Promise<{ ok: true; pairing: HubPairingView } | { ok: false; error: HubConnectError }> {
      const origin = typeof input.address === "string" ? httpsOrigin(input.address) : null;
      if (!origin) return { ok: false, error: "address" };
      const code = typeof input.code === "string" ? input.code.trim().toLowerCase().replace(/[\s-]/g, "") : "";
      if (!CODE.test(code)) return { ok: false, error: "code" };
      const v = view();
      if (v.state !== "unpaired") return { ok: false, error: "busy" };
      const gen = ++generation;
      try {
        const p = await begin({ home: deps.home, memberOrigin: origin, code, current: () => gen === generation && current() });
        const prior = read();
        write({ hubId: p.hub.hubId, ...(prior.retired ? { retired: prior.retired } : {}) });
        return { ok: true, pairing: view() };
      } catch (err) {
        const code2 = (err as { code?: string }).code;
        return { ok: false, error: code2 === "conflict" ? "busy" : code2 === "unavailable" ? "unreachable" : "refused" };
      }
    },
    /** The local owner compared the fingerprint (confirmed in Settings): save the receipt, then claim (see poll). */
    async confirmFingerprint(digest: unknown, current: () => boolean): Promise<{ ok: true; pairing: HubPairingView } | { ok: false; error: "conflict" | "expired" | "unsaved" | "refused" }> {
      const v = view();
      if (v.state === "held" && v.hold === "expired") return { ok: false, error: "expired" };
      if (v.state !== "pending" || typeof digest !== "string" || digest !== v.fingerprint.digest) return { ok: false, error: "conflict" };
      if (!current()) return { ok: false, error: "conflict" };
      const s = read();
      try { write({ ...s, localConfirmed: { digest, at: now() } }); } catch { return { ok: false, error: "unsaved" }; }
      const gen = ++generation;
      void poll(gen, s.hubId!, digest);
      return { ok: true, pairing: view() };
    },
    /** Withdraw the local pending request (or clear an expired/refused hold): the in-flight generation first. */
    cancel(reconnectIdentity?: string): HubPairingView {
      generation++;
      let s: MemberState;
      try { s = read(); } catch { return view(); }
      // Start over after a disconnect: back to unpaired; the old binding stays retired (never reconnected automatically).
      if (s.disconnected && s.hubId) {
        let digest: string | null = null;
        try { digest = profiles(deps.home, s.hubId).profileDigest(); } catch { return view(); }
        write({ retired: [...(s.retired ?? []).filter((r) => r.hubId !== s.hubId), { hubId: s.hubId, profile: digest }],
          ...(reconnectIdentity && digest ? { retryReconnect: { hubId: s.hubId, profile: digest, identity: reconnectIdentity } } : {}) });
        changed();
        return view();
      }
      // #3115 r1 P4: after an unknown claim outcome, abandon the binding without retrying it: the pending claim goes, and
      // the hub is retired with whatever profile it has now (a credential saved meanwhile never connects automatically).
      const unfinished = !!s.hubId && files(s.hubId).pairing && (!!s.localConfirmed || files(s.hubId).pending);
      if (s.hubId && (s.held === "unknown_outcome" || (unknown && unknown.hubId === s.hubId) || unfinished)) {
        const hubId = s.hubId;
        try {
          const store = profiles(deps.home, hubId);
          if (files(hubId).pending) store.clearPending();
          write({ retired: [...(s.retired ?? []).filter((r) => r.hubId !== hubId), { hubId, profile: store.profileDigest() }] });
        } catch { return view(); }
        unknown = null;
        changed();
        return view();
      }
      if (s.hubId && files(s.hubId).pending) { try { profiles(deps.home, s.hubId).clearPending(); } catch { return view(); } }
      delete s.localConfirmed;
      if (s.held === "expired" || s.held === "refused") delete s.held;
      if (s.hubId && !files(s.hubId).pairing && !s.held) { write(s.retired ? { retired: s.retired } : {}); changed(); return view(); }
      write(s);
      changed();
      return view();
    },
    /** Leave the Hub (a confirmed Settings replay): fence, tombstone, withdraw every exposure; the Hub revokes later. */
    async disconnect(expected: { hubId?: unknown; binding?: unknown } = {}, current: () => boolean = () => true): Promise<{ ok: true; remote: "pending"; left?: boolean } | { ok: false; error: "unsaved" | "conflict" }> {
      // #3115 r1 P2 / r2: only the exact pairing the owner confirmed — its hub AND its saved profile (bindingId); a
      // replacement Hub, or a re-pair of the same Hub since, is another pairing.
      const b = boundHub();
      if (!b || expected.hubId !== b.hubId || !b.binding || expected.binding !== b.binding) return { ok: false, error: "conflict" };
      const v = view();
      if (v.state !== "paired" && !(v.state === "held" && v.hold !== "disconnected" && v.memberOrigin)) return { ok: false, error: "conflict" };
      // The leave is the one wait in a disconnect: a second disconnect meanwhile is refused, and the pairing is checked
      // again after it (a cancel, a connect or a re-pair during the wait: nothing more is done to the pairing), and so is the
      // caller's own authority (#3675 r1 P2: a confirmation revoked during the wait fences and tombstones nothing).
      if (leaving) return { ok: false, error: "conflict" };
      const gen = ++generation;
      leaving = true;
      let left: boolean;
      try { left = await sendLeave(deps.leave, { hubId: b.hubId, binding: b.binding }); } finally { leaving = false; }
      const after = boundHub();
      let still = false; try { still = current(); } catch { still = false; }
      if (!still || gen !== generation || !after || after.hubId !== b.hubId || after.binding !== b.binding) return { ok: false, error: "conflict" };
      try { deps.fence?.(); } catch { /* fenced on the tombstone below either way */ }
      try { write({ ...read(), disconnected: { at: now() } }); } catch { return { ok: false, error: "unsaved" }; }
      changed();
      try { await deps.withdrawAll?.(); } catch { return { ok: false, error: "unsaved" }; }
      return { ok: true, remote: "pending", ...(deps.leave ? { left } : {}) };
    },
    /**
     * Whether S5 must refuse to connect with `hubId`'s profile (#3115 r1 P5: fails closed). It may connect only while
     * the state names exactly this hub, unheld and not disconnected, and its profile is not a retired one; anything
     * else — no state, another hub, unreadable state — refuses.
     */
    disconnected(hubId: string): boolean {
      try {
        const s = read();
        if (s.hubId !== hubId || s.disconnected || s.held || s.localConfirmed || files(hubId).pending || (unknown && unknown.hubId === hubId)) return true;
        if (s.companyJoin && !companyBindingSettled(deps.home, s.companyJoin, hubId, profiles(deps.home, hubId).profileDigest())) return true;
        const r = (s.retired ?? []).find((x) => x.hubId === hubId);
        return !!r && profiles(deps.home, hubId).profileDigest() === r.profile;
      } catch { return true; }
    },
    /** The current binding (for a disconnect's confirmation): its hub and bindingId (null: no profile), or null. */
    boundHub,
  };
}


/**
 * S5's member factory reads this (dev-claude): the hub a member service may be built for — the state names it, its
 * profile exists and reads, and it is neither disconnected, held, nor a retired profile; else null. The same checks as
 * the pairing API's view() and disconnected(); a fresh read of the files (no memory of this process).
 */
export function currentBinding(home: string, profiles: (home: string, hubId: string) => Pick<HubMemberProfileStore, "readProfile" | "profileDigest"> = (h, id) => new HubMemberProfileStore(h, id)): { hubId: string } | null {
  try {
    if (!existsSync(join(home, STATE))) return null;
    const st = JSON.parse(readPrivateFile(home, STATE)) as MemberState;
    if (!st || typeof st !== "object" || typeof st.hubId !== "string" || !HUB_ID.test(st.hubId) || st.disconnected || st.held || st.localConfirmed) return null;
    if (existsSync(join(home, "hub-member", st.hubId, "pending.json"))) return null;      // a claim not settled yet
    if (!existsSync(join(home, "hub-member", st.hubId, "pairing.json"))) return null;
    const store = profiles(home, st.hubId);
    store.readProfile();
    if (st.companyJoin && !companyBindingSettled(home, st.companyJoin, st.hubId, store.profileDigest())) return null;
    const r = (st.retired ?? []).find((x) => x.hubId === st.hubId);
    if (r && store.profileDigest() === r.profile) return null;
    return { hubId: st.hubId };
  } catch { return null; }
}

/** M-2921: how long a disconnect waits for member.leave to go out before it fences the link anyway. */
export const LEAVE_WAIT_MS = 2_000;
async function sendLeave(leave: HubMemberPairingDeps["leave"], expected: { hubId: string; binding: string }): Promise<boolean> {
  if (!leave) return false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([Promise.resolve().then(() => leave(expected)).then(r => r === true, () => false),
      new Promise<boolean>(yes => { timer = setTimeout(() => yes(false), LEAVE_WAIT_MS); timer.unref?.(); })]);
  } finally { if (timer) clearTimeout(timer); }
}
