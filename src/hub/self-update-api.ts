/**
 * M-3887: Hub Administration → "AgEnD on this Hub". The Hub runs inside a fleet process, and that process already has the
 * update card (update-card.ts) with its pre-flight, pin, pause, idle wait and single launch. These routes answer that same
 * card from the Hub's admin web; they add only the Hub's authorization, its audit and the "who pressed it" label. There is
 * no second update path: every press goes through the host's own answer, exactly like the dashboard's /ui/update/answer.
 *
 *   GET  /hub/v1/admin/hub-update          → { ok, canPress, current, offer, recommended, checkedAt, checkFailed, preflight, progress, card }
 *   POST /hub/v1/admin/hub-update/check    → the same view, after a fresh check
 *   POST /hub/v1/admin/hub-update/answer   { key, action, at?, confirm? } → { ok, card } | the card's refusal
 *
 * Who: a press is the configured Hub administrator's only (requireAdmin: hub.administrator), checked again after the body
 * and once more by the card right before an immediate launch. A delegated Hub admin (hub.admin) reads the section only.
 */
import type { HubActor, PersonKey } from "./types.js";

/** The card's answer body, passed through unchanged (update-card.ts UpdateAnswerBody). */
export interface HubSelfUpdateAnswerBody { action?: unknown; confirm?: unknown; at?: unknown }
/** The card's answer (update-card.ts UpdateAnswerResult), kept structural so the Hub doesn't import the fleet's card. */
export type HubSelfUpdateAnswer =
  | { ok: true; status: 200; card: unknown }
  | { ok: false; status: number; body: { key?: string; error?: string; preflight?: unknown } };
export interface HubSelfUpdateState {
  current: string | null;
  offer: { version: string; channel?: string } | null;
  checkedAt: number | null;
  checkFailed: boolean;
  preflight: unknown;
  progress: unknown;
  card: unknown;
  /** No agents on this host: Update when idle starts at once, so the page calls it "Update now". */
  hubOnly?: boolean;
  /** The host's "Don't update during" windows (updates.pause), shown read-only: they are set in the host's own Settings. */
  pause?: ReadonlyArray<{ days: readonly number[]; from: string; to: string }>;
  /** M-4194: the longest wait for idle (hours) and the host's IANA time zone, for Pick a time's hint. */
  maxIdleWait?: number;
  timeZone?: string | null;
}

/** What the fleet process gives the Hub: its own update host (web-update.ts WebUpdateHost), narrowed. */
export interface HubSelfUpdateHost {
  state(): HubSelfUpdateState;
  /** Look now; the host rate-limits it as it does for the dashboard. */
  check(): Promise<{ ok: true } | { ok: false; status: number; error: string }>;
  /** The card's answer. `by` is a display label, never an id; `stillAllowed` is re-asked before an immediate launch. */
  answer(key: string, by: string, body: HubSelfUpdateAnswerBody, stillAllowed: () => boolean): Promise<HubSelfUpdateAnswer>;
  /** The update this boot came back from (its progress marker, read before startup cleared it); null once recorded. */
  outcome?(): HubSelfUpdateOutcome | null;
  /** The outcome is in the Hub audit: don't offer it again in this process (a Hub remount included). */
  outcomeRecorded?(): void;
}
export interface HubSelfUpdateOutcome { version: string; result: "updated" | "rolled-back" | "failed" }

/**
 * M-3887 §6: when the restarted Hub starts, the update's own result goes to the Hub audit once ("hub.update.outcome",
 * reasonCode "<result>:<version>", by the host). `append` is one synchronous audit transaction; a Hub that isn't serving
 * yet is retried a few times, then the outcome is left unrecorded (the card and the update log still have it).
 */
export function recordHubUpdateOutcome(host: HubSelfUpdateHost | undefined, append: (outcome: HubSelfUpdateOutcome) => void,
  retry: (again: () => void) => void = again => { setTimeout(again, 2_000).unref?.(); }, attempts = 5): void {
  const once = (left: number) => {
    let outcome: HubSelfUpdateOutcome | null;
    try { outcome = host?.outcome?.() ?? null; } catch { return; }
    if (!outcome) return;
    try { append(outcome); } catch { if (left > 1) retry(() => once(left - 1)); return; }
    try { host!.outcomeRecorded?.(); } catch { /* recorded; at worst offered again by a remount */ }
  };
  once(attempts);
}

