/**
 * #4657: scene actions, host side — an agent acts in the person's own Test Room scene through the actions the scene's
 * manifest declares (scene_actions / scene_act). Every rule that protects the person is enforced here, never by the scene
 * or the agent (review 7376353133, "Summary of changes for the v1 PR"):
 *
 * - A lease is opened only for a root turn a person started from their own scene (test-room.ts finds the turn: the
 *   daemon's reply guard and, when request contexts are on, the root request context). A context with a parent never
 *   matches, so schedules, task cards, Hub turns and handed-on work are refused (`no_lease`). A lease admits only the
 *   same root, person, scene session and agent, and only while the scene session is current.
 * - Only the scene of the person who started the turn receives an action (the lease names that one scene session).
 * - Declared ids and typed arguments only. Text is plain: one line, no control, invisible or direction characters, no
 *   markup, at most 100 characters for an action argument (`errand.description`) and 160 for a state field.
 * - The state the agent reads holds declared keys whose values pass their declaration; anything else is dropped. Text
 *   only from a scene the same person uploaded. Serialized here into a fixed envelope marked untrusted, at most 2 KiB.
 * - At most 3 accepted actions per turn. scene_act at most 6 a minute (60 an hour) per agent, refusals counted; its own
 *   OfficeActLimiter instance, apart from office_set's.
 * - A long action is owned by the scene's timer, not by a turn: finishing or cancelling it starts no turn, one per agent
 *   per scene (a new one replaces it), and the host's deadline (at most 10 minutes) ends it whatever the scene says.
 *
 * This module decides and keeps the state; it draws nothing and sends nothing. The event log (`audit`) records the
 * agent, the scene's sha256, the action and its arguments, never the returned state.
 */
import { OfficeActLimiter } from "./web-office-acts.js";

export const SCENE_ACTION_LIMITS = {
  perTurn: 3, actsPerMinute: 6, actsPerHour: 60, readsPerMinute: 12, readsPerHour: 240,
  stateBytes: 2_048, stateTextMax: 160, argTextMax: 100, longMaxSeconds: 600,
  declaredActions: 32, declaredState: 32, declaredInteractions: 16, declaredCharacters: 32, parameters: 6, enumValues: 64, expandedEnumValues: 256, intAbs: 1_000_000,
  objectFields: 16, objectDepth: 2, objectItems: 32, mapEntries: 64,
  label: 40,
} as const;

const ID = /^[a-z0-9_-]{1,40}$/;
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,31}$/;
const SHA256 = /^[a-f0-9]{64}$/;
/** Control characters, line breaks, and the invisible and direction-changing ones. */
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff]/;
/** Markup: an element or a tag is never plain text. */
const MARKUP = /[<>]/;
const RESERVED = new Set(["constructor", "prototype", "__proto__", "toString", "valueOf", "hasOwnProperty"]);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const hasOnly = (v: Record<string, unknown>, keys: readonly string[]) => Object.keys(v).every(k => keys.includes(k));

/** One line of plain text, 1..max characters (code points): no control or invisible characters, no markup. */
export const plainText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max * 2 && value.trim().length > 0 && [...value].length <= max && !UNSAFE.test(value) && !MARKUP.test(value);

/** A declaration without its field name. Objects nest at most `objectDepth` levels; map keys and values are scalars. */
export type Decl =
  | { type: "enum"; values: readonly string[]; expanded?: true }
  | { type: "text"; maxLength: number }
  | { type: "int"; min: number; max: number }
  | { type: "bool" }
  | { type: "array"; items: Decl; maxLength: number }
  | { type: "object"; fields: readonly NamedDecl[] }
  | { type: "map"; keys: Decl; value: Decl; maxEntries: number };
/** A declaration with its field name; `persist` and `nullable` only on a top-level state field. */
export type NamedDecl = Decl & { key: string; persist?: true; nullable?: true };
export type Param = NamedDecl;
export type StateField = NamedDecl;
export interface DeclaredAction {
  id: string; label: string; params: readonly Param[];
  /** Seconds the scene runs it on its own timer (a long action); absent: a one-shot. */
  long?: number;
  durationParameter?: string;
  /** The scene's cancel for its long action: ends the agent's activity, starts no turn. */
  cancels: boolean;
}
export interface DeclaredInteraction { id: string; label: string }
/** A character the scene shows for one of its agents: its id and the name the dashboard shows (and the agent is told). */
export interface DeclaredCharacter { id: string; label: string }
export type DeclaredEvent = { id: string; values: readonly string[] };
export interface SceneManifest { events?: readonly DeclaredEvent[]; actions: readonly DeclaredAction[]; state: readonly StateField[]; interactions: readonly DeclaredInteraction[]; characters?: readonly DeclaredCharacter[] }
export type Refusal = { ok: false; error: string; message: string };
export type ManifestResult = { ok: true; manifest: SceneManifest } | { ok: false; error: "scene_manifest"; detail: string };

