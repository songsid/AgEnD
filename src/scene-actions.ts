/**
 * Scene actions, host side: an agent acts in the person's own scene through the actions the scene's manifest declares.
 * Every rule that protects the person is enforced here, never by the scene or the agent:
 *
 * - A turn gets a lease only when a person started it (a root turn, with no parent). Schedules, task cards, Hub turns
 *   and child contexts carry no lease, so they are refused (`no_lease`). A lease admits only the same root, person,
 *   scene session and agent, and only while the scene is current.
 * - Only the scene of the person who started the turn can receive an action.
 * - Declared ids and typed arguments only. Text is plain (one line, no control or invisible characters), at most 100
 *   characters for an action argument, and at most 160 for a state field; text state comes only from a scene the same
 *   person uploaded.
 * - Returned state holds declared keys that pass their checks, is serialized by the host into a fixed envelope marked
 *   untrusted, and stays within 2 KiB.
 * - At most 3 accepted actions per turn. At most 6 calls a minute per agent, refusals included (monotonic clock).
 * - A long action is owned by the scene's timer, not by a turn: finishing or cancelling it starts no turn, one per
 *   agent per scene, and the host's deadline (at most 10 minutes) ends it whatever the scene says.
 *
 * This module decides and keeps the state; it draws nothing and sends nothing. The dashboard draws the chip, the host
 * line and the cancel control. The event log (`audit`) records the action and its arguments, never the returned state.
 */

export const SCENE_ACTION_LIMITS = {
  perTurn: 3, perAgentMinute: 6, stateBytes: 2_048, stateTextMax: 160, argTextMax: 100, longMaxSeconds: 600,
  declaredActions: 32, declaredState: 32, parameters: 6,
} as const;

const MINUTE_MS = 60_000;
const ID = /^[a-z0-9_-]{1,40}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9]{0,31}$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** Control characters, line breaks, and the invisible and direction-changing ones. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const hasOnly = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).every(k => keys.includes(k));

export const plainText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.trim().length > 0 && [...value].length <= max && !UNSAFE.test(value);

export type Param =
  | { key: string; type: "enum"; values: readonly string[] }
  | { key: string; type: "text"; maxLength: number }
  | { key: string; type: "integer"; min: number; max: number };
export type StateField = Param | { key: string; type: "boolean" };
export interface DeclaredAction {
  id: string; label: string; params: readonly Param[];
  /** Seconds the scene runs it on its own timer (a long action); absent: a one-shot. */
  long?: number;
  /** The scene's cancel for its long action: ends the agent's activity, starts no turn. */
  cancels: boolean;
}
export interface SceneManifest { actions: readonly DeclaredAction[]; state: readonly StateField[]; interactions: readonly string[] }
export type Refusal = { ok: false; error: string; message: string };

const refuse = (error: string, message: string): Refusal => ({ ok: false, error, message });

function parseParam(raw: unknown, textMax: number = SCENE_ACTION_LIMITS.argTextMax): Param | null {
  if (!isRecord(raw) || typeof raw.key !== "string" || !FIELD.test(raw.key) || raw.key === "constructor" || raw.key === "prototype") return null;
  const { key, type } = raw;
  if (type === "enum" && hasOnly(raw, ["key", "type", "values"]) && Array.isArray(raw.values) && raw.values.length >= 1 && raw.values.length <= 128
    && raw.values.every(v => typeof v === "string" && ID.test(v))) return { key, type, values: raw.values as string[] };
  if (type === "text" && hasOnly(raw, ["key", "type", "maxLength"]) && Number.isSafeInteger(raw.maxLength)
    && (raw.maxLength as number) >= 1 && (raw.maxLength as number) <= textMax) return { key, type, maxLength: raw.maxLength as number };
  if (type === "integer" && hasOnly(raw, ["key", "type", "min", "max"]) && Number.isSafeInteger(raw.min) && Number.isSafeInteger(raw.max)
    && (raw.min as number) >= 0 && (raw.max as number) >= (raw.min as number) && (raw.max as number) <= 600) {
    return { key, type, min: raw.min as number, max: raw.max as number };
  }
  return null;
}