type Directory = Extract<HubActor, { kind: "directory" }>;
export interface HubSelfUpdateHttpRequest {
  readonly path: string; readonly method: string;
  readonly ctx: {
    readonly requestId: string;
    /** This server's lifetime and the session row, synchronously. */
    current(): boolean;
    /** A Hub administrator, fresh. With Roles mounted this is any hub.admin holder, so a press also needs isConfiguredAdmin. */
    requireAdmin(): Promise<HubActor>;
    /** Is this person the Hub's configured administrator (hub.administrator)? The only one who may press (design §3). */
    isConfiguredAdmin(person: PersonKey): boolean;
    /** Read access: a hub.admin permit (a delegated Hub admin) or the configured administrator. */
    requireReader(): Promise<unknown>;
  };
  /** The signed-in session (its display name labels a press). */
  signedIn(): { displayName?: string; admin?: boolean; person?: PersonKey; sessionId?: string };
  csrf(): unknown;
  body(): Promise<Record<string, unknown>>;
  send(status: number, body: unknown): void;
  /** The Hub's recommended version for its Fleets (shown beside the Hub's own). */
  recommended?(): string | null;
  /** Synchronous audit append (its own transaction); throws when it can't be recorded. */
  audit(event: { requestId: string; actor: Directory; action: string; result: "held" | "completed" | "denied"; reasonCode?: string }): void;
}

export const HUB_SELF_UPDATE_FEATURE = "hub-self-update-v1";
const ACTIONS = new Set(["when-idle", "now", "pick-time", "not-now", "cancel"]);
const KEY = /^[A-Za-z0-9_.:-]{8,120}$/;

/** "Ada Lovelace (Hub admin)": who pressed it, in the dashboard, General's card and the logs. */
export function hubUpdateLabel(displayName: string | undefined): string {
  const name = (displayName ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 60);
  return name ? `${name} (Hub admin)` : "Hub admin";
}

/** A refusal's audit reason: the pre-flight's first blocking check, or the card's own key/error. */
function refusalCode(a: Extract<HubSelfUpdateAnswer, { ok: false }>): string {
  if (a.body.key === "preflight") {
    const checks = (a.body.preflight as { checks?: Array<{ id?: unknown; ok?: unknown; code?: unknown }> } | null)?.checks;
    const first = Array.isArray(checks) ? checks.find(c => c && c.ok === false) : undefined;
    return `preflight${first && typeof first.code === "string" ? `:${first.code}` : first && typeof first.id === "string" ? `:${first.id}` : ""}`;
  }
  return String(a.body.error ?? a.body.key ?? `status-${a.status}`).slice(0, 64);
}