const refuse = (error: string, message: string): Refusal => ({ ok: false, error, message });

const ALL_KINDS = ["enum", "int", "text", "bool", "array", "object", "map"] as const;
type Kind = typeof ALL_KINDS[number];
/**
 * Where a declaration sits: which kinds it may take, which marks (`persist`, `nullable`, `expanded`) it may carry, whether
 * it is state, how many objects enclose it. Marks are read only where the host checks them: a top-level field, and
 * `expanded` on the items of a top-level array too.
 */
interface DeclScope { textMax: number; kinds: readonly Kind[]; flags: readonly string[]; state: boolean; depth: number }
const PARAM_KINDS = ALL_KINDS.filter(k => k !== "bool");

/** One declaration (`{enum}` | `{int}` | `{text}` | `{bool}` for state | `{array}` | `{object}` | `{map}`), exactly one kind. */
function parseNode(name: string, raw: unknown, s: DeclScope): (Decl & { persist?: true; nullable?: true }) | string {
  if (!isRecord(raw)) return `"${name}" must be an object.`;
  const kinds = ALL_KINDS.filter(k => Object.hasOwn(raw, k));
  if (kinds.length !== 1 || !s.kinds.includes(kinds[0]!) || Object.keys(raw).some(k => !kinds.includes(k as Kind) && !s.flags.includes(k))) {
    return `"${name}" declares exactly one supported type.`;
  }
  const kind = kinds[0]!;
  if (raw.persist !== undefined && raw.persist !== true) return `"${name}": persist is true or absent.`;
  if (raw.nullable !== undefined && raw.nullable !== true) return `"${name}": nullable is true or absent.`;
  if (raw.expanded !== undefined && (raw.expanded !== true || kind !== "enum")) return `"${name}": expanded is true on an enum or absent.`;
  const marks = { ...(raw.persist === true ? { persist: true as const } : {}), ...(raw.nullable === true ? { nullable: true as const } : {}) };
  if (kind === "array") {
    const array = raw.array;
    if (!isRecord(array) || !hasOnly(array, ["items", "maxLength"]) ||
        typeof array.maxLength !== "number" || !Number.isInteger(array.maxLength) || array.maxLength < 1) {
      return `"${name}".array: item type and maxLength.`;
    }
    // An array's items may carry `expanded` only where the array is a top-level field (usesExpandedEnum checks it there).
    const items = parseNode(name, array.items, { textMax: s.textMax, kinds: ["enum", "int", "text", "object"], flags: s.flags.includes("expanded") ? ["expanded"] : [], state: s.state, depth: s.depth });
    if (typeof items === "string") return `"${name}".array: ${items}`;
    const limit = items.type === "object" ? SCENE_ACTION_LIMITS.objectItems : 256;
    if (array.maxLength > limit) return `"${name}".array: maxLength 1–${limit}.`;
    return { ...marks, type: "array", items, maxLength: array.maxLength };
  }
  if (kind === "object") {
    const obj = raw.object;
    if (!isRecord(obj) || !hasOnly(obj, ["fields"]) || !isRecord(obj.fields) ||
        !Object.keys(obj.fields).length || Object.keys(obj.fields).length > SCENE_ACTION_LIMITS.objectFields) {
      return `"${name}".object: fields, 1–${SCENE_ACTION_LIMITS.objectFields} keys.`;
    }
    if (s.depth >= SCENE_ACTION_LIMITS.objectDepth) return `"${name}".object: at most ${SCENE_ACTION_LIMITS.objectDepth} levels deep.`;
    const fields: NamedDecl[] = [];
    for (const [key, decl] of Object.entries(obj.fields)) {
      if (!FIELD.test(key) || RESERVED.has(key)) return `"${name}".object: "${key}" is not a field name.`;
      const node = parseNode(key, decl, { textMax: s.textMax, kinds: s.state ? ALL_KINDS : PARAM_KINDS, flags: [], state: s.state, depth: s.depth + 1 });
      if (typeof node === "string") return `"${name}".object: ${node}`;
      fields.push({ key, ...node });
    }
    return { ...marks, type: "object", fields };
  }
  if (kind === "map") {
    const map = raw.map;
    if (!isRecord(map) || !hasOnly(map, ["key", "value", "maxEntries"]) || !Number.isSafeInteger(map.maxEntries) ||
        (map.maxEntries as number) < 1 || (map.maxEntries as number) > SCENE_ACTION_LIMITS.mapEntries) {
      return `"${name}".map: key, value and maxEntries (1–${SCENE_ACTION_LIMITS.mapEntries}).`;
    }
    const keys = parseNode(name, map.key, { textMax: s.textMax, kinds: ["enum", "text"], flags: [], state: s.state, depth: s.depth });
    if (typeof keys === "string") return `"${name}".map: ${keys}`;
    const value = parseNode(name, map.value, { textMax: s.textMax, kinds: s.state ? ["enum", "int", "text", "bool"] : ["enum", "int", "text"], flags: [], state: s.state, depth: s.depth });
    if (typeof value === "string") return `"${name}".map: ${value}`;
    return { ...marks, type: "map", keys, value, maxEntries: map.maxEntries as number };
  }
  if (kind === "enum") {
    const v = raw.enum;
    const limit = raw.expanded === true ? SCENE_ACTION_LIMITS.expandedEnumValues : SCENE_ACTION_LIMITS.enumValues;
    if (!Array.isArray(v) || !v.length || v.length > limit || !v.every(x => typeof x === "string" && ID.test(x)) || new Set(v).size !== v.length) {
      return `"${name}".enum: 1–${limit} distinct ids ([a-z0-9_-]{1,40}).`;
    }
    return { ...marks, type: "enum", values: [...v] as string[], ...(raw.expanded === true ? { expanded: true } : {}) };
  }
  if (kind === "int") {
    const v = raw.int, lim = SCENE_ACTION_LIMITS.intAbs;
    if (!Array.isArray(v) || v.length !== 2 || !v.every(Number.isSafeInteger) || v[0] > v[1] || v[0] < -lim || v[1] > lim) return `"${name}".int: [min, max], integers within ±${lim}.`;
    return { ...marks, type: "int", min: v[0] as number, max: v[1] as number };
  }
  if (kind === "text") {
    const v = raw.text;
    if (!Number.isSafeInteger(v) || (v as number) < 1 || (v as number) > s.textMax) return `"${name}".text: a length from 1 to ${s.textMax}.`;
    return { ...marks, type: "text", maxLength: v as number };
  }
  if (raw.bool !== true) return `"${name}".bool: true.`;
  return { ...marks, type: "bool" };
}

