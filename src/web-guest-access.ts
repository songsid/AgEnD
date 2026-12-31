/**
 * #1920 phase 1: what a guest web session may reach — default deny. A guest is a non-admin signed in as their own
 * Discord or Telegram account; its scope (the instances it may see) is derived on every request (phase 2) and never
 * stored. This module is the table and the decision; FleetManager applies it at the one entry every web request passes
 * (the local listener and the public link's gateway), before any handler.
 *
 * - A route not on GUEST_ROUTES: 403 `guest_forbidden` — a new route is closed to guests until someone classifies it.
 * - A route on it that names an instance out of scope: 404 (another instance's name is never confirmed).
 * - An entry is `on` only once what it serves is safe for a guest. `later` entries are the design's (#1920 §4) and say
 *   which phase opens them; until then they answer 403 like any other route.
 * - Phase 1b: a guest's request carries its guest context (bindGuestRequest) for the handlers that answer per recipient —
 *   the stream, the poll, a file — and their projections are here, default deny like the table.
 *
 * The `/auth/*` self routes (who am I, my devices, sign out) are not here: they are public by path and answer each
 * caller about their own account only (auth-api.ts).
 */
import { shellRoute } from "./web-shell-routes.js";
import type { WebChatButtons, WebChatHistory, WebChatMessage, WebDeliveryState } from "./web-chat-history.js";
import { catchUpWindow, tickWindow } from "./web-chat-history.js";
import { messageMentionNames, type MentionNames, type MentionQuery } from "./web-mentions.js";

export type GuestRouteState = "on" | "later";
export interface GuestRoute {
  readonly methods: readonly string[];
  readonly pattern: RegExp;
  /** Where the instance is: a path group (decoded), a query parameter, or nothing (static, not per instance). */
  readonly instance: { readonly group: number } | { readonly query: string } | null;
  readonly state: GuestRouteState;
  /** Why it is open, or which phase opens it and what it waits for. */
  readonly note: string;
}

const READS = ["GET", "HEAD"] as const;
const NAME = "([^/]+)";