function parseAction(raw: unknown): DeclaredAction | null {
  if (!isRecord(raw) || !hasOnly(raw, ["id", "label", "parameters", "long", "cancels"])) return null;
  if (typeof raw.id !== "string" || !ID.test(raw.id) || !plainText(raw.label, 40)) return null;
  const params: Param[] = [];
  if (raw.parameters !== undefined) {
    if (!Array.isArray(raw.parameters) || raw.parameters.length > SCENE_ACTION_LIMITS.parameters) return null;
    for (const p of raw.parameters) {
      const parsed = parseParam(p);
      if (!parsed || params.some(q => q.key === parsed.key)) return null;
      params.push(parsed);
    }
  }
  if (raw.long !== undefined && (!Number.isSafeInteger(raw.long) || (raw.long as number) < 1 || (raw.long as number) > SCENE_ACTION_LIMITS.longMaxSeconds)) return null;
  if (raw.cancels !== undefined && typeof raw.cancels !== "boolean") return null;
  return { id: raw.id, label: raw.label, params, ...(raw.long !== undefined ? { long: raw.long as number } : {}), cancels: raw.cancels === true };
}

function parseState(raw: unknown): StateField | null {
  if (!isRecord(raw)) return null;
  if (raw.type === "boolean" && hasOnly(raw, ["key", "type"]) && typeof raw.key === "string" && FIELD.test(raw.key) && raw.key !== "constructor" && raw.key !== "prototype") {
    return { key: raw.key, type: "boolean" };
  }
  return parseParam(raw, SCENE_ACTION_LIMITS.stateTextMax);
}

/** The manifest's declared actions, state and interactions; null when any part is malformed (nothing is half-accepted). */
export function parseSceneManifest(raw: unknown): SceneManifest | null {
  if (!isRecord(raw) || !hasOnly(raw, ["actions", "state", "interactions"])) return null;
  const { actions = [], state = [], interactions = [] } = raw as Record<string, unknown>;
  if (!Array.isArray(actions) || actions.length > SCENE_ACTION_LIMITS.declaredActions) return null;
  if (!Array.isArray(state) || state.length > SCENE_ACTION_LIMITS.declaredState) return null;
  if (!Array.isArray(interactions) || interactions.some(i => typeof i !== "string" || !ID.test(i))) return null;
  const parsedActions = actions.map(parseAction);
  const parsedState = state.map(parseState);
  if (parsedActions.some(a => !a) || parsedState.some(s => !s)) return null;
  const ids = (parsedActions as DeclaredAction[]).map(a => a.id);
  if (new Set(ids).size !== ids.length) return null;
  const keys = (parsedState as StateField[]).map(s => s.key);
  if (new Set(keys).size !== keys.length) return null;
  return { actions: parsedActions as DeclaredAction[], state: parsedState as StateField[], interactions: interactions as string[] };
}

/** One person's turn: `root` is the turn's root request, `parent` what it was handed on from (null for a root turn). */
export interface TurnContext { root: string; parent: string | null; person: string; session: string; agent: string }
/** A scene as the host holds it: its digest, who uploaded it, its manifest, and whether its session is still open. */
export interface SceneDoc { id: string; sha256: string; owner: string; manifest: SceneManifest; current(): boolean }
export type AuditEntry = { at: number; scene: string; sha256: string; agent: string; action: string; args?: Record<string, unknown>; ok: boolean; error?: string };
export interface Activity { person: string; agent: string; scene: string; action: string; startedAt: number; deadline: number }

interface Lease { root: string; person: string; session: string; agent: string; scene: string }
type ActResult = { ok: true; activity?: Activity; ended?: boolean } | Refusal;

const asRecord = (args: unknown): Record<string, unknown> => (isRecord(args) ? args : {});