/**
 * `{enum: [...]}` | `{int: [min, max]}` | `{text: maxLen}` | `{array}` (params), plus `{bool: true}`, `{object}` and `{map}`
 * for state only: exactly one. Action parameters are sent as string, number or boolean, so object, map and object-array
 * declarations are refused for them.
 */
function parseDecl(key: string, raw: unknown, textMax: number, state: boolean): NamedDecl | string {
  if (!FIELD.test(key) || RESERVED.has(key)) return `"${key}" is not a field name (a letter, then letters, digits or _; at most 32).`;
  const node = parseNode(key, raw, { textMax, kinds: state ? ALL_KINDS : PARAM_KINDS, flags: state ? ["persist", "nullable", "expanded"] : ["expanded"], state, depth: 0 });
  if (typeof node === "string") return node;
  if (!state && usesObjectState(node)) return `"${key}": object, map and object-list declarations are state only.`;
  return { key, ...node };
}

function parseAction(raw: unknown, i: number): DeclaredAction | string {
  if (!isRecord(raw) || !hasOnly(raw, ["id", "label", "parameters", "long", "cancels"])) return `actions[${i}]: only id, label, parameters, long, cancels.`;
  if (typeof raw.id !== "string" || !ID.test(raw.id)) return `actions[${i}].id: [a-z0-9_-]{1,40}.`;
  if (!plainText(raw.label, SCENE_ACTION_LIMITS.label)) return `actions[${i}].label: plain text, 1–${SCENE_ACTION_LIMITS.label} characters.`;
  const params: Param[] = [];
  if (raw.parameters !== undefined) {
    if (!isRecord(raw.parameters) || Object.keys(raw.parameters).length > SCENE_ACTION_LIMITS.parameters) return `actions[${i}].parameters: an object of at most ${SCENE_ACTION_LIMITS.parameters}.`;
    for (const [key, decl] of Object.entries(raw.parameters)) {
      const p = parseDecl(key, decl, SCENE_ACTION_LIMITS.argTextMax, false);
      if (typeof p === "string") return `actions[${i}].parameters: ${p}`;
      params.push(p as Param);
    }
  }
  let durationParameter: string | undefined;
  if (isRecord(raw.long) && hasOnly(raw.long, ["parameter"]) && typeof raw.long.parameter === "string") {
    durationParameter = raw.long.parameter;
    const field = params.find(param => param.key === durationParameter);
    if (field?.type !== "int" || field.min < 1 || field.max > SCENE_ACTION_LIMITS.longMaxSeconds) {
      return `actions[${i}].long: an integer parameter within the allowed duration range is required.`;
    }
  } else if (raw.long !== undefined && (!Number.isSafeInteger(raw.long) || (raw.long as number) < 1 || (raw.long as number) > SCENE_ACTION_LIMITS.longMaxSeconds)) {
    return `actions[${i}].long: seconds, 1–${SCENE_ACTION_LIMITS.longMaxSeconds}.`;
  }
  if (raw.cancels !== undefined && raw.cancels !== true) return `actions[${i}].cancels: true or absent.`;
  if (raw.cancels === true && (raw.long !== undefined || params.length)) return `actions[${i}]: a cancel action has no long and no parameters.`;
  return { id: raw.id, label: raw.label as string, params, ...(typeof raw.long === "number" ? { long: raw.long } : {}),
    ...(durationParameter ? { durationParameter } : {}), cancels: raw.cancels === true };
}