/** The design's table (#1920 §4). Everything else is 403 for a guest. */
export const GUEST_ROUTES: readonly GuestRoute[] = [
  // The app shell and its code: static (the shell boots in guest mode in phase 3).
  { methods: READS, pattern: /^\/ui$/, instance: null, state: "on", note: "the app shell (static)" },
  { methods: READS, pattern: new RegExp(`^/ui/chat/${NAME}$`), instance: { group: 1 }, state: "on", note: "the app shell for one chat (static; out of scope: 404)" },
  { methods: ["GET"], pattern: /^\/ui\/js\/[a-z0-9_-]+\.js$/, instance: null, state: "on", note: "the panels' code (static)" },
  // What a member of the channel already sees of the instance: its profile, avatar, identity card and theme pictures.
  { methods: READS, pattern: new RegExp(`^/api/(?:profile|avatar)/${NAME}$`), instance: { group: 1 }, state: "on", note: "the instance's profile and avatar" },
  { methods: READS, pattern: new RegExp(`^/api/card/${NAME}(?:/(?:portrait|banner))?$`), instance: { group: 1 }, state: "on", note: "the instance's identity card" },
  { methods: ["GET"], pattern: new RegExp(`^/ui/img/(?:avatar|bot)/${NAME}$`), instance: { group: 1 }, state: "on", note: "the instance's face in the sidebar" },
  { methods: ["GET"], pattern: new RegExp(`^/ui/img/theme/${NAME}/[0-9a-f]{32}$`), instance: { group: 1 }, state: "on", note: "the instance's theme pictures" },
  // Opened by phase 1b: the stream and the poll filtered per recipient; a file bound to its instance.
  // The stream and the poll, projected per recipient (guestFrameData / guestPollBody); a file, bound to its stored
  // instance by the handler (404 out of scope: an id from another instance is useless).
  { methods: ["GET"], pattern: /^\/ui\/events$/, instance: null, state: "on", note: "the stream, projected for this guest (guestFrameData)" },
  { methods: ["GET"], pattern: /^\/ui\/poll$/, instance: null, state: "on", note: "the poll, projected for this guest (guestPollBody)" },
  { methods: ["GET"], pattern: /^\/ui\/file\/[^/]+$/, instance: null, state: "on", note: "a file, served only when its stored instance is in scope (the handler checks)" },
  // Opened by phase 2: what needs the guest's own identity, authority and the history rule.
  { methods: ["GET"], pattern: /^\/ui\/history$/, instance: { query: "instance" }, state: "on", note: "an in-scope instance's history, as its channel showed it (guestHistory, #1920 §5.2)" },
  { methods: ["GET", "POST"], pattern: /^\/ui\/authorization$/, instance: null, state: "on", note: "this guest browser only, confirmed by its account in DM" },
  // Phase 2 (step 2b): chat as on the platform — authority none, never a command (guestChatRefusal, in the handlers).
  { methods: ["POST"], pattern: /^\/ui\/(?:send|resend)$/, instance: null, state: "on", note: "a message to an in-scope instance (the handler checks the body's instance and web.guests.chat); never a command" },
  { methods: ["POST"], pattern: /^\/ui\/upload$/, instance: { query: "instance" }, state: "on", note: "a file for an in-scope instance's message (web.guests.chat)" },
  { methods: ["POST"], pattern: /^\/ui\/reply-button$/, instance: null, state: "on", note: "a click on a reply the guest may see (the handler checks; web.guests.chat)" },
  { methods: ["POST"], pattern: new RegExp(`^/ui/cancel/${NAME}$`), instance: { group: 1 }, state: "on", note: "Cancel, as the platform's button lets anyone allowed there (web.guests.chat)" },
  { methods: ["GET"], pattern: /^\/ui\/prefs$/, instance: null, state: "on", note: "the host's look (theme, language, shown settings) and the guest's own — favourites and quick replies only for agents in scope" },
  // #2855: a command the table lets anyone run on an in-scope agent (the handler checks the instance, the switch and the table).
  { methods: ["POST"], pattern: /^\/ui\/command$/, instance: null, state: "on", note: "#2855: a web command the table lets anyone run there, on an in-scope agent (the handler checks)" },
  // #2855: the usage panel — every subscription's headroom, as /usage shows anyone in chat; never a forced refresh.
  { methods: ["GET"], pattern: /^\/api\/ai-usage$/, instance: null, state: "on", note: "#2855: the usage panel (as /usage in chat; a guest never forces a refresh)" },
  // #2855: a trusted guest — the read-only View of an in-scope agent (its page, its pane), and search of what it can see.
  { methods: READS, pattern: new RegExp(`^/view/${NAME}$`), instance: { group: 1 }, state: "on", note: "#2855: the app shell for one agent's View (static; the pane read checks Trusted)" },
  { methods: ["GET"], pattern: new RegExp(`^/api/pane/${NAME}$`), instance: { group: 1 }, state: "on", note: "#2855: a trusted guest's read-only View of an in-scope agent (the handler checks Trusted and its limits)" },
  { methods: ["GET"], pattern: /^\/ui\/search$/, instance: null, state: "on", note: "#2855: a trusted guest's search — only messages it can see (the handler checks)" },
  { methods: ["GET"], pattern: /^\/ui\/search\/context$/, instance: null, state: "on", note: "#2855: a trusted guest's search result in context — only rows it can see (the handler checks)" },
  { methods: ["POST"], pattern: /^\/ui\/prefs$/, instance: null, state: "on", note: "#2855: its own preferences (theme, language, favourites, sort, filter) into its own account's bucket (the handler checks)" },
  { methods: ["GET", "POST"], pattern: /^\/ui\/profile$/, instance: null, state: "on", note: "the guest's own web name (its account's, never anyone else's)" },
];

export type GuestRouteDecision =
  | { readonly kind: "allow"; readonly route: GuestRoute }
  | { readonly kind: "deny"; readonly status: 403 | 404; readonly error: "guest_forbidden" | "not found" };

/** An instance name from a path segment, or null when it is not one (the shell's own rule). */
function segmentName(path: string): string | null {
  const m = shellRoute("GET", `/ui/chat/${path}`);
  return m && m.kind === "shell" && m.route.panel === "chat" ? m.route.instance : null;
}

/**
 * A guest's request: allowed (an `on` route, its instance in `scope`), 404 (an `on` per-instance route whose instance is
 * not in scope, or is not a name at all), or 403 (anything else).
 */
export function guestRouteDecision(method: string, url: URL, scope: ReadonlySet<string>): GuestRouteDecision {
  const m = (method || "GET").toUpperCase();
  for (const route of GUEST_ROUTES) {
    if (!route.methods.includes(m)) continue;
    const match = route.pattern.exec(url.pathname);
    if (!match) continue;
    if (route.state !== "on") break;
    if (route.instance === null) return { kind: "allow", route };
    const name = "group" in route.instance ? segmentName(match[route.instance.group]!) : url.searchParams.get(route.instance.query);
    if (name && scope.has(name)) return { kind: "allow", route };
    return { kind: "deny", status: 404, error: "not found" };
  }
  return { kind: "deny", status: 403, error: "guest_forbidden" };
}

