/**
 * M-5149: the fleet status as a live stream carries it. One frame is every agent's whole row (about 110 KB on a real
 * fleet), sent every 10 s although a few fields of a few rows moved: some 40 MB an hour on a phone. A page that asks
 * (`/ui/events?status=changes`) gets the whole status once and then only what changed since the frame before it on that
 * stream; it puts the status together again before anything reads it (app-stream.js), so nothing else on the page knows.
 * A page that does not ask (one loaded before this, a guest's) gets whole frames as before.
 *
 * - A status is taken apart once, into the JSON of each field: compared, kept and sent as text, so an object the fleet
 *   changes later cannot change what a stream was told.
 * - Each status has a revision, and a frame of changes names the one it starts from. A page that opens a stream naming one
 *   of the last few (`rev`) gets only the changes since: the page's own first read, or the stream it lost.
 */
import { randomBytes } from "node:crypto";
import type { ServerResponse } from "node:http";

type Fields = ReadonlyMap<string, string>;
interface StatusParts { readonly rev: string; readonly top: Fields; readonly rows: ReadonlyMap<string, Fields>; readonly names: string }

/** How many statuses a returning page may still name. */
export const STATUS_KEPT = 16;
const PROCESS = randomBytes(6).toString("hex");
let made = 0;
const taken = new WeakMap<object, StatusParts>();
const recent: StatusParts[] = [];

function fieldsOf(o: Record<string, unknown>, skip?: string): Fields {
  const out = new Map<string, string>();
  for (const [k, v] of Object.entries(o)) {
    if (k === skip) continue;
    const json = JSON.stringify(v) as string | undefined;               // undefined, a function: not in the JSON, so not here
    if (json !== undefined) out.set(k, json);
  }
  return out;
}

/** The status taken apart; null for one that cannot be told by its rows' names (it is then sent whole). */
function partsOf(status: unknown): StatusParts | null {
  if (!status || typeof status !== "object") return null;
  const had = taken.get(status);
  if (had) return had;
  const list = (status as { instances?: unknown }).instances;
  if (!Array.isArray(list)) return null;
  const rows = new Map<string, Fields>();
  for (const row of list) {
    const name = row && typeof row === "object" ? (row as { name?: unknown }).name : undefined;
    if (typeof name !== "string" || rows.has(name)) return null;
    rows.set(name, fieldsOf(row as Record<string, unknown>));
  }
  const parts: StatusParts = { rev: `${PROCESS}-${++made}`, top: fieldsOf(status as Record<string, unknown>, "instances"), rows, names: JSON.stringify([...rows.keys()]) };
  taken.set(status, parts);
  recent.push(parts);
  if (recent.length > STATUS_KEPT) recent.shift();
  return parts;
}

const object = (fields: Iterable<readonly [string, string]>): string => `{${[...fields].map(([k, json]) => `${JSON.stringify(k)}:${json}`).join(",")}}`;
/** `set`: the fields that are new or moved; `gone`: those no longer there. Null: the same. */
function moved(from: Fields | undefined, to: Fields): { set: string; gone: string[] } | null {
  const set = [...to].filter(([k, json]) => from?.get(k) !== json), gone = from ? [...from.keys()].filter(k => !to.has(k)) : [];
  return set.length || gone.length ? { set: object(set), gone } : null;
}

const whole = (p: StatusParts): string =>
  `event: status\ndata: {"status_rev":${JSON.stringify(p.rev)},"instances":[${[...p.rows.values()].map(object).join(",")}]${[...p.top].map(([k, json]) => `,${JSON.stringify(k)}:${json}`).join("")}}\n\n`;

/** Every stream that heard the last tick needs the same frame: made once per pair. */
const between = new WeakMap<StatusParts, { to: StatusParts; frame: string }>();
function changes(from: StatusParts, to: StatusParts): string {
  const had = between.get(from);
  if (had?.to === to) return had.frame;
  const top = moved(from.top, to.top), rows: string[] = [];
  for (const [name, fields] of to.rows) {
    const m = moved(from.rows.get(name), fields);
    if (m) rows.push(`[${JSON.stringify(name)},${m.set}${m.gone.length ? `,${JSON.stringify(m.gone)}` : ""}]`);
  }
  const frame = `event: status_changes\ndata: {"base":${JSON.stringify(from.rev)},"rev":${JSON.stringify(to.rev)}`
    + `${top ? `,"set":${top.set}${top.gone.length ? `,"gone":${JSON.stringify(top.gone)}` : ""}` : ""}`
    + `${rows.length ? `,"rows":[${rows.join(",")}]` : ""}${from.names === to.names ? "" : `,"names":${to.names}`}}\n\n`;
  between.set(from, { to, frame });
  return frame;
}

/** What each stream that asked for changes was last told. */
const told = new WeakMap<ServerResponse, { last: StatusParts | null }>();
/** This stream takes changes; `rev`: the status its page already has, if it is one of the last few. */
export function streamTakesChanges(res: ServerResponse, rev: string | null): void {
  told.set(res, { last: rev ? recent.find(p => p.rev === rev) ?? null : null });
}
/** The frame that brings this stream to `status`; null: it does not take changes (or this status cannot be taken apart) — send it whole. */
export function statusFrameFor(res: ServerResponse, status: unknown): string | null {
  const stream = told.get(res);
  if (!stream) return null;
  let to: StatusParts | null = null;
  try { to = partsOf(status); } catch { /* not JSON: the whole-frame path says so as it always did */ }
  const from = stream.last;
  stream.last = to;
  if (!to) return null;
  return from ? changes(from, to) : whole(to);
}
/** The revision a page may name later, for a status it is given outside a stream (its first read). */
export function statusRevision(status: unknown): string | null { try { return partsOf(status)?.rev ?? null; } catch { return null; } }