/**
 * The manifest a person uploads with a scene: `{ actions?: [...], state?: {key: decl}, interactions?: [{id, label}] }`, plus
 * optional `events` and `characters: [{id, label}]` (the characters a conversation may be with; used only with the scene's
 * talkCharacter switch on).
 * Checked whole at upload, and the parsed form is what call time checks against; any malformed part refuses all of it.
 */
export function parseSceneManifest(raw: unknown): ManifestResult {
  const bad = (detail: string): ManifestResult => ({ ok: false, error: "scene_manifest", detail });
  if (!isRecord(raw) || !hasOnly(raw, ["actions", "state", "interactions", "events", "characters"])) return bad("The manifest is an object with actions, state and interactions, plus optional events and characters.");
  const { actions = [], state = {}, interactions = [] } = raw as Record<string, unknown>;
  if (!Array.isArray(actions) || actions.length > SCENE_ACTION_LIMITS.declaredActions) return bad(`actions: at most ${SCENE_ACTION_LIMITS.declaredActions}.`);
  if (!isRecord(state) || Object.keys(state).length > SCENE_ACTION_LIMITS.declaredState) return bad(`state: an object of at most ${SCENE_ACTION_LIMITS.declaredState} keys.`);
  if (!Array.isArray(interactions) || interactions.length > SCENE_ACTION_LIMITS.declaredInteractions) return bad(`interactions: at most ${SCENE_ACTION_LIMITS.declaredInteractions}.`);
  const parsedActions: DeclaredAction[] = [];
  for (const [i, a] of actions.entries()) {
    const p = parseAction(a, i);
    if (typeof p === "string") return bad(p);
    if (parsedActions.some(x => x.id === p.id)) return bad(`actions[${i}].id "${p.id}" is declared twice.`);
    parsedActions.push(p);
  }
  const parsedState: StateField[] = [];
  for (const [key, decl] of Object.entries(state)) {
    const p = parseDecl(key, decl, SCENE_ACTION_LIMITS.stateTextMax, true);
    if (typeof p === "string") return bad(`state: ${p}`);
    parsedState.push(p);
  }
  const parsedInteractions: DeclaredInteraction[] = [];
  for (const [i, x] of interactions.entries()) {
    if (!isRecord(x) || !hasOnly(x, ["id", "label"]) || typeof x.id !== "string" || !ID.test(x.id) || !plainText(x.label, SCENE_ACTION_LIMITS.label)) {
      return bad(`interactions[${i}]: {id: [a-z0-9_-]{1,40}, label: plain text ≤ ${SCENE_ACTION_LIMITS.label}}.`);
    }
    if (parsedInteractions.some(y => y.id === x.id)) return bad(`interactions[${i}].id "${x.id}" is declared twice.`);
    parsedInteractions.push({ id: x.id, label: x.label as string });
  }
  let events: DeclaredEvent[] | undefined;
  if (raw.events !== undefined) {
    if (!Array.isArray(raw.events) || raw.events.length > 16) return bad("events: at most 16 declared events.");
    events = [];
    for (const event of raw.events) {
      if (!isRecord(event) || !hasOnly(event, ["id", "values"]) || typeof event.id !== "string" || !ID.test(event.id) ||
        events.some(item => item.id === event.id) || !Array.isArray(event.values) || !event.values.length ||
        event.values.length > 128 || !event.values.every(value => typeof value === "string" && ID.test(value)) ||
        new Set(event.values).size !== event.values.length) return bad("events: distinct IDs with a non-empty list of distinct value IDs.");
      events.push({ id: event.id, values: event.values });
    }
  }
  let characters: DeclaredCharacter[] | undefined;
  if (raw.characters !== undefined) {
    if (!Array.isArray(raw.characters) || !raw.characters.length || raw.characters.length > SCENE_ACTION_LIMITS.declaredCharacters) {
      return bad(`characters: 1–${SCENE_ACTION_LIMITS.declaredCharacters}.`);
    }
    characters = [];
    for (const [i, x] of raw.characters.entries()) {
      if (!isRecord(x) || !hasOnly(x, ["id", "label"]) || typeof x.id !== "string" || !ID.test(x.id) || !plainText(x.label, SCENE_ACTION_LIMITS.label)) {
        return bad(`characters[${i}]: {id: [a-z0-9_-]{1,40}, label: plain text ≤ ${SCENE_ACTION_LIMITS.label}}.`);
      }
      if (characters.some(y => y.id === x.id)) return bad(`characters[${i}].id "${x.id}" is declared twice.`);
      characters.push({ id: x.id, label: x.label as string });
    }
  }
  return { ok: true, manifest: { actions: parsedActions, state: parsedState, interactions: parsedInteractions, ...(events ? { events } : {}), ...(characters ? { characters } : {}) } };
}