/** The same Discord or Telegram account (both sessions name one), for a guest's "my own sessions". */
export function sameAccount(a: { readonly adapterId: string; readonly userId: string } | undefined, b: { readonly adapterId: string; readonly userId: string } | undefined): boolean {
  return !!a && !!b && a.adapterId === b.adapterId && a.userId === b.userId;
}

// ── Phase 1b: what a handler knows of a guest request, and what the stream and the poll may show it ──

type Owner = { readonly adapterId: string; readonly userId: string };
/**
 * A guest request: whose, and its scope — asked anew each time (a long-lived stream follows a narrowed scope). `current`
 * is the exact session that admitted it, still current (not revoked, expired or rotated away) — never "some cookie on the
 * request still authenticates": another device's session must not keep a revoked one's stream alive (#2049 review).
 */
export interface GuestRequest {
  readonly owner: Owner;
  scope(): ReadonlySet<string>;
  current(): boolean;
  /** #1920 §5.2: an instance whose every message is this guest's to see — its own Telegram private room. */
  ownRoom?(instance: string): boolean;
  /** #1920 §5.2: the kept messages, to show a tick or a reply's buttons only on a message the guest may see. */
  history?(): WebChatHistory | null;
  /** Memory-only labels from this instance's channel, not the Fleet-wide member cache. */
  mentionNames?(instance: string, query: MentionQuery): Partial<MentionNames>;
  /** #1920 §5.1: guests may chat (web.guests.chat, default true); false: read-only. Absent: read-only. */
  chat?(): boolean;
  /** #1920 §3.2: its stream connected — its rooms' membership is read again, in the background. */
  streamOpened?(): void;
  /** #2855: the admin made this guest Trusted (web.guests.grants[account].level): a read-only View and search. */
  trusted?(): boolean;
}

/**
 * #1920 §5.1 (step 2b): why a guest may not write to `instance` now, or null (not a guest, or allowed): out of scope is
 * "not found" (another instance's name is never confirmed); read-only when the host says so.
 */
export function guestChatRefusal(guest: GuestRequest | undefined, instance: unknown): { status: 403 | 404; error: string } | null {
  if (!guest) return null;
  if (typeof instance !== "string" || !guest.scope().has(instance)) return { status: 404, error: "not found" };
  if (guest.chat?.() !== true) return { status: 403, error: "guest_read_only" };
  return null;
}
/** A guest never sends a command: text that starts (after spaces) with "/" is the platform's admin or command syntax. */
export const guestCommandText = (text: string): boolean => /^\s*\//.test(text);

/**
 * #1920 §4 (step 2b): the preferences a guest reads — the host's look and the guest's own; never one that names an
 * instance (the sidebar's order, favourites, a card's size, the sidebar widget, names, the filter).
 */
export const GUEST_PREF_KEYS: ReadonlySet<string> = new Set(["theme", "lang", "fx.show", "card.size", "color.show", "color.off", "fx.sidebar", "fx.header", "fx.page", "fx.box", "fx.cursor"]);
export function guestPrefs<T extends { values: Record<string, unknown> }>(view: T): T {
  const values: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(view.values)) if (GUEST_PREF_KEYS.has(k)) values[k] = v;
  return { ...view, values };
}
/** #2855: a trusted guest's pane reads — at most this many a second per account, of at most PANES agents at once. */
export const GUEST_PANE_READS = { perWindow: 2, windowMs: 1_000, panes: 2, panesWindowMs: 5_000 } as const;
/** #2855: every guest viewer of an agent reads one capture of its pane, at most this old (one tmux read per window). */
export const GUEST_PANE_SHARE_MS = 500;
/** #2855: a pane read a guest gets, at most this many bytes (the end of the screen is kept). */
export const GUEST_PANE_MAX_BYTES = 256 * 1024;
/** #2855: a trusted guest's searches a minute, per account; one at a time; at most GLOBAL guest searches running. */
export const GUEST_SEARCHES = { perWindow: 6, windowMs: 60_000, global: 3, maxResults: 20 } as const;
/** #2855: a guest's commands a minute, per account (every device of it); and one at a time. */
export const GUEST_COMMAND_RUNS = { perWindow: 10, windowMs: 60_000 } as const;
/** #2855: a guest's preference saves a minute, per account (every device of it). */
export const GUEST_PREF_WRITES = { perWindow: 30, windowMs: 60_000 } as const;
/** #2855: a guest's `set`, at most this many bytes (five small keys; 50 favourites of 128-character names fit). */
export const GUEST_PREF_MAX_BYTES = 16 * 1024;
/**
 * #2855: a guest's whole view — the host's look (guestPrefs), then its own preferences on top; a favourite only while its
 * instance is in the guest's scope (never a name out of it). `own` null: its bucket could not be read (the look alone).
 */