function argsMatch(action: DeclaredAction, args: Record<string, unknown>): boolean {
  if (Object.keys(args).length !== action.params.length) return false;
  return action.params.every((p) => {
    if (!Object.hasOwn(args, p.key)) return false;
    const v = args[p.key];
    if (p.type === "enum") return typeof v === "string" && p.values.includes(v);
    if (p.type === "text") return plainText(v, p.maxLength);
    return typeof v === "number" && Number.isSafeInteger(v) && v >= p.min && v <= p.max;
  });
}

export interface SceneActionHostDeps { now?: () => number; audit?: (entry: AuditEntry) => void }

export class SceneActionHost {
  private readonly leases = new Map<string, Lease>();
  private readonly accepted = new Map<string, number>();
  private readonly calls = new Map<string, number[]>();
  private readonly activities = new Map<string, Activity>();
  private readonly now: () => number;
  private readonly audit: (entry: AuditEntry) => void;

  constructor(deps: SceneActionHostDeps = {}) {
    this.now = deps.now ?? (() => performance.now());
    this.audit = deps.audit ?? (() => undefined);
  }

  /** Open the single-turn lease for a root turn that a person started. Child contexts never get one. */
  openLease(ctx: TurnContext, scene: SceneDoc): boolean {
    if (ctx.parent !== null || ctx.person !== scene.owner || !scene.current()) return false;
    this.leases.set(ctx.root, { root: ctx.root, person: ctx.person, session: ctx.session, agent: ctx.agent, scene: scene.id });
    return true;
  }

  /** The turn ended: its lease and its per-turn count go. */
  endTurn(root: string): void { this.leases.delete(root); this.accepted.delete(root); }
  /** The person signed out or was removed: their leases and their agents' activities in their scenes go. */
  endPerson(person: string): void {
    for (const [root, l] of this.leases) if (l.person === person) this.leases.delete(root);
    for (const [key, a] of this.activities) if (a.person === person) this.activities.delete(key);
  }
  /** The scene closed or reloaded: its leases and activities go, and the host tells the scene to drop them. */
  endScene(scene: string): void {
    for (const [root, l] of this.leases) if (l.scene === scene) this.leases.delete(root);
    for (const [key, a] of this.activities) if (a.scene === scene) this.activities.delete(key);
  }

  /** Whether this context may use the lease for the scene: same root, person, session and agent, and the scene is current. */
  private admitted(ctx: TurnContext, scene: SceneDoc): Lease | null {
    const l = this.leases.get(ctx.root);
    if (!l || ctx.parent !== null || l.person !== ctx.person || l.session !== ctx.session || l.agent !== ctx.agent || l.scene !== scene.id) return null;
    if (ctx.person !== scene.owner || !scene.current()) return null;
    return l;
  }

  /** Counts a call against the agent's minute (refusals too). Returns false when it is over the limit. */
  private takeCall(agent: string): boolean {
    const now = this.now();
    const kept = (this.calls.get(agent) ?? []).filter(t => now - t < MINUTE_MS);
    if (kept.length >= SCENE_ACTION_LIMITS.perAgentMinute) { this.calls.set(agent, kept); return false; }
    this.calls.set(agent, [...kept, now]);
    return true;
  }

  private key(scene: string, agent: string): string { return `${scene}\u0000${agent}`; }

  /** scene_act: one declared action, with its arguments checked against the declaration. */
  act(ctx: TurnContext, scene: SceneDoc, actionId: string, rawArgs: unknown): ActResult {
    const lease = this.admitted(ctx, scene);
    if (!lease) return refuse("no_lease", "No scene is open for this turn: a person's own message or in-game action starts it.");
    if (!this.takeCall(ctx.agent)) return refuse("rate_limited", `At most ${SCENE_ACTION_LIMITS.perAgentMinute} scene calls a minute.`);
    const action = scene.manifest.actions.find(a => a.id === actionId);
    if (!action) return refuse("unknown_action", `"${actionId}" is not an action this scene declares.`);
    const args = asRecord(rawArgs);
    if (!argsMatch(action, args)) return refuse("args", `Arguments for "${actionId}" do not match its declaration.`);
    const used = this.accepted.get(ctx.root) ?? 0;
    if (used >= SCENE_ACTION_LIMITS.perTurn) return refuse("turn_limit", `At most ${SCENE_ACTION_LIMITS.perTurn} scene actions a turn.`);
    this.accepted.set(ctx.root, used + 1);
    const at = this.now();
    this.audit({ at, scene: scene.id, sha256: scene.sha256, agent: ctx.agent, action: actionId, args, ok: true });
    const k = this.key(scene.id, ctx.agent);
    if (action.cancels) {
      const ended = this.activities.delete(k);
      return { ok: true, ended };
    }
    if (action.long !== undefined) {
      const activity: Activity = { person: ctx.person, agent: ctx.agent, scene: scene.id, action: actionId, startedAt: at, deadline: at + action.long * 1000 };
      this.activities.set(k, activity);   // one per agent per scene: a new long action replaces the old one
      return { ok: true, activity: { ...activity } };
    }
    return { ok: true };
  }