/** A declaration back in the manifest's own shape (`{enum}` | `{int}` | `{text}` | `{bool}` | `{array}` | `{object}` | `{map}`, with `persist` and `nullable`). */
export function declJson(p: Decl & { persist?: true; nullable?: true }): Record<string, unknown> {
  const marks = { ...(p.persist ? { persist: true } : {}), ...(p.nullable ? { nullable: true } : {}) };
  if (p.type === "array") return { array: { items: declJson(p.items), maxLength: p.maxLength }, ...marks };
  if (p.type === "object") return { object: { fields: Object.fromEntries(p.fields.map(f => [f.key, declJson(f)])) }, ...marks };
  if (p.type === "map") return { map: { key: declJson(p.keys), value: declJson(p.value), maxEntries: p.maxEntries }, ...marks };
  if (p.type === "enum") return { enum: [...p.values], ...(p.expanded ? { expanded: true } : {}), ...marks };
  if (p.type === "int") return { int: [p.min, p.max], ...marks };
  if (p.type === "text") return { text: p.maxLength, ...marks };
  return { bool: true, ...marks };
}
/** An action in the manifest's own shape: what the agent reads, and what is kept on disk. */
export function actionJson(a: DeclaredAction): Record<string, unknown> {
  const parameters: Record<string, unknown> = {};
  for (const p of a.params) parameters[p.key] = declJson(p);
  return { id: a.id, label: a.label, ...(a.params.length ? { parameters } : {}), ...(a.long !== undefined ? { long: a.long } : a.durationParameter ? { long: { parameter: a.durationParameter } } : {}), ...(a.cancels ? { cancels: true } : {}) };
}
/** The checked manifest in the shape it was uploaded in: parseSceneManifest(manifestJson(m)) gives m back. */
export function manifestJson(m: SceneManifest): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const f of m.state) state[f.key] = declJson(f);
  return { actions: m.actions.map(actionJson), state, interactions: m.interactions.map(x => ({ id: x.id, label: x.label })), ...(m.events ? { events: m.events } : {}),
    ...(m.characters ? { characters: m.characters.map(x => ({ id: x.id, label: x.label })) } : {}) };
}

/** The value passes its declaration, strictly: no undeclared object keys, no extra map entries (text at most `textMax` too). */
export function valueFits(field: Decl, v: unknown, textMax: number): boolean {
  if (field.type === "array") return Array.isArray(v) && v.length <= field.maxLength && v.every(value => valueFits(field.items, value, textMax));
  if (field.type === "object") {
    return isRecord(v) && Object.keys(v).every(k => {
      const sub = field.fields.find(f => f.key === k);
      return sub !== undefined && valueFits(sub, v[k], textMax);
    });
  }
  if (field.type === "map") {
    return isRecord(v) && Object.keys(v).length <= field.maxEntries &&
      Object.entries(v).every(([k, value]) => !RESERVED.has(k) && valueFits(field.keys, k, textMax) && valueFits(field.value, value, textMax));
  }
  if (field.type === "bool") return typeof v === "boolean";
  if (field.type === "int") return typeof v === "number" && Number.isSafeInteger(v) && v >= field.min && v <= field.max;
  if (field.type === "enum") return typeof v === "string" && field.values.includes(v);
  return plainText(v, Math.min(field.maxLength, textMax));
}

/** Whether the declaration holds scene text anywhere (a text field, a text map key, or text inside an object). */
function holdsText(field: Decl): boolean {
  if (field.type === "text") return true;
  if (field.type === "array") return holdsText(field.items);
  if (field.type === "object") return field.fields.some(holdsText);
  if (field.type === "map") return holdsText(field.keys) || holdsText(field.value);
  return false;
}

/**
 * The value with what does not conform dropped: undeclared object keys, sub-values that do not fit, map entries that do
 * not fit, object items that do not fit. undefined when the whole value does not conform. Scene text only when allowed.
 * A map entry keyed by a reserved name (`__proto__`, `constructor`, …) is dropped, as such a name is refused for a field;
 * results are built with fromEntries, so no key ever reaches a prototype.
 */
function pruneValue(field: Decl, v: unknown, textAllowed: boolean): unknown {
  if (field.type === "object") {
    if (!isRecord(v)) return undefined;
    return Object.fromEntries(field.fields.flatMap(f => {
      const kept = Object.hasOwn(v, f.key) ? pruneValue(f, v[f.key], textAllowed) : undefined;
      return kept === undefined ? [] : [[f.key, kept] as const];
    }));
  }
  if (field.type === "map") {
    if (!isRecord(v) || Object.keys(v).length > field.maxEntries) return undefined;
    return Object.fromEntries(Object.entries(v).flatMap(([k, value]) => {
      const kept = !RESERVED.has(k) && pruneValue(field.keys, k, textAllowed) !== undefined ? pruneValue(field.value, value, textAllowed) : undefined;
      return kept === undefined ? [] : [[k, kept] as const];
    }));
  }
  if (field.type === "array" && field.items.type === "object") {
    if (!Array.isArray(v) || v.length > field.maxLength) return undefined;
    return v.flatMap(item => {
      const kept = pruneValue(field.items, item, textAllowed);
      return kept === undefined ? [] : [kept];
    });
  }
  if (!valueFits(field, v, SCENE_ACTION_LIMITS.stateTextMax)) return undefined;
  return !textAllowed && holdsText(field) ? undefined : v;
}