export function guestOwnPrefs<T extends { values: Record<string, unknown> }>(view: T, own: Record<string, unknown> | null, scope: ReadonlySet<string>): T {
  const base = guestPrefs(view);
  if (!own) return base;
  const values = { ...base.values };
  for (const [key, value] of Object.entries(own)) values[key] = key === "nav.favorites" && Array.isArray(value) ? value.filter((n) => scope.has(n)) : value;
  return { ...base, values };
}
const guestRequests = new WeakMap<object, GuestRequest>();
/** Set by the one entry that admits a guest (FleetManager's gate); read by the handlers that answer per recipient. */
export function bindGuestRequest(req: object, guest: GuestRequest): void { guestRequests.set(req, guest); }
export function guestRequestOf(req: object): GuestRequest | undefined { return guestRequests.get(req); }

/**
 * What a guest's status frame keeps of each in-scope instance: who it is and how it looks, its state (never
 * awaiting_input, since guests cannot see or answer prompts), and read-only CLI metadata (backend, model, effort,
 * context_pct) — never cost, description, tags, teams, credential profiles, or what a prompt is waiting for. And
 * nothing of the fleet identity: no public link, connections, uptime, host memory, revisions.
 */
const STATUS_FIELDS = ["name", "display_name", "avatar", "accent", "theme_avatar", "theme_accent", "card_v", "color", "color_show", "status", "state", "execution_state", "startup_phase"] as const;
export function guestStatus(status: unknown, scope: ReadonlySet<string>): { instances: Array<Record<string, unknown>> } {
  const list = status && typeof status === "object" && Array.isArray((status as { instances?: unknown }).instances) ? (status as { instances: unknown[] }).instances : [];
  const instances: Array<Record<string, unknown>> = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const i = raw as Record<string, unknown>;
    if (typeof i.name !== "string" || !scope.has(i.name)) continue;
    const out: Record<string, unknown> = {};
    for (const k of STATUS_FIELDS) if (Object.prototype.hasOwnProperty.call(i, k) && i[k] !== undefined) out[k] = i[k];
    // M-4936 (D3): guests have no Needs you or prompts; never expose awaiting_input as their state.
    if (out.state === "awaiting_input") out.state = typeof out.execution_state === "string" ? out.execution_state : "idle";
    // M-4936: read-only CLI, model, effort and context % (only these four; no cost, tags, teams, sources or profiles).
    if (typeof i.backend === "string" && i.backend.trim().length > 0) out.backend = i.backend;
    if (typeof i.model === "string" && i.model.trim().length > 0) out.model = i.model;
    if (typeof i.effort === "string" && i.effort.trim().length > 0) out.effort = i.effort;
    if (typeof i.context_pct === "number" && Number.isFinite(i.context_pct)) out.context_pct = i.context_pct;
    // #2855: the sidebar's "Recent" and reply times — the last reply that reached the channel, never one to someone's
    // web-only exchange (`last_reply` itself is not passed on).
    if (typeof i.last_reply_channel === "string") out.last_reply = i.last_reply_channel;
    // #2855: the web commands a guest may run on it (its palette) — the table's "anyone" cells, worked out by the fleet.
    if (Array.isArray(i.guest_commands)) out.commands = i.guest_commands;
    // M-4327: whether it has a terminal (its View) and usage — only those two booleans, so a trusted guest's View never
    // opens a terminal a Windows agent does not have. Nothing else of its runtime or capabilities.
    const caps = i.capabilities && typeof i.capabilities === "object" ? i.capabilities as Record<string, unknown> : null;
    if (caps && typeof caps.terminal === "boolean") out.capabilities = { terminal: caps.terminal, ...(typeof caps.usage === "boolean" ? { usage: caps.usage } : {}) };
    instances.push(out);
  }
  return { instances };
}

// ── Phase 2: the chat, as the channel showed it (#1920 §5.2) ──

const accountOf = (o: Owner): string => `${o.adapterId}:${o.userId}`;
/**
 * Whether a guest sees one kept message: an in-scope instance's message that reached its channel (what the channel's
 * members already saw), the guest's own, or anything in its own private room. Never someone else's web-only exchange,
 * a cross-instance notice, a fleet status line, or a row kept from before these were recorded (they have no mark).
 */
export function guestSeesMessage(m: WebChatMessage, guest: GuestRequest, scope: ReadonlySet<string>): boolean {
  if (!scope.has(m.instance) || m.subTopic?.kind === "converted") return false;
  return m.channel === true || m.from === accountOf(guest.owner) || guest.ownRoom?.(m.instance) === true;
}
/**
 * A message as a guest gets it: without whose account wrote it (`mine` says it was the guest), and without another
 * person's message id and ticks. A reply's quote (#2272) only when the
 * guest may see the message it quotes — otherwise just that it replies to an earlier message (`hidden`).
 */
export function guestMessage(m: WebChatMessage, guest: GuestRequest, scope?: ReadonlySet<string>): Record<string, unknown> {
  const { from, previews: _previews, channel: _channel, messageId, anchor, delivery, seenSeq: _seen, replyTo, forward, retry, subTopic, ...rest } = m;
  void _channel; void _seen;
  const { path: _privatePath, ...publicTopic } = subTopic ?? {};
  const mine = from === accountOf(guest.owner);
  // #2085 review: a click's `text` is what the agent was given — the button's value too, which the platform never
  // shows. A guest gets the label, as the channel showed it.
  const click = rest.click ? { text: rest.click.label } : {};
  const quotedRow = replyTo && scope ? guest.history?.()?.find(m.instance, replyTo.boot, replyTo.id) : undefined;
  const quote = !replyTo ? {} : quotedRow && scope && guestSeesMessage(quotedRow, guest, scope)
    ? { replyTo } : { replyTo: { boot: replyTo.boot, id: replyTo.id, hidden: true } };
  // A guest's input or private-room echo must not turn arbitrary ids into cache lookups.
  const mentionNames = !mine && m.channel === true && guest.mentionNames
    ? messageMentionNames(rest.click ? rest.click.label : rest.text, q => guest.mentionNames!(m.instance, q)) : undefined;
  // M-5992: a guest sees what was forwarded here, not where it is kept: that chat may be none of theirs.
  const { ref: _ref, ...forwarded } = forward ?? {};
  void _ref;
  return { ...rest, ...(forward ? { forward: forwarded } : {}), ...(subTopic ? { subTopic: publicTopic } : {}), ...click, ...quote, ...(mentionNames ? { mentionNames } : {}), ...(mine ? { mine: true, ...(retry ? { retry } : {}) } : {}), ...(mine && messageId ? { messageId } : {}), ...(mine && anchor ? { anchor } : {}), ...(mine && delivery ? { delivery } : {}) };
}
const visibleList = (rows: readonly WebChatMessage[], guest: GuestRequest, scope: ReadonlySet<string>) =>
  rows.filter((m) => guestSeesMessage(m, guest, scope)).map((m) => guestMessage(m, guest, scope));

/**
 * One stream event as a guest gets it, or undefined (not sent). Default deny:
 * - the status (projected) and an in-scope instance's activity;
 * - a chat message it may see (§5.2), a tick on one of its own messages, the buttons of a reply it may see;
 * - never: the live reply receipt (effects), prompts (their nonces answer them), Needs you, the Log's ticks, traffic or
 *   apply progress.
 * Without `guest` (no context) only the status and activity pass.
 */
export function guestFrameData(event: string, data: unknown, scope: ReadonlySet<string>, guest?: GuestRequest): unknown {
  if (event === "status") return guestStatus(data, scope);
  const d = data && typeof data === "object" ? data as Record<string, unknown> : {};
  if (event === "activity") return typeof d.instance === "string" && scope.has(d.instance) ? { instance: d.instance, state: d.state ?? null } : undefined;
  if (!guest) return undefined;
  if (event === "message") {
    const m = data as WebChatMessage;
    return typeof m?.instance === "string" && guestSeesMessage(m, guest, scope) ? guestMessage(m, guest, scope) : undefined;
  }
  const history = guest.history?.();
  if (!history || typeof d.instance !== "string" || !scope.has(d.instance)) return undefined;
  if (event === "delivery") {
    const own = typeof d.messageId === "string" ? history.findByMessageId(d.instance, d.messageId) : undefined;
    return own && own.from === accountOf(guest.owner) ? { instance: d.instance, messageId: d.messageId, delivery: d.delivery, ...(own.retry ? { boot: own.boot, id: own.id, retry: own.retry } : {}) } : undefined;
  }
  // #2305: a reaction, on a message the guest may see.
  if (event === "reactions") {
    const row = typeof d.boot === "string" && typeof d.id === "number" ? history.find(d.instance, d.boot, d.id) : undefined;
    return row && guestSeesMessage(row, guest, scope) ? { instance: d.instance, boot: d.boot, id: d.id, reactions: d.reactions } : undefined;
  }
  if (event === "reply_buttons") {
    const id = d.buttons && typeof d.buttons === "object" ? (d.buttons as { id?: unknown }).id : undefined;
    const row = typeof id === "string" ? history.findByButtons(d.instance, id) : undefined;
    return row && guestSeesMessage(row, guest, scope) ? { instance: d.instance, buttons: d.buttons } : undefined;
  }
  return undefined;
}

/** The ticks a guest is caught up with: its own messages' only. */
export function guestDeliveries(history: WebChatHistory, guest: GuestRequest, scope: ReadonlySet<string>, since?: number | null): Array<{ instance: string; messageId: string; delivery: WebDeliveryState }> {
  return history.deliveries(since).filter((t) => scope.has(t.instance) && history.findByMessageId(t.instance, t.messageId)?.from === accountOf(guest.owner));
}
/** M-4381: a guest's deliveries as a stream (re)connect sends them: its own, the most recently moved, within the budget. */
export function guestRecentDeliveries(history: WebChatHistory, guest: GuestRequest, scope: ReadonlySet<string>): ReturnType<WebChatHistory["recentDeliveries"]> {
  return history.recentDeliveries(undefined, (instance, m) => scope.has(instance) && m.from === accountOf(guest.owner));
}
/** The ended (or open-poll) buttons a guest is caught up with: on replies it may see. */
export function guestButtonStates(history: WebChatHistory, guest: GuestRequest, scope: ReadonlySet<string>, since?: number | null): Array<{ instance: string; buttons: WebChatButtons }> {
  return history.buttonStates(since).filter((b) => { const row = history.findByButtons(b.instance, b.buttons.id); return !!row && guestSeesMessage(row, guest, scope); });
}
/** A guest's replay (a reconnecting stream, a poll): what it may see of `rows`. */
export function guestMessages(rows: readonly WebChatMessage[], guest: GuestRequest, scope: ReadonlySet<string>): Array<Record<string, unknown>> {
  return visibleList(rows, guest, scope);
}
/** /ui/history for a guest: the newest `limit` messages of one instance that it may see. */
export function guestHistory(history: WebChatHistory, instance: string, limit: number, guest: GuestRequest, scope: ReadonlySet<string>): Array<Record<string, unknown>> {
  return visibleList(history.list(instance), guest, scope).slice(-limit);
}

/**
 * /ui/poll's answer for a guest: the projected status, and the chat it may see (the same rule as its stream) — with the
 * cursor every poll hands out. Never prompts or Needs you. S-354: only the ticks that moved since `ticks` (the tick cursor
 * the last poll handed out), within the catch-up budget.
 */
export function guestPollBody(status: unknown, scope: ReadonlySet<string>, now: number, guest?: GuestRequest, after?: string | null, replay?: (after: string | null) => readonly WebChatMessage[], ticks?: string | null): Record<string, unknown> {
  const history = guest?.history?.() ?? null;
  if (!guest || !history || !replay) return { status: guestStatus(status, scope), messages: [], deliveries: [], reply_buttons: [], reactions: [], prompts: [], needs: [], cursor: null, now };
  // M-2260: a guest's catch-up within the same budget as anyone's, measured on what it may see.
  const window = catchUpWindow(guestMessages(replay(after ?? null), guest, scope));
  const since = history.ticksSince(ticks);
  const moved = tickWindow({
    deliveries: guestDeliveries(history, guest, scope, since),
    reply_buttons: guestButtonStates(history, guest, scope, since),
    reactions: history.reactionStates(since).filter((r) => { const row = history.find(r.instance, r.boot, r.id); return !!row && guestSeesMessage(row, guest, scope); }),
  });
  return {
    status: guestStatus(status, scope),
    messages: window.messages,
    ...(window.truncated || moved.truncated ? { truncated: true } : {}),
    ...moved.ticks,
    prompts: [], needs: [],
    cursor: history.pollCursor(),
    tickCursor: history.tickCursor(),
    now,
  };
}