  /** The agent's live long action in the scene; past its deadline it is dropped here, never kept. */
  activityOf(agent: string, scene: string): Activity | null {
    const k = this.key(scene, agent), a = this.activities.get(k);
    if (!a) return null;
    if (this.now() >= a.deadline) { this.activities.delete(k); return null; }
    return { ...a };
  }

  /** The scene reports its long action done, or the person cancels it (host-drawn): ends it, starts no turn. */
  finishActivity(agent: string, scene: string): boolean { return this.activities.delete(this.key(scene, agent)); }

  /** Interaction (a head pat): accepted only from the visible, focused scene with a real user gesture, for a declared id. */
  interact(ctx: TurnContext, scene: SceneDoc, id: string, gesture: { userActivation: boolean; visible: boolean; focused: boolean }): ActResult {
    if (!this.admitted(ctx, scene)) return refuse("no_lease", "No scene is open for this turn.");
    if (!gesture.userActivation || !gesture.visible || !gesture.focused) return refuse("gesture", "Only a real gesture in the visible, focused scene counts.");
    if (!scene.manifest.interactions.includes(id)) return refuse("unknown_interaction", `"${id}" is not an interaction this scene declares.`);
    if (!this.takeCall(ctx.agent)) return refuse("rate_limited", `At most ${SCENE_ACTION_LIMITS.perAgentMinute} scene calls a minute.`);
    return { ok: true };
  }

  /**
   * The state the agent may read: declared keys only, each checked against its declaration, text only from a scene the
   * person uploaded and at most 160 characters. Dropped fields are not passed on. Serialized here, at most 2 KiB.
   */
  stateEnvelope(ctx: TurnContext, scene: SceneDoc, raw: unknown): { source: "scene"; untrusted: true; scene_sha256: string; data: Record<string, unknown>; text: string } | Refusal {
    if (!this.admitted(ctx, scene)) return refuse("no_lease", "No scene is open for this turn.");
    if (!SHA256.test(scene.sha256)) return refuse("scene", "The scene has no valid digest.");
    const source = asRecord(raw);
    const data: Record<string, unknown> = {};
    for (const field of scene.manifest.state) {
      if (!Object.hasOwn(source, field.key)) continue;
      const v = source[field.key];
      let ok = false;
      if (field.type === "boolean") ok = typeof v === "boolean";
      else if (field.type === "integer") ok = typeof v === "number" && Number.isSafeInteger(v) && v >= field.min && v <= field.max;
      else if (field.type === "enum") ok = typeof v === "string" && field.values.includes(v);
      else ok = scene.owner === ctx.person && plainText(v, Math.min(field.maxLength, SCENE_ACTION_LIMITS.stateTextMax));
      if (!ok) continue;
      const candidate = { ...data, [field.key]: v };
      if (Buffer.byteLength(JSON.stringify(candidate)) <= SCENE_ACTION_LIMITS.stateBytes) data[field.key] = v;
    }
    const envelope = { source: "scene" as const, untrusted: true as const, scene_sha256: scene.sha256, data };
    return { ...envelope, text: JSON.stringify(envelope) };
  }

  /** Test and dashboard use: the open leases, without their keys. */
  leaseCount(): number { return this.leases.size; }
}