/**
 * The scene's reported state, kept: declared keys whose values fit (see pruneValue), text only when `textAllowed` (a scene
 * the reading person uploaded), in declaration order, within 2 KiB serialized. Object, map and object-list fields, and
 * null in a `nullable` field, only with the scene's objectState switch on; with it off a state is kept exactly as before
 * these declarations existed. Everything else is dropped, never passed on.
 */
export function checkedState(manifest: SceneManifest, raw: unknown, textAllowed: boolean, maxBytes: number = SCENE_ACTION_LIMITS.stateBytes, options?: SceneDeclarationFeatures): Record<string, unknown> {
  const source = isRecord(raw) ? raw : {};
  const data: Record<string, unknown> = {};
  for (const field of manifest.state) {
    if (!Object.hasOwn(source, field.key)) continue;
    if (usesObjectState(field) && options?.objectState !== true) continue;
    // An object list is behind objectState alone; a scalar array stays behind arrayParams.
    if (field.type === "array" && !usesObjectState(field) && options?.arrayParams !== true) continue;
    if (usesExpandedEnum(field) && options?.expandedEnums !== true) continue;
    const v = source[field.key];
    const kept = v === null && field.nullable === true && options?.objectState === true ? null : pruneValue(field, v, textAllowed);
    if (kept === undefined) continue;
    if (Buffer.byteLength(JSON.stringify({ ...data, [field.key]: kept })) <= maxBytes) data[field.key] = kept;
  }
  return data;
}

/** The host-serialized envelope the agent reads. Scene text is only ever a JSON string value inside `data`. */
export function stateEnvelopeText(sha256: string, data: Record<string, unknown>): string {
  return JSON.stringify({ source: "scene", untrusted: true, scene_sha256: sha256, data });
}

type SceneDeclarationFeatures = { arrayParams?: boolean; durationParam?: boolean; expandedEnums?: boolean; objectState?: boolean };

function usesExpandedEnum(field: NamedDecl): boolean {
  const scalar = field.type === "array" ? field.items : field;
  return scalar.type === "enum" && scalar.expanded === true;
}

/** An object, a map, or an array of objects: state only, behind the `objectState` switch. */
function usesObjectState(field: Decl): boolean {
  return field.type === "object" || field.type === "map" || (field.type === "array" && field.items.type === "object");
}

export function actionAvailable(action: DeclaredAction, options?: SceneDeclarationFeatures): boolean {
  return (!action.durationParameter || options?.durationParam === true) &&
    (!action.params.some(field => field.type === "array") || options?.arrayParams === true) &&
    (!action.params.some(usesExpandedEnum) || options?.expandedEnums === true);
}

/** One turn as the host proved it: `root` is the turn's root, `parent` what it was handed on from (null for a root turn). */
export interface TurnContext { root: string; parent: string | null; person: string; session: string; agent: string }
/** A scene session as the host holds it: the scene's digest, who uploaded it, its manifest, and whether it is still open. */
export interface SceneDoc { id: string; session: string; sha256: string; owner: string; manifest: SceneManifest; features?: SceneDeclarationFeatures; current(): boolean }
export type AuditEntry = { scene: string; sha256: string; agent: string; action: string; args: Record<string, unknown>; ok: boolean; error?: string };
export interface Activity { person: string; agent: string; session: string; action: string; label: string; startedAt: number; deadline: number }

interface Lease { root: string; person: string; session: string; agent: string }
type PreparedAction = { ok: true; action: DeclaredAction; args: Record<string, unknown> };
export type ActResult = { ok: true; action: DeclaredAction; args: Record<string, unknown>; activity?: Activity; ended?: Activity; replaced?: Activity } | Refusal;

function argsMatch(action: DeclaredAction, args: Record<string, unknown>): boolean {
  if (Object.keys(args).length !== action.params.length) return false;
  return action.params.every(p => Object.hasOwn(args, p.key) && valueFits(p, args[p.key], SCENE_ACTION_LIMITS.argTextMax));
}

export interface SceneActionHostDeps {
  /** Monotonic milliseconds. */
  now?: () => number;
  audit?: (entry: AuditEntry) => void;
}