/** Handles the hub-update routes; false when the path isn't one of them. */
export async function handleHubSelfUpdateHttp(host: HubSelfUpdateHost | undefined, q: HubSelfUpdateHttpRequest): Promise<boolean> {
  const { path, method } = q;
  if (path !== "/hub/v1/admin/hub-update" && path !== "/hub/v1/admin/hub-update/check" && path !== "/hub/v1/admin/hub-update/answer") return false;
  if (!host) { q.send(404, { code: "not-found" }); return true; }
  const view = (canPress: boolean) => {
    const st = host.state();
    return { ok: true, canPress, current: st.current, offer: st.offer, recommended: q.recommended?.() ?? null, checkedAt: st.checkedAt,
      checkFailed: st.checkFailed, preflight: st.preflight ?? null, progress: st.progress ?? null, card: st.card ?? null, hubOnly: st.hubOnly === true,
      pause: (st.pause ?? []).map(w => ({ days: [...w.days], from: w.from, to: w.to })),
      maxIdleWait: typeof st.maxIdleWait === "number" ? st.maxIdleWait : null, timeZone: typeof st.timeZone === "string" && st.timeZone ? st.timeZone : null };
  };
  /**
   * The configured administrator, still current; anything else is refused. requireAdmin alone isn't enough: with Roles
   * mounted it admits a delegated hub.admin (Fable #4864 F1), so the actor must also be hub.administrator itself.
   */
  const presser = async (): Promise<Directory> => {
    const actor = await q.ctx.requireAdmin();
    if (actor.kind !== "directory" || !q.ctx.isConfiguredAdmin(actor.person) || !q.ctx.current()) throw new Refused(403, "denied");
    return actor;
  };
  /** A signed-in caller refused by authority still leaves a record (Fable #4864 F4); best effort. */
  const refusedPress = (s: { person?: PersonKey; sessionId?: string }, action: string) => {
    if (!s.person) return;
    try { q.audit({ requestId: q.ctx.requestId, actor: { kind: "directory", person: s.person, sessionId: s.sessionId ?? "" }, action, result: "denied", reasonCode: "authority" }); }
    catch { /* the refusal stands without its record */ }
  };
  try {
    if (path === "/hub/v1/admin/hub-update") {
      if (method !== "GET") { q.send(405, { code: "method" }); return true; }
      const s = q.signedIn();
      await q.ctx.requireReader();
      q.send(200, view(s.admin === true));
      return true;
    }
    if (method !== "POST") { q.send(405, { code: "method" }); return true; }
    const s = q.csrf() as { displayName?: string; person?: PersonKey; sessionId?: string };
    const body = await q.body();
    const pressed = path.endsWith("/check") ? "hub.update.check" : `hub.update.${typeof body.action === "string" && ACTIONS.has(body.action) ? body.action : "answer"}`;
    let actor: Directory;
    try { actor = await presser(); }
    catch (e) { if (e instanceof Refused || (e as { code?: unknown })?.code === "denied") refusedPress(s, pressed); throw e; }
    const configured = () => q.ctx.isConfiguredAdmin(actor.person);
    const from = host.state().current ?? "unknown";
    if (path.endsWith("/check")) {
      q.audit({ requestId: q.ctx.requestId, actor, action: "hub.update.check", result: "held" });
      const r = await host.check();
      if (!r.ok) {
        try { q.audit({ requestId: q.ctx.requestId, actor, action: "hub.update.check", result: "denied", reasonCode: r.error.slice(0, 64) }); } catch { /* the held record remains */ }
        q.send(r.status, { ok: false, code: r.error });
        return true;
      }
      const after = view(configured());
      try { q.audit({ requestId: q.ctx.requestId, actor, action: "hub.update.check", result: "completed", reasonCode: after.offer ? `available:${after.offer.version}` : "none" }); } catch { /* recorded as held */ }
      q.send(200, after);
      return true;
    }
    const action = body.action, key = body.key;
    if (typeof action !== "string" || !ACTIONS.has(action)) throw new Refused(400, "invalid");
    if (typeof key !== "string" || !KEY.test(key)) throw new Refused(400, "invalid");
    const to = host.state().offer?.version ?? "none";
    const audited = `hub.update.${action}`;
    q.audit({ requestId: q.ctx.requestId, actor, action: audited, result: "held", reasonCode: `${from}->${to}` });
    // The card re-asks this before an immediate launch: the same session, still the configured administrator's.
    // Fable #4864 F3: "hub|" — a separator the dashboard's Idempotency-Key refuses, so the two never share a cached answer.
    const stillAllowed = () => q.ctx.current() && configured();
    const answered = await host.answer(`hub|${key}`, hubUpdateLabel(s.displayName), { action, ...(Object.hasOwn(body, "confirm") ? { confirm: body.confirm } : {}),
      ...(Object.hasOwn(body, "at") ? { at: body.at } : {}) }, stillAllowed);
    if (!answered.ok) {
      try { q.audit({ requestId: q.ctx.requestId, actor, action: audited, result: "denied", reasonCode: refusalCode(answered) }); } catch { /* the held record remains */ }
      // Fable #4867 F1: the card's own refusal key as `code` (the Hub web client keeps `code`; the body's fields stay as they were).
      const refusal = answered.body as { key?: unknown };
      q.send(answered.status, { ok: false, ...answered.body, code: typeof refusal.key === "string" ? refusal.key : "invalid" });
      return true;
    }
    try { q.audit({ requestId: q.ctx.requestId, actor, action: audited, result: "completed", reasonCode: `${from}->${to}` }); } catch { /* recorded as held */ }
    q.send(200, { ok: true, card: answered.card });
  } catch (e) {
    if (e instanceof Refused) { q.send(e.status, { ok: false, code: e.code }); return true; }
    throw e;
  }
  return true;
}

class Refused extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }
