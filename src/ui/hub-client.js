// AgEnD Hub P1, slice 3 (fleet decision 7e5b8a8f; docs/design/hub.md; docs/design/hub-ui-client.md): the one seam
// between the Hub's web UI and its data. Every Hub page and card (the Hub shell's panels, the member's switcher and
// "Connect to a Hub") reads and writes through this client — nothing else. Its objects are UI PROJECTIONS
// (HubPairingView, HubExposureView), never the signed protocol/model records of hub.md.
//
// Until slice 1 lands it is a STUB held in this page's memory, shaped as the real answers will be. Re-pointing it at the
// authenticated member/Hub APIs replaces `createStubClient` (and drops its `control`); the pages do not change. The
// browser never holds the machine credential or sees wire frames: the real client reads local projections only.
//
// Off is the default: the server marks the page (data-hub) only when a switch is on, and nothing here is ever loaded
// otherwise (app-shell.js and panel-settings.js import the Hub modules only when the mark is present).
import { appStore } from "/assets/app-store.js";
import { hearHubBuild, hubStreamDropped } from "/assets/hub-build.js";

/** The page's Hub marks (presentation only — a mark confers no authority): { hub, member }. */
export function hubMarks(doc = typeof document !== "undefined" ? document : null) {
  const tokens = String((doc && doc.body && doc.body.dataset && doc.body.dataset.hub) || "").split(/\s+/);
  return { hub: tokens.includes("hub"), member: tokens.includes("member") };
}
/** The Hub's operator-chosen name (Hub shell only), from the server's mark; "" when none. */
export function hubName(doc = typeof document !== "undefined" ? document : null) {
  const v = doc && doc.body && doc.body.dataset ? doc.body.dataset.hubName : "";
  return typeof v === "string" ? v.trim().slice(0, 60) : "";
}

/**
 * A fingerprint as the page shows it: `digest` is the full SHA-256 (64 hex); people compare at least its first 128 bits
 * (32 hex, 8 groups of 4) and can open the whole. `kind` says what it binds — never compare one kind with another:
 * - "pairing": the whole pairing transcript of this attempt (hub.md §2 step 4), shown while it is pending;
 * - "hub-key": the Hub identity/key this fleet approved (paired), or the one the Hub now offers (key_changed).
 * @typedef {{ kind: "pairing" | "hub-key", digest: string }} HubFingerprintView
 */
/**
 * Pairing, as the member's page sees it (a projection of S1's local status):
 * - { state: "unpaired" }
 * - { state: "pending", memberOrigin, fingerprint (pairing), expiresAt, localConfirmed, ownerConfirmed, adminApproved }
 *     localConfirmed: this fleet's owner compared and confirmed the fingerprint here (confirmFingerprint);
 *     both Hub confirmations are needed: the owner's from a current Hub directory session, the Hub administrator's
 *     approval of this exact fingerprint — possession of the code proves neither. On a member they are null (unknown:
 *     S1 keeps neither; never derived from the local approval or a claim answer); true/false only from a trusted Hub
 *     status projection
 * - { state: "paired", hub: { hubId, name, memberOrigin, webOrigin, fingerprint (hub-key) }, link: "online" | "offline" }
 *     memberOrigin: the pinned transport origin; webOrigin: the separately approved browser origin (they may differ)
 * - { state: "key_changed", hub: {…approved, fingerprint (hub-key)}, offered (hub-key) }
 *     nothing connects; the offered value is never accepted automatically — re-pair or disconnect
 * - { state: "held", hold, memberOrigin? }
 *     a safety hold, visible: hold ∈ "unknown_outcome" | "expired" | "unsaved" | "refused" | "revoked" | "rejected" | "disconnected"
 *     — never shown as paired, never as a successful unpair ("unavailable": an older host, shown as one line, not a hold)
 * @typedef {object} HubPairingView
 */
/**
 * One of THIS fleet's agents (the local owner's own inventory — never the Hub's), as the exposure list shows it.
 * `agent` is the stable local agent name, never its label. `state` is the local consent; `revision` the exposure policy
 * revision the page shows (enabling refers to it: a stale tab gets "conflict", never a silent widening). `policy`
 * summarises what is shared: P1 shares the agent itself (`{ dataView: "agent", tools: [] }`,
 * docs/design/hub-representative-agent.md). `enforceable` false is never publishable; `reason: "republish_required"`
 * marks a mapping from the older restricted mode that answers nothing until the owner shares the agent again.
 * @typedef {{ agent: string, display: string, exposureId: string | null, revision: number,
 *   state: "published" | "withdrawn" | "frozen", policy: { dataView: string, tools: string[] } | null,
 *   enforceable: boolean, reason?: string, contactLimit?: boolean, contactLimitNotice?: boolean }} HubExposureView
 */
/**
 * Results (docs/design/hub-ui-client.md "Results"). A withdrawal or disconnect fences locally at once (even offline) but
 * answers ok only once the local restrictive state is saved; `remote` is "pending" in P1 (S1 has no acknowledgement or
 * remote revoke), shown as a warning — "confirmed" is reserved.
 * @typedef {{ ok: true, pairing: HubPairingView } | { ok: false, error: "address" | "code" | "busy" | "unreachable" | "refused" }} HubConnectResult
 * @typedef {{ ok: true, view: HubExposureView } | { ok: true, pending: { expiresAt: number }, view: HubExposureView, settled: Promise<unknown> }
 *   | { ok: false, error: "not_paired" | "unknown_agent" | "unknown_view" | "not_enforceable" | "limit" | "conflict" | "unsaved" | "unavailable" }} HubPublishResult
 * @typedef {{ ok: true, remote: "confirmed" | "pending" } | { ok: false, error: "unsaved" | "conflict" | "unavailable" }} HubWithdrawResult
 */

/**
 * The client every Hub page uses (one per page): on a Hub's own workspace the Hub's /hub/v1/* API at this page's own
 * origin, with the Hub's session; on a member fleet's Settings card this fleet's /api/hub/member/*; in tests the stub.
 */
let client = null;
/**
 * The Settings confirmation (settings-confirm.js), loaded only when a member fleet's card first needs it — never
 * statically: a Hub's own listener serves only the Hub's three modules (src/hub/http/compose.ts HUB_UI_MODULES), so a
 * static import of a fleet Settings module left the Hub workspace unable to load at all.
 */
let confirmModule = null, confirmLoaded = null;
const loadConfirm = () => (confirmModule ??= import("./settings-confirm.js").then((m) => { confirmLoaded = m; return m; }, (e) => { confirmModule = null; throw e; }));
const lazyConfirm = {
  async api(path, opts) { return (await loadConfirm()).api(path, opts); },
  // Called before the first request goes out: the same key settings-confirm.js would make.
  newKey(prefix = "k") {
    if (confirmLoaded) return confirmLoaded.newKey(prefix);
    return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  },
  // Only ever asked of a response api() returned, so the module is loaded by then.
  isPendingResponse(r) { return confirmLoaded ? confirmLoaded.isPendingResponse(r) : false; },
  track(view, label) { return loadConfirm().then((m) => m.track(view, label)); },
};
export function hubClient() {
  // S3c: a member fleet's card uses this fleet's own endpoints (createMemberClient); the Hub workspace its own; tests the stub.
  return client ??= hubMarks().hub ? createHubWebClient() : hubMarks().member ? createMemberClient({ confirm: lazyConfirm })
    : createStubClient({ agents: () => (appStore.get().instances || []).filter((i) => i && i.name) });
}
/** For tests and the switch-over to slice 1: put another client in place (null: the stub again, fresh). */
export function setHubClient(next) { client = next; }

/** UX checks only (the server parses and canonicalizes): an https:// origin, and a code of the shape people type. */
/** The session feature a Hub with rooms (seam 1) lists. */
export const ROOMS_FEATURE = "rooms-v1";
export const TEAMS_FEATURE = "teams-v1";
/** The live stream's events (seam 1). */
/**
 * The live stream's events (seam 1, as agreed with Lumen): message.added / message.updated { roomId, message, parent?:
 * { id, ask } } (a reply that changes its question's counts carries them), presence.changed { roomId, memberId, presence,
 * presenceNote? }, member.changed { roomId } (joined, left, role: read the room again), room.changed { roomId, room } or
 * { roomId, removed: true } (no longer a member: drop it), unread.changed { roomId, unread }, invitation.changed {}.
 */
/** M-4116: a refused rooms stream is joined again after ROOM_STREAM_RETRY_MS, doubling up to ROOM_STREAM_RETRY_MAX_MS. */
export const ROOM_STREAM_RETRY_MS = 2_000, ROOM_STREAM_RETRY_MAX_MS = 30_000;
export const ROOM_EVENTS = Object.freeze(["message.added", "message.updated", "presence.changed", "member.changed", "room.changed", "unread.changed", "invitation.changed", "pins.changed"]);
/** W2-13 (P7i): settle window (ms) shared by visibility, focus, and EventSource reconnects before falling back to catch-up. */
export const WAKE_SETTLE_MS = 250;
/**
 * Today's room (one asker, one agent; GET /hub/v1/rooms before ROOMS_FEATURE) in the rooms list's shape: a direct room
 * named after its agent, the old item kept under `legacy` (its state, its agent's state, its grant's end, its features),
 * and `limited: true`: that Hub has no members, presence or unread, so the page leaves those controls out.
 */