export class SceneActionHost {
  private readonly leases = new Map<string, Lease>();
  private readonly accepted = new Map<string, number>();
  private readonly activities = new Map<string, Activity>();
  private readonly now: () => number;
  private readonly audit: (entry: AuditEntry) => void;
  /** scene_act's own limiter (not office_set's): every call counts, refusals too. */
  readonly actLimiter: OfficeActLimiter;
  /** scene_actions' own limiter, looser: a read changes nothing in the scene. */
  readonly readLimiter: OfficeActLimiter;

  constructor(deps: SceneActionHostDeps = {}) {
    this.now = deps.now ?? (() => performance.now());
    this.audit = deps.audit ?? (() => undefined);
    this.actLimiter = new OfficeActLimiter(this.now, { perMinute: SCENE_ACTION_LIMITS.actsPerMinute, perHour: SCENE_ACTION_LIMITS.actsPerHour });
    this.readLimiter = new OfficeActLimiter(this.now, { perMinute: SCENE_ACTION_LIMITS.readsPerMinute, perHour: SCENE_ACTION_LIMITS.readsPerHour });
  }

  /** Open the single-turn lease for a root turn a person started in their own scene session. Child contexts never get one. */
  openLease(ctx: TurnContext, scene: SceneDoc): boolean {
    if (ctx.parent !== null || ctx.person !== scene.owner || ctx.session !== scene.session || !scene.current()) return false;
    const had = this.leases.get(ctx.root);
    if (had && (had.person !== ctx.person || had.session !== ctx.session || had.agent !== ctx.agent)) return false;
    // One lease per agent: a newer root replaces any older one of the same agent.
    for (const [root, l] of this.leases) if (l.agent === ctx.agent && root !== ctx.root) this.endTurn(root);
    this.leases.set(ctx.root, { root: ctx.root, person: ctx.person, session: ctx.session, agent: ctx.agent });
    return true;
  }

  /** The turn ended: its lease and its per-turn count go. */
  endTurn(root: string): void { this.leases.delete(root); this.accepted.delete(root); }
  /** The person signed out or was removed: their leases and the activities in their scenes go (returned, to tell the scenes). */
  endPerson(person: string): Activity[] {
    for (const [root, l] of this.leases) if (l.person === person) this.endTurn(root);
    return this.dropActivities(a => a.person === person);
  }
  /** The scene session closed or reloaded, or its actions were switched off: its leases and activities go. */
  endSession(session: string): Activity[] {
    for (const [root, l] of this.leases) if (l.session === session) this.endTurn(root);
    return this.dropActivities(a => a.session === session);
  }
  /** The agent's scene switch went off, or it was removed. */
  endAgent(agent: string): Activity[] {
    for (const [root, l] of this.leases) if (l.agent === agent) this.endTurn(root);
    this.actLimiter.forget(agent); this.readLimiter.forget(agent);
    return this.dropActivities(a => a.agent === agent);
  }
  private dropActivities(match: (a: Activity) => boolean): Activity[] {
    const gone: Activity[] = [];
    for (const [k, a] of this.activities) if (match(a)) { this.activities.delete(k); gone.push({ ...a }); }
    return gone;
  }

  /** Whether this context may use the lease for the scene: same root, person, session and agent, and the scene is current. */
  private admitted(ctx: TurnContext, scene: SceneDoc): Lease | null {
    const l = this.leases.get(ctx.root);
    if (!l || ctx.parent !== null || l.person !== ctx.person || l.session !== ctx.session || l.agent !== ctx.agent) return null;
    if (scene.session !== l.session || ctx.person !== scene.owner || !scene.current()) return null;
    return l;
  }

  private key(session: string, agent: string): string { return `${session}\u0000${agent}`; }

  /** Count a call on `limiter` (refusals too); a refusal when the agent is over its limit. */
  private take(limiter: OfficeActLimiter, agent: string, what: string, perMinute: number): Refusal | null {
    const wait = limiter.waitMs(agent);
    limiter.record(agent);
    return wait > 0 ? refuse("rate_limited", `At most ${perMinute} ${what} calls a minute (refused calls count too); try again in ${Math.ceil(wait / 1000)} s.`) : null;
  }

  /** scene_act: one declared action, its arguments checked against the declaration. */
  act(ctx: TurnContext, scene: SceneDoc | null, actionId: unknown, rawArgs: unknown): ActResult {
    const prepared = this.prepareAct(ctx, scene, actionId, rawArgs);
    return prepared.ok ? this.commitAct(ctx, scene!, prepared) : prepared;
  }

  /** Reserve the action budget before sending a command that expects a scene reply. */
  prepareAct(ctx: TurnContext, scene: SceneDoc | null, actionId: unknown, rawArgs: unknown): PreparedAction | Refusal {
    const limited = this.take(this.actLimiter, ctx.agent, "scene_act", SCENE_ACTION_LIMITS.actsPerMinute);
    const fail = (r: Refusal): Refusal => {
      if (scene) this.audit({ scene: scene.id, sha256: scene.sha256, agent: ctx.agent, action: typeof actionId === "string" ? actionId.slice(0, 40) : "?", args: {}, ok: false, error: r.error });
      return r;
    };
    if (limited) return fail(limited);
    if (!scene || !this.admitted(ctx, scene)) return fail(refuse("no_lease", "No scene is open for this turn: only a turn the person started from their own Test Room scene may act in it."));
    const action = typeof actionId === "string" ? scene.manifest.actions.find(a => a.id === actionId && actionAvailable(a, scene.features)) : undefined;
    if (!action) return fail(refuse("unknown_action", `"${String(actionId).slice(0, 40)}" is not an action this scene declares; scene_actions lists them.`));
    const args = isRecord(rawArgs) ? rawArgs : rawArgs === undefined ? {} : null;
    if (!args || !argsMatch(action, args)) return fail(refuse("args", `Arguments for "${action.id}" do not match its declaration; scene_actions lists them.`));
    const used = this.accepted.get(ctx.root) ?? 0;
    if (used >= SCENE_ACTION_LIMITS.perTurn) return fail(refuse("turn_limit", `At most ${SCENE_ACTION_LIMITS.perTurn} scene actions a turn.`));
    this.accepted.set(ctx.root, used + 1);
    return { ok: true, action, args };
  }

  /** Record the outcome of a prepared action without changing its lease, budget, or activity. */
  auditPreparedRefusal(ctx: TurnContext, scene: SceneDoc, prepared: PreparedAction, error: string): void {
    this.audit({ scene: scene.id, sha256: scene.sha256, agent: ctx.agent, action: prepared.action.id, args: {}, ok: false, error });
  }

  /** After acknowledgment, update the activity only if the original lease is still current. */
  commitAct(ctx: TurnContext, scene: SceneDoc, prepared: PreparedAction): ActResult {
    if (!this.admitted(ctx, scene)) return refuse("no_lease", "The scene turn ended before the action finished.");
    const { action, args } = prepared;
    const at = this.now();
    this.audit({ scene: scene.id, sha256: scene.sha256, agent: ctx.agent, action: action.id, args: { ...args }, ok: true });
    const k = this.key(scene.session, ctx.agent);
    if (action.cancels) {
      const ended = this.activities.get(k);
      this.activities.delete(k);
      return { ok: true, action, args, ...(ended ? { ended: { ...ended } } : {}) };
    }
    const duration = action.durationParameter ? args[action.durationParameter] as number : action.long;
    if (duration !== undefined) {
      const replaced = this.activities.get(k);
      const activity: Activity = { person: ctx.person, agent: ctx.agent, session: scene.session, action: action.id, label: action.label, startedAt: at, deadline: at + duration * 1000 };
      this.activities.set(k, activity);   // one per agent per scene: a new long action replaces the old one
      return { ok: true, action, args, activity: { ...activity }, ...(replaced ? { replaced: { ...replaced } } : {}) };
    }
    return { ok: true, action, args };
  }

  /** Recheck an asynchronous read without taking a second unit from the request limiter. */
  holdsLease(ctx: TurnContext, scene: SceneDoc): boolean { return Boolean(this.admitted(ctx, scene)); }

  /** scene_actions: the read is admitted under the same lease, and limited on its own counter (refusals too). */
  read(ctx: TurnContext, scene: SceneDoc | null): Refusal | null {
    const limited = this.take(this.readLimiter, ctx.agent, "scene_actions", SCENE_ACTION_LIMITS.readsPerMinute);
    if (limited) return limited;
    if (!scene || !this.admitted(ctx, scene)) return refuse("no_lease", "No scene is open for this turn: only a turn the person started from their own Test Room scene may read it.");
    return null;
  }

  /** The agent's live long action in the scene session; past its deadline it is dropped here, never kept. */
  activityOf(agent: string, session: string): Activity | null {
    const k = this.key(session, agent), a = this.activities.get(k);
    if (!a) return null;
    if (this.now() >= a.deadline) { this.activities.delete(k); return null; }
    return { ...a };
  }
  /** Every live activity (for the host's deadline timer). */
  liveActivities(): Activity[] { return [...this.activities.values()].map(a => ({ ...a })); }
  /** Drop the activities past their deadline; returned, so the host tells their scenes. */
  expire(): Activity[] { const now = this.now(); return this.dropActivities(a => now >= a.deadline); }

  /** The scene reports its long action done, or the person cancels it (host-drawn): ends it, starts no turn. */
  finishActivity(agent: string, session: string): Activity | null {
    const k = this.key(session, agent), a = this.activities.get(k);
    if (!a) return null;
    this.activities.delete(k);
    return { ...a };
  }

  /** The agents holding a lease now. */
  leaseAgents(): string[] { return [...new Set([...this.leases.values()].map(l => l.agent))]; }
  /** Accepted actions so far in this root turn. */
  acceptedIn(root: string): number { return this.accepted.get(root) ?? 0; }
  /** Test and dashboard use: the open leases, without their keys. */
  leaseCount(): number { return this.leases.size; }
}