export function legacyRoom(item) {
  if (!item || typeof item !== "object" || typeof item.id !== "string") return null;
  return { id: item.id, kind: "direct", name: String(item.exposureName || ""), people: 1, agents: 1, online: null, unread: 0,
    lastAt: Number.isFinite(item.lastAt) ? item.lastAt : 0, lastText: "", lastAuthor: "",
    agent: { ...(typeof item.intro==="string"?{intro:item.intro}:{}), ...(item.answerOnly?{answerOnly:true}:{}), exposureId: String(item.exposureId || ""), owner: { name: String(item.ownerName || "") }, presence: null }, limited: true, legacy: item };
}
export const ADDRESS_HINT = /^https:\/\/[^\s/?#@]+\/?$/i;
export const CODE_HINT = /^[A-Za-z0-9][A-Za-z0-9 -]{4,62}[A-Za-z0-9]$/;
/** The part of a fingerprint people compare: its first 32 hex digits (128 bits) in 8 groups of 4. */
export function compareGroups(digest) { return String(digest || "").replace(/[^0-9a-f]/gi, "").toLowerCase().slice(0, 32).replace(/(.{4})(?=.)/g, "$1 "); }
/** An origin the switcher may open: the approved webOrigin of a paired Hub, https only, nothing after the host. */
/** M-3235: the most a Hub's name can be, in every editor (Hub setup, This Hub) — what the brand shows (src/hub-mode.ts
 * HUB_NAME_MAX, pinned to it by tests/hub-web-setup-ui), so a name typed is never cut afterwards. */
export const HUB_NAME_MAX = 60;
export function safeWebOrigin(pairing) {
  if (!pairing || pairing.state !== "paired" || !pairing.hub) return null;
  try {
    const u = new URL(String(pairing.hub.webOrigin || ""));
    return u.protocol === "https:" && !u.username && !u.password ? u.origin : null;
  } catch { return null; }
}

/**
 * The stub: deterministic answers in this page's memory (no request leaves the page). Its fingerprints are placeholders
 * — a real one binds the pairing transcript (S1) and is never derived from the address and code.
 */
export function createStubClient({ now = () => Date.now(), agents = () => [] } = {}) {
  let pairing = { state: "unpaired" };
  const consent = new Map();                // agent → { state, revision }
  let enforceable = new Set();
  const listeners = new Set();
  const emit = () => { for (const fn of listeners) { try { fn(pairing); } catch { /* a listener's own failure */ } } };
  let seq = 0;
  const placeholder = () => { seq++; let s = ""; for (let i = 0; i < 64; i++) s += ((i * 7 + seq * 13) % 16).toString(16); return s; };
  const view = (a) => {
    const c = consent.get(a.name) || { state: "withdrawn", revision: 0 };
    const ok = enforceable.has(a.name);
    return { agent: a.name, display: a.display_name || a.name, exposureId: c.revision ? `stub-${a.name}` : null, revision: c.revision,
      state: c.state, contactLimit: c.contactLimit !== false, policy: ok && c.state === "published" ? { dataView: c.dataView || "agent", tools: c.tools ? [...c.tools] : [] } : null, enforceable: ok, ...(ok ? {} : { reason: "restricted_execution_pending" }),
      // P1 representative agent: the one choice is the agent itself, with no Hub tools; no pending confirmation.
      choices: ok ? { dataViews: [{ id: "agent", label: a.display_name || a.name }], tools: [] } : { dataViews: [], tools: [] },
      pending: null };
  };
  const api = {
    stub: true,
    /** @returns {Promise<HubPairingView>} */
    async pairing() { return pairing; },
    /** @returns {Promise<HubConnectResult>} */
    async connect({ address, code }) {
      const a = String(address || "").trim(), c = String(code || "").trim();
      if (!ADDRESS_HINT.test(a)) return { ok: false, error: "address" };
      if (!CODE_HINT.test(c)) return { ok: false, error: "code" };
      if (pairing.state === "pending" || pairing.state === "paired") return { ok: false, error: "busy" };
      pairing = { state: "pending", memberOrigin: a.replace(/\/$/, ""), fingerprint: { kind: "pairing", digest: placeholder() },
        expiresAt: now() + 10 * 60_000, ownerConfirmed: false, adminApproved: false };
      emit();
      return { ok: true, pairing };
    },
    /** Withdraw a pending request (or clear a hold). */
    async cancel() { if (pairing.state === "pending" || pairing.state === "held") { pairing = { state: "unpaired" }; emit(); } return pairing; },
    /** Leave the Hub: every exposure is withdrawn with it. @returns {Promise<HubWithdrawResult>} */
    async disconnect() {
      const online = pairing.state === "paired" && pairing.link === "online";
      pairing = { state: "unpaired" };
      for (const [k, c] of consent) consent.set(k, { state: "withdrawn", revision: c.revision + 1 });
      emit();
      return { ok: true, remote: online ? "confirmed" : "pending" };
    },
    /** @returns {Promise<HubExposureView[]>} */
    async exposures() { return agents().map(view); },
    /**
     * Publish (on) or withdraw (off) one agent, against the revision the page showed.
     * @returns {Promise<HubPublishResult | HubWithdrawResult>}
     */
    async setExposed(agent, on, expectedRevision, choice = null) {
      const a = agents().find((x) => x.name === agent);
      if (!a) return { ok: false, error: "unknown_agent" };
      const c = consent.get(agent) || { state: "withdrawn", revision: 0 };
      if (expectedRevision !== c.revision) return { ok: false, error: "conflict" };
      if (!on) {
        consent.set(agent, { state: "withdrawn", revision: c.revision + 1 });
        return { ok: true, remote: pairing.state === "paired" && pairing.link === "online" ? "confirmed" : "pending" };
      }
      if (pairing.state !== "paired") return { ok: false, error: "not_paired" };
      if (!enforceable.has(agent)) return { ok: false, error: "not_enforceable" };
      consent.set(agent, { state: "published", revision: c.revision + 1, dataView: choice && choice.dataViewId, tools: choice && choice.tools, contactLimit: choice?.contactLimit !== false });
      return { ok: true, view: view(a) };
    },
    /** Hear pairing changes (slice 1: the member's local status projections). @returns {() => void} */
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** The stub's own controls (tests, smokes, a demo) — what the Hub, its administrator and the owner would do. */
    control: {
      ownerConfirmed() { if (pairing.state === "pending") { pairing = { ...pairing, ownerConfirmed: true }; emit(); } },
      approve({ name = "Team Hub", webOrigin } = {}) {
        if (pairing.state !== "pending") return;
        pairing = { state: "paired", hub: { hubId: "00000000-0000-4000-8000-000000000001", name, memberOrigin: pairing.memberOrigin,
          webOrigin: webOrigin || pairing.memberOrigin, fingerprint: { kind: "hub-key", digest: placeholder() } }, link: "online" };
        emit();
      },
      link(state) { if (pairing.state === "paired") { pairing = { ...pairing, link: state }; emit(); } },
      keyChanged() { if (pairing.state === "paired") { pairing = { state: "key_changed", hub: pairing.hub, offered: { kind: "hub-key", digest: placeholder() } }; emit(); } },
      hold(hold) { pairing = { state: "held", hold, ...(pairing.memberOrigin || pairing.hub ? { memberOrigin: pairing.memberOrigin || pairing.hub.memberOrigin } : {}) }; emit(); },
      enforceable(names) { enforceable = new Set(names); },
    },
  };
  return api;
}

/**
 * AgEnD Hub P1, slice 3b: the Hub workspace's client — /hub/v1/* on this page's own origin (the Hub's), with its own
 * session cookie (HttpOnly; this page never sees it) and the CSRF token /hub/v1/session gives a same-origin read.
 * Every answer is { ok: true, ...body } or { ok: false, status, code }; a 401 also tells the page the session ended.
 */
export function createHubWebClient({ fetchImpl = (...a) => fetch(...a), readTimeoutMs = 120_000, maxConcurrentReads = 4 } = {}) {
  // The factory overrides are for owned transports/rehearsals; the page uses finite bounded defaults.
  const readBudget = Number.isInteger(readTimeoutMs) && readTimeoutMs > 0 && readTimeoutMs <= 300_000 ? readTimeoutMs : 120_000;
  const readSlots = Number.isInteger(maxConcurrentReads) && maxConcurrentReads >= 1 && maxConcurrentReads <= 4 ? maxConcurrentReads : 4;
  let csrf = null, codeNotices = false, roomsLive = false, teamsLive = false, hubAdmin = false, ownerRequestsLive = false, roomDiscoveryLive = false, generation = 0;
  let previewSharesLive = false;
  const BOOTSTRAP_UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  const clearSessionState = () => {
    csrf = null; previewSharesLive = false; codeNotices = false; roomsLive = false; teamsLive = false; hubAdmin = false; ownerRequestsLive = false; roomDiscoveryLive = false;
  };
  const applySessionState = (s, signedIn = s?.signedIn === true) => {
    if (!signedIn || !s) { clearSessionState(); return; }
    csrf = s.csrf || null;
    codeNotices = s.features?.includes("enrolment-code-v1") === true;
    previewSharesLive = s.features?.includes("preview-shares-v1") === true;
    roomsLive = s.features?.includes(ROOMS_FEATURE) === true;
    teamsLive = s.features?.includes(TEAMS_FEATURE) === true;
    hubAdmin = s.admin === true;
    ownerRequestsLive = s.features?.includes("room-owner-requests-v1") === true;
    roomDiscoveryLive = s.features?.includes("room-agent-discovery-v1") === true;
  };
  const ended = new Set(), pendingReads = new Map(), waits = new Set(), readControllers = new Set();
  let activeReads = 0;
  const readQueue = [];
  const admitNextRead = () => {
    while (activeReads < readSlots && readQueue.length > 0) {
      const next = readQueue.shift();
      if (next.cancelled) continue;
      activeReads++;
      next.admit();
    }
  };
  const acquireReadSlot = (mine, controller) => {
    if (mine !== generation || controller.signal.aborted) return Promise.resolve(false);
    if (activeReads < readSlots) { activeReads++; return Promise.resolve(true); }
    return new Promise(resolve => {
      const entry = {
        cancelled: false,
        admit: () => {
          controller.signal.removeEventListener("abort", onAbort);
          if (entry.cancelled || mine !== generation || controller.signal.aborted) {
            activeReads--;
            resolve(false);
            admitNextRead();
            return;
          }
          resolve(true);
        },
      };
      const onAbort = () => {
        if (entry.cancelled) return;
        entry.cancelled = true;
        const idx = readQueue.indexOf(entry);
        if (idx >= 0) readQueue.splice(idx, 1);
        resolve(false);
      };
      controller.signal.addEventListener("abort", onAbort, { once: true });
      readQueue.push(entry);
    });
  };
  const releaseReadSlot = () => {
    activeReads--;
    admitNextRead();
  };
  const retired = () => ({ ok: false, status: 401, code: "unauthenticated" });
  const unreachable = () => ({ ok: false, status: 0, code: "unreachable" });
  // M-5900: adopt the <head> early bootstrap fetch (hub-early-reads.js) at most once, and discard it on session retirement.
  const takeEarlyBootstrap = (path) => {
    const early = globalThis.AgendHubFirstRead;
    if (!early || typeof early !== "object" || typeof early.take !== "function") return null;
    const adopted = early.take(path);
    try { if (globalThis.AgendHubFirstRead === early) delete globalThis.AgendHubFirstRead; } catch { /* ignored */ }
    return adopted && typeof adopted.done?.then === "function" ? adopted : null;
  };
  const discardEarlyBootstrap = () => {
    const early = globalThis.AgendHubFirstRead;
    if (!early || typeof early !== "object") return;
    try { if (typeof early.abort === "function") early.abort(); } catch { /* ignored */ }
    try { if (globalThis.AgendHubFirstRead === early) delete globalThis.AgendHubFirstRead; } catch { /* ignored */ }
  };
  const retireReads = () => {
    generation++; pendingReads.clear();
    discardEarlyBootstrap();
    for (const controller of readControllers) controller.abort();
    for (const wake of waits) wake();
  };
  const pause = (ms, signal) => new Promise(resolve => {
    const wake = () => { clearTimeout(timer); waits.delete(wake); signal.removeEventListener("abort", wake); resolve(); };
    const timer = setTimeout(wake, ms); waits.add(wake); signal.addEventListener("abort", wake, { once: true });
    if (signal.aborted) wake();
  });
  // M-4849 W2-7: up to `readSlots` (default 4) concurrent private GETs share fresh eligibility admission without
  // serializing independent page/room reads. Only simultaneous signal-less GETs coalesce; a caller-owned signal stays
  // independent. No successful-response cache and no automatic write replay.
  function call(method, path, body, signal, initialEarly = null) {
    if (method !== "GET") { initialEarly?.abort?.(); pendingReads.clear(); return request(method, path, body, signal); }
    if (!signal && pendingReads.has(path)) { initialEarly?.abort?.(); return pendingReads.get(path); }
    const mine = generation, controller = new AbortController();
    let timedOut = false, early = initialEarly;
    readControllers.add(controller);
    const aborted = () => mine !== generation ? retired() : { ...unreachable(), ...(timedOut ? { timedOut: true } : {}) };
    let stop;
    const stopped = new Promise(resolve => { stop = () => resolve(aborted()); controller.signal.addEventListener("abort", stop, { once: true }); });
    const cancel = () => controller.abort();
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
    const run = async () => {
      const admitted = await acquireReadSlot(mine, controller);
      if (!admitted) { early?.abort?.(); early = null; return aborted(); }
      try {
        for (let attempt = 0; ; attempt++) {
          if (mine !== generation) { early?.abort?.(); early = null; return retired(); }
          if (controller.signal.aborted) { early?.abort?.(); early = null; return aborted(); }
          const useEarly = early;
          early = null;
          const abortEarly = useEarly ? () => { try { useEarly.abort?.(); } catch { /* ignored */ } } : null;
          if (abortEarly) controller.signal.addEventListener("abort", abortEarly, { once: true });
          // Budget begins when this attempt is admitted, and covers BOTH headers and JSON body. Abort the actual
          // transport before settling the timeout; the race also fences late/non-cooperative transport completions.
          const timer = setTimeout(() => { timedOut = true; cancel(); }, readBudget);
          let result;
          try { result = await Promise.race([request(method, path, body, controller.signal, useEarly), stopped]); }
          finally { clearTimeout(timer); if (abortEarly) controller.signal.removeEventListener("abort", abortEarly); }
          if (mine !== generation) return retired();
          if (controller.signal.aborted) return aborted();
          if (result.ok || result.status !== 429 || result.code !== "backpressure" || attempt === 3) return result;
          await pause(Math.min(2000, Math.max(500 * 2 ** attempt, Number(result.retryAfter) * 1000 || 0)), controller.signal);
        }
      } finally {
        releaseReadSlot();
      }
    };
    const result = Promise.race([run(), stopped]);
    const forget = () => {
      readControllers.delete(controller); controller.signal.removeEventListener("abort", stop);
      signal?.removeEventListener("abort", cancel);
      if (pendingReads.get(path) === result) pendingReads.delete(path);
    };
    void result.then(forget, forget);
    if (!signal) pendingReads.set(path, result);
    return result;
  }
  async function request(method, path, body, signal, early = null) {
    const mine = generation;
    const headers = { Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (method !== "GET" && csrf) headers["X-AgEnD-Hub-CSRF"] = csrf;
    let r, json = null;
    if (early) {
      let settled;
      try { settled = await early.done; } catch { settled = null; }
      if (signal?.aborted) return unreachable();
      if (!settled || !settled.ok || !settled.response) return { ok: false, status: 0, code: "unreachable" };
      r = settled.response;
      json = settled.json ?? null;
    } else {
      try { r = await fetchImpl(path, { method, headers, credentials: "same-origin", cache: "no-store", ...(signal ? { signal } : {}), body: body === undefined ? undefined : JSON.stringify(body) }); }
      catch { return { ok: false, status: 0, code: "unreachable" }; }
      if (method === "GET" && signal?.aborted) return unreachable();
      try { json = await r.json(); } catch { json = null; }
    }
    if (method === "GET" && signal?.aborted) return unreachable();
    if (r.status === 401 && mine === generation) { retireReads(); stream.lastProvenAt = -Infinity; stream.lastProvenGen = -1; clearSessionState(); for (const fn of ended) { try { fn(json?.code); } catch { /* a listener's own failure */ } } }
    if (!r.ok) return { ok: false, status: r.status, code: (json && typeof json.code === "string" && json.code) || "failed", retryAfter: Number(r.headers?.get?.("Retry-After")) || 0,
      ...(method === "POST" && path === "/hub/v1/admin/enrolment-codes" && r.status === 429 && json?.code === "backpressure"
        && ["live-code-limit", "hourly-code-limit"].includes(json.reason) ? { reason: json.reason } : {}), ...roomRefusal(json), ...hubUpdateRefusal(method, path, json), ...addressRefusal(json) };
    return { ok: true, ...(json && typeof json === "object" ? json : {}) };
  }
  const id = (v) => encodeURIComponent(String(v));
  const ownerRequestCall = async (scope, method, path, body) => {
    if (!scope || scope !== csrf) return retired();
    const mine = generation, result = await call(method, path, body);
    return mine === generation && scope === csrf ? result : retired();
  };
  // Track U2: a refused room write says what the person is told — 409 people-limit the room's would-be head count (the
  // deduplicated union, the creator and current members included) and the limit; 503 group-unavailable which group.
  // M-3887 S2 (Fable #4867 F1): a refused hub-update answer keeps the card's reason and pre-flight, so the page can say which.
  const hubUpdateRefusal = (method, path, json) => method !== "POST" || path !== "/hub/v1/admin/hub-update/answer" || !json || typeof json !== "object" ? {}
    : { ...(["pinned", "nothing_offered", "not_installable"].includes(json.error) ? { error: json.error } : {}),
      ...(json.code === "preflight" && json.preflight && typeof json.preflight === "object" ? { preflight: json.preflight } : {}) };
  // M-4300: a page address the Hub does not accept is told the Hub's own address (a bare https origin, else nothing).
  const addressRefusal = (json) => {
    if (json?.code !== "cross-site" || typeof json.webOrigin !== "string") return {};
    try { const u = new URL(json.webOrigin); return u.protocol === "https:" && u.origin === json.webOrigin ? { webOrigin: json.webOrigin } : {}; } catch { return {}; }
  };
  const roomRefusal = (json) => json?.code === "people-limit" && Number.isSafeInteger(json.people)
    ? { people: json.people, limit: Number.isSafeInteger(json.limit) ? json.limit : 100 }
    : json?.code === "group-unavailable" && typeof json.group === "string" ? { group: json.group }
    : json?.code === "request-limit" && Number.isSafeInteger(json.resetsAt) && json.resetsAt > 0 && json.resetsAt <= 8.64e15 ? { resetsAt: json.resetsAt } : {};
  // One stream per tab (#1580): every live subscription shares one EventSource. A Hub with rooms carries the notices on
  // its rooms stream too (`notices` = the notice version); before that the notices have their own. Listeners are kept
  // per event name; the stream closes with its last listener, and a refused (CLOSED) stream tells every subscriber once.
  // One dispatcher per event name per source, added when the name first listens and kept while that source lives (with no
  // listeners it reads an empty set), so a name that listens again while the stream stays open is heard once (Fable on #3848).
  // M-4023: `reopeners` — subscribers told when the stream opens AGAIN (EventSource reconnects by itself after a drop, and
  // nothing sent meanwhile is replayed). `opened`: this source has opened before, so any later open is a reconnect — also for
  // a subscriber that joined while it was reconnecting. A subscriber that joined before the first open is armed by it.
  // M-4849 W2-13: one shared WAKE_SETTLE_MS (250 ms) settle window coalesces visibilitychange, focus, and native EventSource
  // reconnects; a server-proven `room.resume {"complete":true}` on the same native connection suppresses reconnect catch-up,
  // while `{"complete":false}`, absent signal, older servers, or a replaced EventSource fall back to ordinary catch-up.
  // Late signals from older connections are ignored (`sourceGen`/`openSeq` check). Revocations never wait for the window.
  const stream = {
    source: null, url: "", sourceGen: 0, openSeq: 0,
    listeners: new Map(), dispatchers: new Map(), closers: new Set(), reopeners: new Set(),
    opened: false, pending: null, lastProvenAt: -Infinity, lastProvenGen: -1,
  };
  const clockNow = () => (typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now());
  const attach = (name) => { if (stream.source && !stream.dispatchers.has(name)) { const fn = dispatch(name); stream.dispatchers.set(name, fn); stream.source.addEventListener(name, fn); } };
  const notify = (name, data) => {
    for (const fn of [...(stream.listeners.get(name) || [])]) { try { fn(data); } catch { /* a listener's own failure */ } }
  };
  const attachFor = (name) => {
    attach(name);
    if (name === "unread.changed") attach("message.added");
  };
  const dispatch = (name) => (event) => {
    let data; try { data = JSON.parse(event.data); } catch { return; }
    notify(name, data);
    if (name === "message.added" && Number.isSafeInteger(data?.unread) && data.unread >= 0 && typeof data.roomId === "string") {
      notify("unread.changed", { roomId: data.roomId, unread: data.unread });
    }
  };
  const flushPending = (complete) => {
    const p = stream.pending;
    if (!p) return;
    stream.pending = null;
    if (p.timer !== null) { clearTimeout(p.timer); p.timer = null; }
    const proven = complete === true && p.native === true && p.source !== null
      && stream.source === p.source && stream.sourceGen === p.sourceGen && stream.openSeq === p.openSeq;
    if (proven) { stream.lastProvenAt = clockNow(); stream.lastProvenGen = stream.sourceGen; }
    const reconnected = p.reconnectArmed.size > 0;
    const info = { complete: proven, reconnected };
    for (const r of [...p.reconnectArmed]) {
      if (!stream.reopeners.has(r)) continue;
      try { r.fn(info); } catch { /* a subscriber's own failure */ }
    }
    for (const fn of [...p.wakeCallbacks]) {
      try { fn(info); } catch { /* a subscriber's own failure */ }
    }
  };
  const armPending = ({ source = null, sourceGen = stream.sourceGen, openSeq = stream.openSeq, native = false, armed = null, wake = null, resetTimer = false } = {}) => {
    let p = stream.pending;
    if (!p) {
      p = { source, sourceGen, openSeq, native, timer: null, wakeCallbacks: new Set(), reconnectArmed: new Set() };
      stream.pending = p;
    } else if (native) {
      p.source = source; p.sourceGen = sourceGen; p.openSeq = openSeq; p.native = true;
    }
    if (armed) for (const r of armed) p.reconnectArmed.add(r);
    if (wake) p.wakeCallbacks.add(wake);
    if (p.timer === null || resetTimer) {
      if (p.timer !== null) clearTimeout(p.timer);
      p.timer = setTimeout(() => flushPending(false), WAKE_SETTLE_MS);
    }
    return p;
  };
  const clearStreamSource = () => {
    hubStreamDropped();                                                 // M-5831: only an open stream says the Hub is there
    stream.source = null; stream.sourceGen++; stream.dispatchers.clear(); stream.opened = false;
    stream.lastProvenAt = -Infinity; stream.lastProvenGen = -1;
    if (stream.pending) { stream.pending.native = false; stream.pending.source = null; }
  };
  const scheduleWake = (fn) => {
    if (typeof fn !== "function") return () => {};
    // If a native reconnect on this same live EventSource already proved continuity moments earlier (within WAKE_SETTLE_MS),
    // honour that proof without scheduling a duplicate wake catch-up.
    if (stream.source && stream.source.readyState === 1 && stream.lastProvenGen === stream.sourceGen
      && (clockNow() - stream.lastProvenAt) <= WAKE_SETTLE_MS) {
      let live = true;
      queueMicrotask(() => { if (live) { try { fn({ complete: true, reconnected: false }); } catch { /* a subscriber's own failure */ } } });
      return () => { live = false; };
    }
    const p = armPending({ wake: fn, resetTimer: false });
    return () => {
      p.wakeCallbacks.delete(fn);
      if (stream.pending === p && !p.wakeCallbacks.size && !p.reconnectArmed.size) {
        if (p.timer !== null) clearTimeout(p.timer);
        stream.pending = null;
      }
    };
  };
  // M-4116: `rejoin` — a subscriber joining again after a refused stream: whatever opens next is a reconnect for it (it
  // catches up); joining a stream that is already open, it catches up at once.
  function listen(url, handlers, onClosed, onReopened, rejoin = false) {
    if (typeof EventSource === "undefined") return () => {};
    if (stream.source && stream.url !== url) { stream.source.close(); clearStreamSource(); }   // the session changed what it may hear
    const mine = [];
    for (const [name, fn] of Object.entries(handlers)) {
      if (typeof fn !== "function") continue;
      if (!stream.listeners.has(name)) stream.listeners.set(name, new Set());
      attachFor(name);
      stream.listeners.get(name).add(fn); mine.push([name, fn]);
    }
    stream.closers.add(onClosed);
    // The stream has opened before: whatever opens from here on is a reconnect for this subscriber.
    const reopener = typeof onReopened === "function" ? { fn: onReopened, armed: rejoin || (!!stream.source && stream.opened) } : null;
    if (reopener) stream.reopeners.add(reopener);
    if (reopener && rejoin && stream.source && stream.opened) queueMicrotask(() => { if (stream.reopeners.has(reopener)) { try { reopener.fn({ complete: false, reconnected: true }); } catch { /* a subscriber's own failure */ } } });
    if (!stream.source) {
      const source = new EventSource(url);
      const mineGen = ++stream.sourceGen;
      stream.source = source; stream.url = url; stream.dispatchers.clear(); stream.opened = false;
      stream.lastProvenAt = -Infinity; stream.lastProvenGen = -1;
      for (const name of stream.listeners.keys()) attachFor(name);
      // M-5831: the Hub's build, as the stream opens: after an update every open tab reconnects and hears the new one.
      source.addEventListener("build", (event) => {
        if (stream.source !== source) return;
        try { hearHubBuild(JSON.parse(event.data)?.v); } catch { /* not one this page can read */ }
      });
      source.addEventListener("room.resume", (event) => {
        // Strict connection-generation and open-sequence fence: ignore late signals from older or replaced connections.
        if (stream.source !== source || stream.sourceGen !== mineGen) return;
        const p = stream.pending;
        if (!p || !p.native || p.source !== source || p.sourceGen !== mineGen || p.openSeq !== stream.openSeq) return;
        let data = null;
        try { data = JSON.parse(event.data); } catch { data = null; }
        flushPending(!!data && typeof data === "object" && data.complete === true);
      });
      source.addEventListener("open", () => {
        if (stream.source !== source || stream.sourceGen !== mineGen) return;
        const wasOpened = stream.opened;
        stream.opened = true;
        const openSeq = ++stream.openSeq;
        stream.lastProvenAt = -Infinity; stream.lastProvenGen = -1;
        const ready = [];
        for (const r of [...stream.reopeners]) { if (!r.armed) { r.armed = true; continue; } ready.push(r); }
        if (!ready.length) return;
        if (wasOpened) {
          // Native reconnect on the SAME EventSource: settle up to WAKE_SETTLE_MS waiting for server `room.resume`.
          armPending({ source, sourceGen: mineGen, openSeq, native: true, armed: ready, resetTimer: true });
        } else {
          // Replaced EventSource (rejoin after CLOSED): browser sent no Last-Event-ID — never suppress ordinary catch-up.
          armPending({ source, sourceGen: mineGen, openSeq, native: false, armed: ready, resetTimer: false });
          flushPending(false);
        }
      });
      source.addEventListener("error", () => {
        if (stream.source !== source || stream.sourceGen !== mineGen) return;
        hubStreamDropped();                                             // M-5831: no reload by itself until it is back
        // Any disconnect (transient CONNECTING or fatal CLOSED) immediately invalidates prior proven continuity.
        stream.lastProvenAt = -Infinity; stream.lastProvenGen = -1;
        // A refused handshake is CLOSED, unlike a transient disconnect that EventSource itself reconnects.
        if (source.readyState !== 2) return;
        source.close();
        clearStreamSource();
        stream.listeners.clear(); stream.reopeners.clear();
        flushPending(false);
        const closers = [...stream.closers]; stream.closers.clear();
        for (const fn of closers) { try { fn(); } catch { /* a subscriber's own failure */ } }
      });
    }
    let live = true;
    return () => {
      if (!live) return; live = false;
      for (const [name, fn] of mine) { const set = stream.listeners.get(name); set?.delete(fn); if (set && !set.size) stream.listeners.delete(name); }
      stream.closers.delete(onClosed);
      if (reopener) { stream.reopeners.delete(reopener); stream.pending?.reconnectArmed.delete(reopener); }
      if (!stream.listeners.size && stream.source) { stream.source.close(); clearStreamSource(); if (stream.pending && !stream.pending.wakeCallbacks.size) { clearTimeout(stream.pending.timer); stream.pending = null; } }
    };
  }
  const noticeVersion = (version) => version === 3 && codeNotices ? 3 : 2;
  const streamUrl = (version) => roomsLive ? `/hub/v1/rooms/events?notices=${noticeVersion(version)}&postUnread=1&build=1` : `/hub/v1/notices/events?v=${noticeVersion(version)}&build=1`;
  return {
    stub: false, web: true,
    /** Hear the session end (a 401 anywhere). @returns {() => void} */
    onSignedOut(fn) { ended.add(fn); return () => ended.delete(fn); },
    async session() { const r = await call("GET", "/hub/v1/session"); if (r.ok) applySessionState(r, r.signedIn === true); return r; },
    async bootstrap({ room, limit } = {}) {
      const q = new URLSearchParams();
      if (typeof room === "string" && BOOTSTRAP_UUID.test(room)) {
        q.set("room", room);
        if (Number.isSafeInteger(limit) && limit >= 1 && limit <= 50) q.set("limit", String(limit));
      }
      const query = q.toString(), mine = generation;
      const path = `/hub/v1/bootstrap${query ? `?${query}` : ""}`;
      const early = pendingReads.has(path) ? null : takeEarlyBootstrap(path);
      const r = await call("GET", path, undefined, undefined, early);
      if (mine !== generation) return retired();
      if (!r.ok) return r;
      if (!r.session || typeof r.session !== "object" || typeof r.session.signedIn !== "boolean") {
        return { ok: false, status: 404, code: "unsupported" };
      }
      applySessionState(r.session, r.session.signedIn === true);
      const rooms = r.session.signedIn && r.rooms?.ok && !roomsLive
        ? { ...r.rooms, rooms: (Array.isArray(r.rooms.rooms) ? r.rooms.rooms : []).map(legacyRoom).filter(Boolean) }
        : r.rooms;
      return { ...r, ...(rooms !== undefined ? { rooms } : {}), session: { ok: true, ...r.session } };
    },
    async signIn(login, password) { retireReads(); teamsLive = false; hubAdmin = false; ownerRequestsLive = false; roomDiscoveryLive = false; const r = await call("POST", "/hub/v1/session", { login, password }); if (r.ok) applySessionState(r, true); return r; },
    async signOut() { retireReads(); const r = await call("DELETE", "/hub/v1/session"); clearSessionState(); return r; },
    /** M-5838: registered browsers. A search goes in the body, never in an address. */
    myBrowsers(scope) { return ownerRequestCall(scope, "GET", "/hub/v1/me/browsers"); },
    allBrowsers(scope, q = "") { return ownerRequestCall(scope, "POST", "/hub/v1/admin/browsers", { q }); },
    removeBrowser(scope, browser, admin = false) { return ownerRequestCall(scope, "DELETE", `/hub/v1/${admin ? "admin" : "me"}/browsers/${id(browser)}`); },
    /** M-5856: external-address usage monitoring and Hub-wide hourly external verification-code cap. */
    externalUsage(scope) { return ownerRequestCall(scope, "GET", "/hub/v1/admin/external-usage"); },
    saveExternalCodeCap(scope, capPerHour) { return ownerRequestCall(scope, "PUT", "/hub/v1/admin/external-usage/cap", { capPerHour }); },
    previewSharesOffered() { return previewSharesLive; },
    previewShareScope() { return csrf; },
    previewShares(scope, admin = false) { return ownerRequestCall(scope, "GET", admin ? "/hub/v1/admin/preview-shares" : "/hub/v1/preview-shares"); },
    createPreviewShare(scope, input) { return ownerRequestCall(scope, "POST", "/hub/v1/preview-shares", input); },
    stopPreviewShare(scope, share, admin = false) { return ownerRequestCall(scope, "DELETE", `/hub/v1/${admin ? "admin/" : ""}preview-shares/${id(share)}`); },
    previewShareSettings(scope) { return ownerRequestCall(scope, "GET", "/hub/v1/admin/preview-shares/settings"); },
    savePreviewShareSettings(scope, input) { return ownerRequestCall(scope, "PUT", "/hub/v1/admin/preview-shares/settings", input); },
    searchPreviewShareSubjects(scope, kind, q) { return ownerRequestCall(scope, "POST", "/hub/v1/admin/preview-shares/search", { kind, q }); },
    resolvePreviewSharePeople(scope, entries) { return ownerRequestCall(scope, "POST", "/hub/v1/admin/preview-shares/resolve", { entries }); },
    aiAppsScope() { return csrf; },
    roomAgentRequestScope() { return csrf; },
    requestRoomAgent(scope, roomId, input) { return ownerRequestCall(scope, "POST", "/hub/v1/rooms/" + id(roomId) + "/agent-requests", input); },
    roomAgentRequests(scope, roomId, after) { return ownerRequestCall(scope, "GET", "/hub/v1/rooms/" + id(roomId) + "/agent-requests" + (after ? "?after=" + id(after) : "")); },
    cancelRoomAgentRequest(scope, roomId, requestId) { return ownerRequestCall(scope, "DELETE", "/hub/v1/rooms/" + id(roomId) + "/agent-requests/" + id(requestId)); },
    ownerRequestsLive() { return ownerRequestsLive; },
    roomDiscoveryLive() { return roomDiscoveryLive; },
    agentRoomDiscovery(scope, exposureId, input) { return ownerRequestCall(scope, input === undefined ? "GET" : "PUT", "/hub/v1/exposures/" + id(exposureId) + "/room-discovery", input); },
    ownerAgentRequest(scope, requestId) { return ownerRequestCall(scope, "GET", "/hub/v1/agent-requests/" + id(requestId)); },
    acceptOwnerAgentRequest(scope, requestId, input) { return ownerRequestCall(scope, "POST", "/hub/v1/agent-requests/" + id(requestId) + "/accept", input); },
    declineOwnerAgentRequest(scope, requestId) { return ownerRequestCall(scope, "POST", "/hub/v1/agent-requests/" + id(requestId) + "/decline", {}); },
    ownerAgentRequests(scope, after) { return ownerRequestCall(scope, "GET", "/hub/v1/agent-requests" + (after ? "?after=" + id(after) : "")); },
    agentRequestSettings(scope, input) { return ownerRequestCall(scope, input === undefined ? "GET" : "PUT", "/hub/v1/me/agent-request-settings", input); },
    aiApps(scope) { return scope && scope === csrf ? call("GET", "/hub/v1/me/ai-apps") : Promise.resolve(retired()); },
    /** M-4795: the owner sets ({text, version}) or clears (blank text) one external agent's answer rules. */
    saveAnswerRules(scope, agentId, input) { return scope && scope === csrf ? call("PUT", `/hub/v1/me/external-agents/${id(agentId)}/answer-rules`, input) : Promise.resolve(retired()); },
    disconnectAiApp(scope, appId) { return scope && scope === csrf ? call("DELETE", `/hub/v1/me/ai-apps/${id(appId)}`) : Promise.resolve(retired()); },
    appConsent(scope, request) { return scope && scope === csrf ? call("GET", `/hub/v1/mcp/consent?${new URLSearchParams({request})}`) : Promise.resolve(retired()); },
    saveAppConsent(scope, request, value) { return scope && scope === csrf ? call("POST", "/hub/v1/mcp/consent", {request,...value}) : Promise.resolve(retired()); },
    aiAppsSettings(scope) { return scope && scope === csrf ? call("GET", "/hub/v1/admin/ai-apps") : Promise.resolve(retired()); },
    saveAiAppsSettings(scope, value) { return scope && scope === csrf ? call("PATCH", "/hub/v1/admin/ai-apps", value) : Promise.resolve(retired()); },
    resolveAiAppPeople(scope, entries) { return scope && scope === csrf ? call("POST", "/hub/v1/admin/ai-apps/resolve", { entries }) : Promise.resolve({ ok: false, code: "stale" }); },
    searchAiAppSubjects(scope, kind, q, signal) { return scope && scope === csrf ? call("GET", `/hub/v1/admin/ai-apps/search?${new URLSearchParams({kind,q})}`, undefined, signal) : Promise.resolve(retired()); },
    setRoomAiApps(scope, roomId, enabled) { return scope && scope === csrf ? call("PATCH", `/hub/v1/rooms/${id(roomId)}/ai-apps`, {enabled}) : Promise.resolve(retired()); },
    // A source captures the session CSRF: a queued write from a previous sign-in cannot use the new person's cookie.
    emailAdmin(scope) { return scope && scope === csrf ? call("GET", "/hub/v1/admin/email") : Promise.resolve(retired()); },
    saveEmailAdmin(scope, value) { return scope && scope === csrf ? call("PUT", "/hub/v1/admin/email", value) : Promise.resolve(retired()); },
    testEmailAdmin(scope) { return scope && scope === csrf ? call("POST", "/hub/v1/admin/email/test", {}) : Promise.resolve(retired()); },
    emailPreferences(scope) { return scope && scope === csrf ? call("GET", "/hub/v1/me/email") : Promise.resolve(retired()); },
    saveEmailPreferences(scope, value) { return scope && scope === csrf ? call("PUT", "/hub/v1/me/email", value) : Promise.resolve(retired()); },
    emailLanguage(scope, lang) { return scope && scope === csrf ? call("PATCH", "/hub/v1/me/email", { lang }) : Promise.resolve(retired()); },
    personPrefs(sessionCsrf) { return sessionCsrf && sessionCsrf === csrf ? call("GET", "/hub/v1/me/prefs") : Promise.resolve(retired()); },
    savePersonPrefs(sessionCsrf, favorites, onlyIfUnset = false) {
      return sessionCsrf && sessionCsrf === csrf ? call("PUT", "/hub/v1/me/prefs", { favorites, onlyIfUnset }) : Promise.resolve(retired());
    },
    agentIntroDefaultsV1: true,
    introNotice: () => call("GET", "/hub/v1/me/intro-notice"),
    acknowledgeIntroNotice: () => call("DELETE", "/hub/v1/me/intro-notice"),
    accessRequests() { return call("GET", "/hub/v1/access-requests"); },
    askAccess(input) { return call("POST", "/hub/v1/access-requests", input); },
    decideAccess(id, input) { return call("POST", "/hub/v1/access-requests/" + encodeURIComponent(id), input); },
    personPage(target) { return call("POST", "/hub/v1/person", target); },
    catalog() { return call("GET", "/hub/v1/exposures"); },
    /** #5946: ask one's own agent one test question; its result is on the catalog's row. */
    testAgent(exposureId) { return call("POST", `/hub/v1/exposures/${id(exposureId)}/test`, {}); },
    agentTests() { return call("GET", "/hub/v1/admin/agent-tests"); },
    saveAgentTests(input) { return call("PUT", "/hub/v1/admin/agent-tests", input); },
    /**
     * M-4225: who may ask an agent the signed-in owner already shared (f2d263d6 amended 12-07): allow, extend, revoke,
     * pause/resume, recent questions. Sharing itself stays in the Fleet's Settings → Hub; the Hub refuses what isn't yours.
     */
    ownerWhoMayAskV1: true,
    sharingPauseV1: true,
    sharing(exposureId, revision, sharingEpoch, paused) { return call("POST", `/hub/v1/exposures/${id(exposureId)}/sharing`, { revision, sharingEpoch, paused }); },
    previewGroupGrant(input, signal) { return call("POST", "/hub/v1/grants/preview", input, signal); },
    grant(input) { return call("POST", "/hub/v1/grants", input); },
    grantSubjectsV1: true,
    async searchGrantSubjects(exposureId, exposureRevision, kind, q, signal) {
      const out = await call("POST", `/hub/v1/exposures/${id(exposureId)}/grant-subjects/search`, { exposureRevision, kind, q }, signal);
      return signal?.aborted ? { ok: false, status: 0, code: "unreachable" } : out;
    },
    // M-3975: a pasted list of people, resolved by each place's own route → { resolved: [{ entry, match, candidates }] }
    // or { resolved: null, reason: "people-search-off" } while the administrator's People search is off.
    resolveGrantSubjects(exposureId, exposureRevision, entries) { return call("POST", `/hub/v1/exposures/${id(exposureId)}/grant-subjects/search`, { exposureRevision, kind: "person", entries }); },
    revokeGrant(grantId, revision) { return call("DELETE", `/hub/v1/grants/${id(grantId)}?revision=${id(revision)}`); },
    extendGrant(grantId, revision, days) { return call("POST", `/hub/v1/grants/${id(grantId)}/extend`, { revision, days }); },
    activity(exposureId) { return call("GET", `/hub/v1/exposures/${id(exposureId)}/activity`); },
    freeze(exposureId, revision) { return call("POST", `/hub/v1/admin/exposures/${id(exposureId)}/freeze`, { revision }); },
    rooms() { return call("GET", "/hub/v1/rooms"); },
    openRoom(exposureId, grantId) { return call("POST", "/hub/v1/rooms", { exposureId, grantId }); },
    /** #3226 D2: this client carries files (ask sends `extras.files`; upload exists); hub-attachments checks the mark. */
    filesV1: true,
    /** #3226 D: `extras.files` names the asker's own uploads in this room (only on a room whose features take files). */
    ask(roomId, idempotencyKey, text, extras = {}) {
      return call("POST", `/hub/v1/rooms/${id(roomId)}/messages`, { idempotencyKey, text, ...(Array.isArray(extras.files) && extras.files.length ? { files: extras.files } : {}) });
    },
    /** #3226 D: one file for a later question in this room, sent as is (the server types it by its name, images by
     * their bytes). → { ok: true, file: { id, name, size, mime, url } } or { ok: false, status, code }. */
    async upload(roomId, file, { onProgress = null, xhr: makeXhr = null, signal = null } = {}) {
      if (signal && signal.aborted) return { ok: false, status: 0, code: "aborted" };
      const mine = generation;
      const headers = { Accept: "application/json", "Content-Type": "application/octet-stream", "X-File-Name": encodeURIComponent(String(file && file.name || "")) };
      if (csrf) headers["X-AgEnD-Hub-CSRF"] = csrf;
      const url = `/hub/v1/rooms/${id(roomId)}/files`;
      let r;
      // M-4396: a sending bubble's bar moves with the upload — fetch reports no upload progress, so with `onProgress` the
      // same request goes by XMLHttpRequest (same headers, same answers). Without it, fetch as before.
      const Xhr = makeXhr || (typeof onProgress === "function" ? globalThis.XMLHttpRequest : null);
      if (typeof Xhr === "function") {
        try {
          r = await new Promise((resolve, reject) => {
            const x = new Xhr();
            const onAbort = () => { try { x.abort(); } catch { /* already closed */ } };
            const clean = () => { if (signal) signal.removeEventListener("abort", onAbort); };
            if (signal) signal.addEventListener("abort", onAbort, { once: true });
            x.open("POST", url, true);
            for (const [k, v] of Object.entries(headers)) x.setRequestHeader(k, v);
            if (x.upload && typeof onProgress === "function") x.upload.onprogress = (e) => { try { onProgress(e.loaded || 0, e.lengthComputable ? e.total : (file?.size || 0)); } catch { /* the page's own */ } };
            x.onload = () => { clean(); let body = null; try { body = JSON.parse(x.responseText || "null"); } catch { body = null; } resolve({ status: x.status, ok: x.status >= 200 && x.status < 300, json: async () => body }); };
            x.onerror = () => { clean(); reject(new Error("network")); };
            x.onabort = () => { clean(); reject(new Error("aborted")); };
            x.send(file);
          });
        } catch { return { ok: false, status: 0, code: signal?.aborted ? "aborted" : "unreachable" }; }
      } else {
        try { r = await fetchImpl(url, { method: "POST", headers, credentials: "same-origin", cache: "no-store", body: file, ...(signal ? { signal } : {}) }); }
        catch { return { ok: false, status: 0, code: signal?.aborted ? "aborted" : "unreachable" }; }
      }
      let json = null;
      try { json = await r.json(); } catch { json = null; }
      if (r.status === 401 && mine === generation) { retireReads(); stream.lastProvenAt = -Infinity; stream.lastProvenGen = -1; clearSessionState(); for (const fn of ended) { try { fn(json?.code); } catch { /* a listener's own failure */ } } }
      if (!r.ok) return { ok: false, status: r.status, code: (json && typeof json.code === "string" && json.code) || "failed" };
      return { ok: true, ...(json && typeof json === "object" ? json : {}) };
    },
    read(roomId, after = 0) { return call("GET", `/hub/v1/rooms/${id(roomId)}/messages?after=${id(after)}`); },
    chooseButtons(roomId, input) { return call("POST", `/hub/v1/rooms/${id(roomId)}/buttons`, input); },
    // Hub rooms (docs/design/hub-rooms-split.md, seams 1, 3 and 5). The Hub speaks them once its session lists
    // ROOMS_FEATURE; before that it has today's rooms (one asker, one agent), which roomList() still answers in the same
    // shape (kind "direct", the old item under `legacy`), and whose messages stay with hub-chat-store.js.
    roomsV1: true,
    /** The Hub answers the rooms calls (seam 1) — otherwise only roomList() is meaningful. */
    roomsLive() { return roomsLive; },
    teamsLive() { return teamsLive; },
    /** M-4147: the signed-in person is a Hub admin (the session's `admin`): only they are offered whole AD groups. */
    hubAdmin() { return hubAdmin; },
    /**
     * → { ok, rooms: [{ id, kind: "direct" | "group", name, people, agents, online, unread, lastAt, lastText, lastAuthor }] }.
     * `?v=2` (Ridge, #3858): the combined list; GET /hub/v1/rooms itself stays direct-only for older cached tabs, and a
     * server without rooms ignores the parameter (its answer is then normalised here).
     */
    async roomList() {
      const r = await call("GET", "/hub/v1/rooms?v=2" + (ownerRequestsLive ? "&ownerRequests=1" : ""));
      if (!r.ok || roomsLive) return r;
      return { ...r, rooms: (Array.isArray(r.rooms) ? r.rooms : []).map(legacyRoom).filter(Boolean) };
    },
    /** → { ok, room, me: { role }, members: [Member], settings: { allMention, historyForNew } } */
    room(roomId) { return call("GET", `/hub/v1/rooms/${id(roomId)}`); },
    /** A group room: { name, people: [personId], teams: [teamId], groups: [groupId], agents: [exposureId], assistant }. */
    roomPurposeV1: true,
    createRoom(input) { return call("POST", "/hub/v1/rooms", input); },
    /** { name?, allMention?, historyForNew?, assistant?, archived? } */
    updateRoom(roomId, patch) { return call("PATCH", `/hub/v1/rooms/${id(roomId)}`, patch); },
    /** One member: { kind: "person" | "team" | "group" | "agent" | "assistant", id? } (the assistant has no id). */
    addRoomMember(roomId, member) { return call("POST", `/hub/v1/rooms/${id(roomId)}/members`, member); },
    removeRoomMember(roomId, memberId) { return call("DELETE", `/hub/v1/rooms/${id(roomId)}/members/${id(memberId)}`); },
    /** A page of Message, newest last: the latest `limit`, or those before the message `before`. */
    roomMessages(roomId, { before, limit } = {}) {
      const q = new URLSearchParams();
      if (before) q.set("before", String(before));
      if (Number.isSafeInteger(limit) && limit > 0) q.set("limit", String(limit));
      const query = q.toString();
      return call("GET", `/hub/v1/rooms/${id(roomId)}/messages${query ? `?${query}` : ""}`);
    },
    /** { text, mentions: ["all" | "assistant" | exposureId], replyTo?, files?: [fileId], idempotencyKey } → the stored Message. */
    sendRoomMessage(roomId, { text, mentions = [], replyTo, files, idempotencyKey }) {
      return call("POST", `/hub/v1/rooms/${id(roomId)}/messages`, { text, mentions, idempotencyKey,
        ...(replyTo ? { replyTo } : {}), ...(Array.isArray(files) && files.length ? { files } : {}) });
    },
    /** M-3127 C: messages with these words in the group rooms I am in → { hits, cursor? } (newest first). */
    searchRoomMessages(q, { limit, cursor } = {}) {
      const p = new URLSearchParams({ q: String(q || "") });
      if (Number.isSafeInteger(limit) && limit > 0) p.set("limit", String(limit));
      if (cursor) p.set("cursor", String(cursor));
      return call("GET", `/hub/v1/rooms/search?${p.toString()}`);
    },
    /** M-3127: add (`on`) or take back my reaction `emoji` on a group-room message → { reactions }. */
    reactRoomMessage(roomId, messageId, emoji, on) { return call("POST", `/hub/v1/rooms/${id(roomId)}/messages/${id(messageId)}/reactions`, { emoji: String(emoji), on: on === true }); },
    /** M-3340: my own pins in a group room (nobody else's) → { pins: [{ messageId, pinnedAt, message }] }, newest first. */
    roomPins(roomId) { return call("GET", `/hub/v1/rooms/${id(roomId)}/pins`); },
    /** M-3533 R1: a Hub that serves rooms' offices (with the session's room-office-v1). */
    roomOfficeV1: true,
    /** M-3533 R1: a group room's office, as a share link's /state reads (409 office-off while a manager has it off). */
    roomOfficeState(roomId) { return call("GET", `/hub/v1/rooms/${id(roomId)}/office/state`); },
    /** M-3340: pin (`on`) or unpin a group-room message for me only → { pins }. Past 50: the Hub refuses (pins-full). */
    ownedMessages(before = null) {
      const query = before ? `?at=${encodeURIComponent(before.at)}&id=${id(before.id)}` : "";
      return call("GET", `/hub/v1/agent-messages${query}`);
    },
    ownedMessage(messageId) { return call("GET", `/hub/v1/agent-messages/${id(messageId)}`); },
    deleteOwnedMessage(messageId) { return call("DELETE", `/hub/v1/agent-messages/${id(messageId)}`); },
    deleteRoomMessage(roomId, messageId) { return call("DELETE", `/hub/v1/rooms/${id(roomId)}/messages/${id(messageId)}`); },
    /** M-4399: take back my own open question (it stays; its open answers end as withdrawn). */
    withdrawRoomQuestion(roomId, messageId) { return call("POST", `/hub/v1/rooms/${id(roomId)}/messages/${id(messageId)}/withdraw`, {}); },
    /** M-5858: room manager withdraws only the confirmed waiting question ids visible in this group room. */
    withdrawAllRoomQuestions(roomId, questionIds) { return call("POST", `/hub/v1/rooms/${id(roomId)}/withdraw-waiting`, { questionIds }); },
    pinRoomMessage(roomId, messageId, on) { return call(on ? "PUT" : "DELETE", `/hub/v1/rooms/${id(roomId)}/pins/${id(messageId)}`); },
    /** Read through `upTo` (an open room's newest message); without it (M-4116: Mark as read), the whole room. */
    markRoomRead(roomId, upTo) { return call("POST", `/hub/v1/rooms/${id(roomId)}/read`, upTo === undefined ? {} : { upTo }); },
    /**
     * The one live stream of everything this person may see (seam 1): `handlers[name](data)` for each of ROOM_EVENTS,
     * on the tab's one stream (which also carries the notices). A refused stream (CLOSED) calls onClosed once; a
     * transient drop reconnects by itself. → unsubscribe.
     */
    subscribeRooms(handlers = {}, onClosed = () => {}) {
      if (!roomsLive) return () => {};
      const mine = {};
      for (const name of ROOM_EVENTS) if (typeof handlers[name] === "function") mine[name] = (data) => { if (data && typeof data === "object") handlers[name](data); };
      // M-4023: `reconnected()` — the stream dropped and is open again; what was sent meanwhile is not replayed.
      // M-4116: a refused stream (CLOSED: a reconnect after sleep or a network change answered 429/5xx, a Hub restart) used to
      // end this subscription for good, so the list's unread, the notifier and the invitations heard nothing more until a
      // reload (the list's badge then waited for its 30 s read). Now onClosed is told and the subscription joins the stream
      // again after a backoff (2 s, doubling, at most 30 s; back to 2 s once a stream opens), then catches up as on a reconnect.
      let off = null, timer = null, stopped = false, tries = 0;
      const reopened = (info) => { tries = 0; if (typeof handlers.reconnected === "function") handlers.reconnected(info); };
      const join = (again) => {
        off = listen(streamUrl(codeNotices ? 3 : 2), mine, () => {
          off = null;
          try { onClosed(); } catch { /* a subscriber's own failure */ }
          if (stopped || !roomsLive) return;
          timer = setTimeout(() => { timer = null; if (!stopped && roomsLive) join(true); }, Math.min(ROOM_STREAM_RETRY_MAX_MS, ROOM_STREAM_RETRY_MS * 2 ** tries++));
        }, reopened, again);
      };
      join(false);
      return () => { stopped = true; if (timer) clearTimeout(timer); timer = null; off?.(); off = null; };
    },
    /** W2-13: coalesce a foreground/focus wake into the stream's 250 ms settle window. */
    scheduleWake,
    wakeSettleMs: WAKE_SETTLE_MS,
    // Seam 3: agents enter a room by their owner's consent.
    inviteToRoom(roomId, input) { return call("POST", `/hub/v1/rooms/${id(roomId)}/invitations`, input); },
    invitations() { return call("GET", "/hub/v1/invitations"); },
    acceptInvitation(invitationId) { return call("POST", `/hub/v1/invitations/${id(invitationId)}/accept`, {}); },
    declineInvitation(invitationId) { return call("POST", `/hub/v1/invitations/${id(invitationId)}/decline`, {}); },
    // Seam 5: teams, who may open rooms, and the administrator's list of rooms (names and members, no content).
    // Role settings: calls remain authoritative on the Hub, never in these display flags.
    roleSettingsV1: true,
    roleAuditFiltersV1: true,
    roles() { return call("GET", "/hub/v1/roles"); },
    roleResolve(entries) { return call("POST", "/hub/v1/roles/resolve", { entries }); },
    roleSearch(kind,q) { return call("GET", `/hub/v1/roles/search?${new URLSearchParams({kind,q})}`); },
    rolePreview(policy) { return call("POST", "/hub/v1/roles/preview", {policy}); },
    roleApply(policy,previewDigest) { return call("POST", "/hub/v1/roles/apply", {policy,previewDigest}); },
    roleRootPreview() { return call("POST", "/hub/v1/roles/root-self/preview", {}); },
    roleRootApply(previewDigest) { return call("POST", "/hub/v1/roles/root-self/apply", {previewDigest}); },
    roleAudit(cursor, filters = {}) { const query = new URLSearchParams(); for (const key of ["from", "to", "person", "action"]) if (filters[key] !== undefined && filters[key] !== "") query.set(key, String(filters[key])); if (cursor) query.set("cursor", cursor); return call("GET", `/hub/v1/roles/audit${query.size ? `?${query}` : ""}`); },
    roleNotices() { return call("GET", "/hub/v1/roles/notices"); },
    // M-5866: the audit record. What is asked goes in the body, never in the address.
    auditRecord() { return call("GET", "/hub/v1/audit/record"); },
    auditRecordSearch(question) { return call("POST", "/hub/v1/audit/record/search", question); },
    auditExport() { return call("GET", "/hub/v1/audit/record/export"); },
    auditExportStart(question) { return call("POST", "/hub/v1/audit/record/export", question); },
    auditExportCancel(exportId) { return call("POST", `/hub/v1/audit/record/export/${id(exportId)}/cancel`, {}); },
    auditExportUrl(exportId) { return `/hub/v1/audit/record/export/${id(exportId)}/file`; },
    auditRecordNotices() { return call("GET", "/hub/v1/audit/record/notices"); },
    auditRecordNoticeSeen(notice) { return call("POST", `/hub/v1/audit/record/notices/${Number(notice)}/seen`, {}); },
    acknowledgeRoleNotice(noticeId) { return call("POST", `/hub/v1/roles/notices/${id(noticeId)}/ack`, {}); },
    teamSettings() { return call("GET", "/hub/v1/teams/settings"); },
    saveTeamSettings(input) { return call("PUT", "/hub/v1/teams/settings", input); },
    teams() { return call("GET", "/hub/v1/teams"); },
    team(teamId) { return call("GET", `/hub/v1/teams/${id(teamId)}`); },
    createTeam(input) { return call("POST", "/hub/v1/teams", input); },
    updateTeam(teamId, patch) { return call("PATCH", `/hub/v1/teams/${id(teamId)}`, patch); },
    deleteTeam(teamId) { return call("DELETE", `/hub/v1/teams/${id(teamId)}`); },
    async teamSuggestions(kind, q, teamId, signal) {
      const s = new URLSearchParams({ kind: String(kind), q: String(q ?? "") });
      if (teamId != null) s.set("teamId", String(teamId));
      const out = await call("GET", `/hub/v1/teams/candidates?${s}`, undefined, signal);
      return signal?.aborted ? { ok: false, status: 0, code: "unreachable" } : out;
    },
    teamResolve(entries, teamId) { return call("POST", "/hub/v1/teams/candidates", { kind: "person", entries, ...(teamId != null ? { teamId: String(teamId) } : {}) }); },
    roomResolve(entries) { return call("POST", "/hub/v1/rooms/candidates", { entries }); },
    roomCreators() { return call("GET", "/hub/v1/admin/rooms/creators"); },
    saveRoomCreators(input) { return call("PUT", "/hub/v1/admin/rooms/creators", input); },
    adminRooms() { return call("GET", "/hub/v1/admin/rooms"); },
    // Track U2 (dev-claude2): pickers, roles, invitations, leave, the agent's rooms, admin rooms.
    // Leaving is removeRoomMember(roomId, <my id>) (409 last-manager); `me.assistant` comes with roomList()'s answer.
    /** The new-room and add-member pickers → { ok, candidates: [{ kind: "person" | "team" | "group" | "agent", id, name, people?, owner?: { name }, mine? }] }. */
    roomOwnAgentCandidates(roomId, q) {
      return call("GET", `/hub/v1/rooms/${id(roomId)}/own-agent-candidates?${new URLSearchParams({ q: String(q ?? "") })}`);
    },
    roomCandidates(q, kind, signal) {
      const s = new URLSearchParams({ q: String(q ?? "") });
      if (kind) s.set("kind", kind);
      if (kind === "agent" && roomDiscoveryLive) s.set("discovery", "1");
      return call("GET", `/hub/v1/rooms/candidates?${s}`, undefined, signal);
    },
    /**
     * A chosen AD group's label and head count → { ok, kind: "group", id, name, people } (its direct members now, nested
     * groups not followed; creating the room or adding the group reads the list again). 503 group-unavailable when the
     * directory cannot read the whole list.
     */
    roomGroup(groupId) { return call("GET", `/hub/v1/rooms/candidates/group/${id(groupId)}`); },
    /** 設為房間管理員 / 改為成員. */
    setRoomMemberRole(roomId, memberId, role) { return call("PATCH", `/hub/v1/rooms/${id(roomId)}/members/${id(memberId)}`, { role }); },
    /** A room manager withdraws a pending (or clears an expired) invitation; 重新邀請 is a new inviteToRoom(). */
    cancelRoomInvitation(roomId, invitationId) { return call("DELETE", `/hub/v1/rooms/${id(roomId)}/invitations/${id(invitationId)}`); },
    /** The rooms one of my shared agents is in → { ok, rooms: [{ id, name, people, memberId }] }; 退出這個房間 is removeRoomMember(id, memberId). */
    agentRooms(exposureId) { return call("GET", `/hub/v1/exposures/${id(exposureId)}/rooms`); },
    /** 管理 → 房間: 加入自己成為房間管理員 (the room gets a system line). */
    joinRoomAsAdmin(roomId) { return call("POST", `/hub/v1/admin/rooms/${id(roomId)}/join`, {}); },
    /** 管理 → 房間: 封存. */
    archiveRoomAsAdmin(roomId, archived = true) { return call("PATCH", `/hub/v1/admin/rooms/${id(roomId)}`, { archived }); },
    /** M-5858: one-time preview and clean-up of old waiting questions whose agent already answered the same asker later. */
    roomWaitingCleanup() { return call("GET", "/hub/v1/admin/rooms/waiting-cleanup"); },
    runRoomWaitingCleanup() { return call("POST", "/hub/v1/admin/rooms/waiting-cleanup", {}); },
    pairings() { return call("GET", "/hub/v1/pairings"); },
    quickPairingV1: true,
    createQuickPairing(label) { return call("POST", "/hub/v1/quick-pairing", { label }); },
    quickPairing(pairingId) { return call("GET", `/hub/v1/quick-pairing${pairingId ? `?id=${id(pairingId)}` : ""}`); },
    stopQuickPairing(pairingId) { return call("POST", `/hub/v1/quick-pairing/${id(pairingId)}/stop`); },
    revokeOwnFleet(fleetId, generation) { return call("POST", `/hub/v1/fleets/${id(fleetId)}/revoke`, { generation }); },
    // A cached notice renderer calls with no version and must never receive a code row it would label as group approval.
    pairingNoticesV3: true,
    pairingNotices(version = 2) { return call("GET", `/hub/v1/notices?v=${version === 3 && codeNotices ? 3 : 2}`); },
    directorySecurityNoticesV1: true,
    directorySecurityNotices({ before, limit = 25 } = {}) {
      const query = new URLSearchParams({ limit: String(limit) });
      if (before) query.set("before", before);
      return call("GET", `/hub/v1/security-notices/directory?${query}`);
    },
    acknowledgeDirectorySecurityNotice(noticeId) { return call("POST", `/hub/v1/security-notices/directory/${id(noticeId)}/ack`); },
    /** The Hub's stream begins with the complete current snapshot; no bootstrap GET is needed. */
    pairingNoticeSnapshotV1: typeof EventSource !== "undefined",
    reviewPairingNotice(noticeId) { return call("POST", `/hub/v1/notices/${id(noticeId)}/review`); },
    acknowledgePairingNotice(noticeId) { return call("POST", `/hub/v1/notices/${id(noticeId)}/ack`); },
    subscribePairingNotices(fn, onClosed = () => {}, version = 2) {
      return listen(streamUrl(version), { notices: (value) => { if (value && Array.isArray(value.notices)) fn(value.notices); } }, onClosed);
    },
    cancelPairing(pairingId) { return call("POST", `/hub/v1/pairings/${id(pairingId)}/cancel`); },
    confirmPairing(pairingId, fingerprint) { return call("POST", `/hub/v1/pairings/${id(pairingId)}/confirm`, { fingerprint }); },
    companyJoinSettings() { return call("GET", "/hub/v1/admin/company-join"); },
    adminOverview() { return call("GET", "/hub/v1/admin/overview"); },
    /** B2 capability, not permission: the server still checks the configured administrator on every call. */
    enrolmentCodeV1: true,
    enrolmentCodes() { return call("GET", "/hub/v1/admin/enrolment-codes"); },
    createEnrolmentCode(input) { return call("POST", "/hub/v1/admin/enrolment-codes", input); },
    revokeEnrolmentCode(codeId) { return call("POST", `/hub/v1/admin/enrolment-codes/${id(codeId)}/revoke`, {}); },
    createPairing(login) { return call("POST", "/hub/v1/admin/pairings", { login }); },
    approvePairing(pairingId, fingerprint) { return call("POST", `/hub/v1/admin/pairings/${id(pairingId)}/approve`, { fingerprint }); },
    // M-5221: what a connected Fleet shares → { agents: [{ id, name, revision, state }] }; freeze(id, revision) stops one.
    fleetAgents(fleetId) { return call("GET", `/hub/v1/admin/fleets/${id(fleetId)}/exposures`); },
    revokeFleet(fleetId) { return call("POST", `/hub/v1/admin/fleets/${id(fleetId)}/revoke`); },
    // #3298 S-89 (experimental, off unless the session lists "group-policy-v1"): group permissions, admin only; the welcome, any
    // signed-in person (display only — every action still asks the server).
    groupPolicy() { return call("GET", "/hub/v1/admin/group-policy"); },
    resolveGroup(dn) { return call("POST", "/hub/v1/admin/group-policy/resolve", { dn }); },
    /** M-2932 (Hub UX U2, S2): a prefix search of the directory's groups — input feedback only; choosing one still resolves its DN. */
    searchGroups(q) { return call("POST", "/hub/v1/admin/group-policy/search", { q }); },
    searchAllowedPeople(q, signal) { return call("POST", "/hub/v1/admin/group-policy/people/search", { q }, signal); },
    resolveAllowedPeople(entries) { return call("POST", "/hub/v1/admin/group-policy/people/resolve", { entries }); },
    /** #3698 r1: the public join metadata a Fleet's discovery reads — its features name company-join-v1 only while joining is ON. */
    joinMetadata() { return call("GET", "/hub/v1/join/metadata"); },
    previewGroupPolicy(policy) { return call("POST", "/hub/v1/admin/group-policy/preview", { policy }); },
    /** The policy that was previewed and that preview's digest: the server applies only its own sealed candidate for them. */
    saveGroupPolicy(policy, previewDigest) { return call("PUT", "/hub/v1/admin/group-policy", { policy, previewDigest }); },
    /** One exact paused resource: its own revision, and the policy and suspension-record (lifecycle) revisions the page was shown. */
    resumeGroupResource(resource, expectedPolicyRevision, expectedLifecycleRevision) {
      return call("POST", "/hub/v1/admin/group-policy/resources/resume", { resource, expectedPolicyRevision, expectedLifecycleRevision });
    },
    welcome() { return call("GET", "/hub/v1/me/welcome"); },
    // M-3137 / M-3136 (versions spec §2.3): the signed-in person's own active Fleets with their version state (the banner).
    myFleets() { return call("GET", "/hub/v1/me/fleets"); },
    // M-3162 / M-3161: Administration → Overview's counts for Today or 7 days, in the viewer's time zone (counts only).
    adminDashboard({ range = "7d", timeZone = "UTC" } = {}) { return call("GET", `/hub/v1/admin/dashboard?range=${encodeURIComponent(range)}&timeZone=${encodeURIComponent(timeZone)}`); },
    // M-3141 / M-3138 (versions spec §3.1): the Hub's recommended AgEnD version — read, preview (nothing saved), save.
    // M-3592: how long a sign-in lasts (Administration → Sign-in).
    // M-3975: the people list for search (Administration → People search): status, the switch, Refresh now.
    peopleIndex() { return call("GET", "/hub/v1/admin/people-index"); },
    savePeopleIndex(input) { return call("PUT", "/hub/v1/admin/people-index", input); },
    refreshPeopleIndex() { return call("POST", "/hub/v1/admin/people-index/refresh", {}); },
    sessionLimits() { return call("GET", "/hub/v1/admin/session-limits"); },
    saveSessionLimits(input) { return call("PUT", "/hub/v1/admin/session-limits", input); },
    /** M-4143: ask the directory about one person now ("realm/objectId"); { eligible, sessionsEnded }. */
    checkPersonWithDirectory(person) { return call("POST", "/hub/v1/admin/people/check", { person }); },
    permissionPage(after = null) { return ownerRequestCall(csrf, "POST", "/hub/v1/admin/people/permissions-page", { after }); },
    /** S-300: what one person can do and from where ("realm/objectId"); read only, kept directory answers only. */
    personPermissions(person) { return call("POST", "/hub/v1/admin/people/permissions", { person }); },
    // M-4143: people the Hub knows (its own rows, no directory read), so a disabled or removed person is still found.
    searchKnownPeople(q, signal) { return call("POST", "/hub/v1/admin/people/known", { q }, signal); },
    recommendedVersion() { return call("GET", "/hub/v1/admin/recommended-version"); },
    previewRecommendedVersion(input) { return call("POST", "/hub/v1/admin/recommended-version/preview", input); },
    saveRecommendedVersion(input) { return call("PUT", "/hub/v1/admin/recommended-version", input); },
    // M-3145 / M-3144 (versions spec §4.2, §4.5): update the Fleets that allow it — one or many ids, the target always
    // the saved recommendation (ifRevision guards it) — and cancel a waiting request.
    updateFleets(input) { return call("POST", "/hub/v1/admin/fleet-updates", input); },
    cancelFleetUpdate(requestId) { return call("POST", `/hub/v1/admin/fleet-updates/${encodeURIComponent(requestId)}/cancel`, {}); },
    // M-2682: Administration → This Hub — what it is, and its rename (two steps: the server binds the second to the first).
    thisHub() { return call("GET", "/hub/v1/admin/hub"); },
    prepareHubName(name) { return call("POST", "/hub/v1/admin/hub/name/prepare", { name }); },
    commitHubName(ref) { return call("POST", "/hub/v1/admin/hub/name/commit", { ref }); },
    /** This client has the This Hub calls (a cached older client does not: the card is then left out). */
    thisHubV1: true,
    // M-3887 S2: AgEnD on this Hub — the Hub host's own update card (read, check, answer; only the configured administrator presses).
    hubUpdate() { return call("GET", "/hub/v1/admin/hub-update"); },
    checkHubUpdate() { return call("POST", "/hub/v1/admin/hub-update/check", {}); },
    answerHubUpdate(body) { return call("POST", "/hub/v1/admin/hub-update/answer", body); },
    /** This client has the hub-update calls (an older cached client does not: the card is then left out). */
    hubSelfUpdateV1: true,
    /** Paired with directory-editor-v1 and the current read DTO; cached clients cannot offer the editor. */
    directoryEditorV1: true,
    directorySettings(signal) { return call("GET", "/hub/v1/admin/hub/directory", undefined, signal); },
    prepareDirectorySettings(input, signal) { return call("POST", "/hub/v1/admin/hub/directory/prepare", input, signal); },
    testDirectorySettings(input, signal) { return call("POST", "/hub/v1/admin/hub/directory/test", input, signal); },
    saveDirectorySettings(input, signal) { return call("POST", "/hub/v1/admin/hub/directory/save", input, signal); },
    cancelDirectorySettings(input) { return call("POST", "/hub/v1/admin/hub/directory/cancel", input); },
    inspectDirectoryCa(input, signal) { return call("POST", "/hub/v1/admin/hub/directory/ca/inspect", input, signal); },
    fetchDirectoryCa(input, signal) { return call("POST", "/hub/v1/admin/hub/directory/ca/fetch", input, signal); },
    /** This client has the group permissions calls (a cached older client does not: the pages then hide them). */
    groupPolicyV1: true,
    // Track A (Sentinel): the room assistant's admin page.
    assistantAdminV1: true,
    assistantSettings() { return call("GET", "/hub/v1/admin/assistant"); },
    saveAssistantSettings(input) { return call("PUT", "/hub/v1/admin/assistant", input); },
    assistantUsage() { return call("GET", "/hub/v1/admin/assistant/usage"); },
    stopRoomAssistant(roomId) { return call("POST", `/hub/v1/admin/assistant/rooms/${id(roomId)}/stop`); },
  };
}

/**
 * S3c (S-55): the member fleet's client — this fleet's own endpoints (/api/hub/member/*, local admin only, never the
 * public link). Exposures: the list; publish/revise through the Settings confirmation (a 202 is "waiting for your
 * confirmation": `pending` and `settled`, a promise of the decision); withdraw at once (ok once saved; remote
 * "pending": the Hub learns it with the next snapshot). An older host (404): { ok: false, error: "unavailable" }.
 * `confirm` is settings-confirm.js (loaded with the card): { api, isPendingResponse, track, newKey }.
 */
export function createMemberClient({ confirm, pollMs = 5000, doc = typeof document !== "undefined" ? document : null, timers = globalThis }) {
  let pairingNotices = [], noticeEpoch = 0, noticeReview = false;
  const noticeReaders = new Set();
  const listed = async () => {
    const r = await confirm.api("/api/hub/member/exposures");
    return r.ok && r.body && Array.isArray(r.body.exposures) ? r.body.exposures : r.status === 404 ? null : [];
  };
  const fail = (r) => ({ ok: false, error: r.status === 404 ? "unavailable" : (r.body && typeof r.body.error === "string" ? r.body.error : "unsaved") });
  const owner = async (path, body) => {
    try {
      const r = await confirm.api(path, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
      if (r.ok && r.body && r.body.ok === true) return r.body;
      // 404: this host has no owner routes, or no member is composed (the route's own `unavailable` 404).
      return { ok: false, error: r.status === 404 ? "absent" : r.body && typeof r.body.error === "string" ? r.body.error : "unavailable" };
    } catch { return { ok: false, error: "unavailable" }; }
  };
  const ownerPath = (exposureId) => `/api/hub/member/agents/${encodeURIComponent(exposureId)}`;
  // S-325: an at-once owner write. A refusal keeps its code (`conflict`, `denied`…); 404 is an older host ("absent").
  const ownerWrite = async (method, path, body, key) => {
    let r;
    try { r = await confirm.api(path, { method, headers: { "Idempotency-Key": key }, body: JSON.stringify(body) }); }
    catch { return { ok: false, error: "uncertain" }; }
    if (r && r.ok && r.body && r.body.ok === true) return r.body;
    if (r && r.status === 404) return { ok: false, error: "absent" };
    return { ok: false, error: r && r.body && typeof r.body.error === "string" ? r.body.error : "uncertain" };
  };
  // Pairing (S3c PR B): GET the projection; connect / confirm / disconnect go through the Settings confirmation (a 202:
  // "sent for confirmation", followed in the background; the poll shows the result); cancel at once.
  const pairingNow = async () => {
    const mine = noticeEpoch, version = noticeReaders.size ? 3 : 2;
    const r = await confirm.api(`/api/hub/member/pairing?v=2${version === 3 ? "&notices=3" : ""}`);
    if (r.ok && r.body && r.body.pairing) {
      if (mine === noticeEpoch) {
        noticeReview = r.body.noticeReview === true;
        pairingNotices = Array.isArray(r.body.notices) ? r.body.notices.filter(n => n && typeof n === "object"
          && (n.source === undefined || n.source === "group" || n.source === "manual" || n.source === "code" && version === 3)) : [];
      }
      return r.body.pairing;
    }
    if (mine === noticeEpoch) { pairingNotices = []; noticeReview = false; }
    return { state: "held", hold: r.status === 404 ? "unavailable" : "unsaved" };
  };
  const step = async (name, body) => {
    const r = await confirm.api(`/api/hub/member/pairing/${name}`, { method: "POST", headers: { "Idempotency-Key": confirm.newKey("hub") }, body: JSON.stringify(body || {}) });
    if (confirm.isPendingResponse(r)) {
      const settled = Promise.resolve(confirm.track(r.body.pending_change, "hub"));
      void settled.catch(() => {});
      return { ok: true, pendingConfirmation: true, settled, pairing: await pairingNow() };
    }
    if (r.status === 404) return { ok: false, error: "unavailable" };
    return r.body && typeof r.body === "object" ? r.body : { ok: false, error: "unsaved" };
  };
  const listeners = new Set();
  let timer = null, inFlight = false;
  const tick = async () => {
    timer = null;
    if (!listeners.size) return;
    if (!(doc && doc.hidden) && !inFlight) {
      inFlight = true;
      try { const p = await pairingNow(); for (const fn of listeners) { try { fn(p); } catch { /* a listener's own failure */ } } } catch { /* the next tick */ }
      finally { inFlight = false; }
    }
    if (listeners.size) timer = timers.setTimeout(tick, pollMs);
  };
  return {
    stub: false, member: true,
    pairing: pairingNow,
    pairingNotices: () => pairingNotices,
    noticeReviewAvailable: () => noticeReview,
    async reviewPairingNotice(noticeId, shown) {
      if (!noticeReview || shown?.state !== "paired" || !shown.binding || !shown.hub?.hubId) return { ok: false };
      const result = await confirm.api(`/api/hub/member/pairing/notices/${encodeURIComponent(noticeId)}/review`, {
        method: "POST", body: JSON.stringify({ binding: shown.binding, hubId: shown.hub.hubId }),
      });
      return { ok: result.ok && result.body?.ok === true };
    },
    /** Presentation lease only. Cached renderers never call this and continue to receive v2. */
    usePairingNoticeVersion(version) {
      if (version !== 3) return () => {};
      const reader = {}; if (!noticeReaders.size) noticeEpoch++; noticeReaders.add(reader);
      return () => { if (noticeReaders.delete(reader) && !noticeReaders.size) { noticeEpoch++; pairingNotices = pairingNotices.filter(n => n.source !== "code"); } };
    },
    async connect({ address, code }) {
      const a = String(address || "").trim(), c = String(code || "").trim();
      if (!ADDRESS_HINT.test(a)) return { ok: false, error: "address" };
      if (!CODE_HINT.test(c)) return { ok: false, error: "code" };
      return step("connect", { address: a, code: c });
    },
    confirmFingerprint(digest) { return step("confirm", { digest }); },
    /** `shown`: the pairing the page showed when the person chose Disconnect (never re-read after their dialog). */
    async disconnect(shown) {
      // #3115 r2: exactly the pairing shown — its hub and bindingId; the server refuses any other (a replacement, a re-pair).
      const hubId = shown && (shown.hub ? shown.hub.hubId : shown.hubId), binding = shown && shown.binding;
      if (!hubId || !binding) return { ok: false, error: "conflict" };
      const r = await step("disconnect", { hubId, binding }); return r.ok ? { ok: true, remote: "pending", ...(r.pendingConfirmation ? { pendingConfirmation: true, settled: r.settled } : {}) } : { ok: false, error: r.error === "unsaved" ? "unsaved" : "conflict" }; },
    async cancel() { const r = await confirm.api("/api/hub/member/pairing/cancel", { method: "POST", body: "{}" }); return r.ok && r.body && r.body.pairing ? r.body.pairing : pairingNow(); },
    /** The local status, every pollMs while visible (one request at a time; none while hidden); stops with the last listener. */
    subscribe(fn) { listeners.add(fn); if (!timer) timer = timers.setTimeout(tick, pollMs); return () => { listeners.delete(fn); if (!listeners.size && timer) { timers.clearTimeout(timer); timer = null; } }; },
    // M-3145 (versions spec §4.1; API M-3144, Ridge): the owner's switch for updates started by this Hub's administrator.
    // An older host (404) answers ok: false, and the switch is not drawn.
    async hubUpdateConsent() { const r = await confirm.api("/api/settings/hub/update-consent"); return r.ok && r.body && typeof r.body === "object" ? { ok: true, ...r.body } : { ok: false, status: r.status }; },
    async setHubUpdateConsent(on) {
      const r = await confirm.api("/api/settings/hub/update-consent", { method: "PUT", body: JSON.stringify({ on: on === true }) });
      return r.ok && r.body && typeof r.body === "object" ? { ok: true, ...r.body } : { ok: false, status: r.status };
    },
    async exposures() { const rows = await listed(); return rows || []; },
    // M-4183 S-323: the owner's reads over owner-manage-v1 (the slice-2 routes, local admin only). Each answer is the
    // route's own: { ok: true, value } (the list adds `state`), or { ok: false, error } with the Hub's or the route's code;
    // a host without the routes (404) is "absent" and the page keeps today's section.
    ownerManageV1: true,
    ownerView(cursor) { return owner(`/api/hub/member/agents${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`); },
    ownerDetail(exposureId) { return owner(`/api/hub/member/agents/${encodeURIComponent(exposureId)}`); },
    ownerGrants(exposureId, cursor) { return owner(`/api/hub/member/agents/${encodeURIComponent(exposureId)}/grants${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`); },
    ownerActivity(exposureId) { return owner(`/api/hub/member/agents/${encodeURIComponent(exposureId)}/activity`); },
    ownerRooms(exposureId, cursor) { return owner(`/api/hub/member/agents/${encodeURIComponent(exposureId)}/rooms${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`); },
    // M-4183 S-324: the reads that carry a body (a search or pasted list; a group's preview), POST and never stored, and the
    // held change that widens who may ask (G2): one Settings confirmation for every item, followed to its decision.
    ownerSearch(exposureId, body) { return owner(`/api/hub/member/agents/${encodeURIComponent(exposureId)}/search`, body); },
    ownerGrantPreview(exposureId, body) { return owner(`/api/hub/member/agents/${encodeURIComponent(exposureId)}/grant-preview`, body); },
    /**
     * { ok: true, partial, items } once applied (each item's own outcome); { ok: false, error } otherwise: the route's
     * refusal before anything was held (`conflict` when the Hub no longer confirms a name), "absent" (an older host),
     * "not-applied" with the decided `state` and its `reason` (turned down, expired, withdrawn, failed: `detail` says why;
     * a confirmation that ended part-way keeps the items' own outcomes in `items`, Prism #4894), or "uncertain" (the answer
     * was lost: the page reads the Hub again). `onPending(id)` names the held request while it waits.
     */
    async ownerApply(items, { label, onPending } = {}) {
      let r;
      try { r = await confirm.api("/api/hub/member/agents/changes", { method: "POST", headers: { "Idempotency-Key": confirm.newKey("hub") }, body: JSON.stringify({ items }) }); }
      catch { return { ok: false, error: "uncertain" }; }
      if (!confirm.isPendingResponse(r)) return { ok: false, error: r.status === 404 ? "absent" : r.body && typeof r.body.error === "string" ? r.body.error : "uncertain" };
      try { onPending?.(r.body.pending_change.id); } catch { /* the page's own failure */ }
      let view;
      try { view = await confirm.track(r.body.pending_change, label); } catch { return { ok: false, error: "uncertain" }; }
      const result = view?.outcome?.result, receipts = result && result.ok === true && Array.isArray(result.items) ? result.items : null;
      if (view?.state !== "applied") {
        const detail = typeof view?.outcome?.detail === "string" ? /^apply_rejected: ([a-z_-]{1,64})$/.exec(view.outcome.detail)?.[1] : undefined;
        const reason = typeof view?.outcome?.reason_code === "string" ? view.outcome.reason_code : undefined;
        return { ok: false, error: "not-applied", state: view?.state ?? "unknown", ...(reason ? { reason } : {}), ...(detail ? { detail } : {}), ...(receipts ? { items: receipts } : {}) };
      }
      return result && result.ok === true && Array.isArray(result.items) ? { ok: true, partial: result.partial === true, items: result.items } : { ok: false, error: "uncertain" };
    },
    // M-4183 S-325: the writes that run at once (narrowing, and the owner's own intro and usage line: G2). Each carries the
    // page's operation id as its Idempotency-Key (G10), so a resend with the same key replays on the Hub. A lost answer
    // (no response, a 5xx, a body without a code) is "uncertain": the page reads the Hub again and says so.
    ownerRevoke(exposureId, grantId, revision, key) { return ownerWrite("DELETE", `${ownerPath(exposureId)}/grants/${encodeURIComponent(grantId)}`, { revision }, key); },
    /** #5946: ask this agent one test question. Its result is on the owner's view. */
    ownerTest(exposureId) { return ownerWrite("POST", `${ownerPath(exposureId)}/test`, {}, confirm.newKey("hub")); },
    ownerPause(exposureId, { revision, sharingEpoch }, key) { return ownerWrite("POST", `${ownerPath(exposureId)}/pause`, { revision, sharingEpoch }, key); },
    ownerIntro(exposureId, revision, text, key) { return ownerWrite("PUT", `${ownerPath(exposureId)}/intro`, { revision, text }, key); },
    ownerQuota(exposureId, revision, visible, key) { return ownerWrite("PUT", `${ownerPath(exposureId)}/quota`, { revision, visible: visible === true }, key); },
    /** Off only: findable on widens who can reach the agent and goes through the held change (`kind: "findable"`). */
    ownerFindableOff(exposureId, { exposureRevision, ifRevision }, key) { return ownerWrite("PUT", `${ownerPath(exposureId)}/room-discovery`, { exposureRevision, ifRevision, findable: false }, key); },
    ownerRoomRemove(exposureId, roomId, key) { return ownerWrite("DELETE", `${ownerPath(exposureId)}/rooms/${encodeURIComponent(roomId)}`, {}, key); },
    async acknowledgeSharingPolicyNotice() {
      const r = await confirm.api("/api/hub/member/sharing-policy-notice", { method: "POST", body: "{}" });
      return r.ok && r.body?.ok === true;
    },
    async acknowledgeContactLimitNotice() {
      const r = await confirm.api("/api/hub/member/contact-limit-notice", { method: "POST", body: "{}" });
      return r.ok && r.body?.ok === true;
    },
    async setExposed(agent, on, expectedRevision, choice = null) {
      const rows = await listed();
      if (rows === null) return { ok: false, error: "unavailable" };
      const row = rows.find((x) => x.agent === agent);
      if (!row) return { ok: false, error: "unknown_agent" };
      if (!on) {
        if (!row.exposureId) return { ok: false, error: "conflict" };
        const r = await confirm.api(`/api/hub/member/exposures/${encodeURIComponent(row.exposureId)}/withdraw`, { method: "POST", body: JSON.stringify({ expectedRevision }) });
        return r.ok && r.body && r.body.ok ? { ok: true, remote: r.body.remote === "confirmed" ? "confirmed" : "pending" } : fail(r);
      }
      if (!choice || typeof choice.dataViewId !== "string" || !Array.isArray(choice.tools)) return { ok: false, error: "not_enforceable" };
      const r = await confirm.api("/api/hub/member/exposures", { method: "POST", headers: { "Idempotency-Key": confirm.newKey("hub") },
        body: JSON.stringify({ agent, dataViewId: choice.dataViewId, tools: choice.tools, expectedRevision, ...(choice.contactLimit !== undefined ? { contactLimit: choice.contactLimit } : {}) }) });
      if (confirm.isPendingResponse(r)) {
        const p = r.body.pending_change;
        return { ok: true, pending: { id: p.id, expiresAt: p.expires_at }, view: { ...row, pending: { expiresAt: p.expires_at } }, settled: confirm.track(p, "hub") };
      }
      return r.ok && r.body && r.body.ok ? { ok: true, view: r.body.view } : fail(r);
    },
  };
}
