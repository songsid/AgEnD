/**
 * M-5444: one log line for how long a chat took to show its first message, reported by the page (src/ui/chat-open-time.js):
 *
 *   Chat opened how=load first=1290 page=410 connect=180 server=190 download=40 own=15 code=820 reload=0 device=phone app=1 link=fixed copy=0 miss=late
 *
 * - how:   load (the page was opened on the chat; from the page's start) or switch (another chat on an open page; from choosing it);
 * - first: ms until its first message was on screen; page: ms until the page itself had arrived;
 * - connect, server, download: the three parts of page (S-793). Everything until the request went out: starting the app, the name lookup, the connection;
 *          from there to the first byte: the way there and back and AgEnD's own work; and the rest of the page. All three or none;
 * - own:   AgEnD's own part of server (S-958), from when it began with the request until the page was ready to send. The page hands back what its answer said
 *          (ownTimeHeader). The rest of server is the way there and back, and any time the request waited because AgEnD was busy with something else;
 * - compressed: the browser saw different encoded and decoded page sizes, including compression by a proxy. Omitted if unavailable;
 * - code:  ms until the app's code was there and running (S-958), of a page that was opened: after an update a browser downloads all of it again;
 * - app:   the installed app; link: local, fixed or temporary, from the connection itself, never from the page;
 * - copy:  shown from the copy kept on the device; miss, when it wasn't: none (nothing kept here of this chat) or late (messages from the server were there
 *          first); left out when this opening looked for no copy, because its messages were on the page already.
 *
 * Numbers and yes/no only, each checked here: nothing the page sends is written down as text, and no agent, person or address.
 */
export interface ChatOpened { how: "load" | "switch"; first: number; page?: number; compressed?: boolean; parts?: { connect: number; server: number; download: number; own?: number }; code?: number; reload: boolean; phone: boolean; app: boolean; copy: boolean; miss?: "none" | "late" }
const MAX_MS = 60_000;

// ── The server's own time for a page (S-958) ──
const arrived = new WeakMap<object, number>();
/** A request came in. Both listeners call it (the public link's hands its requests on to the other); the first one counts. */
export function requestArrived(req: object, now: () => number = () => performance.now()): void { if (!arrived.has(req)) arrived.set(req, now()); }
/** The answer's header with the ms since then, for the page itself to read; none for a request that wasn't seen coming in. */
export function ownTimeHeader(req: object, now: () => number = () => performance.now()): Record<string, string> {
  const at = arrived.get(req); return at === undefined ? {} : { "Server-Timing": `agend;dur=${Math.max(0, Math.round(now() - at))}` };
}
/** More than this many lines a minute (a page gone wrong) are not written. */
export const CHAT_OPENED_PER_MINUTE = 30;

/** The report, or null when any part of it is not what the page would send. */
export function parseChatOpened(body: unknown): ChatOpened | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>, ms = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= MAX_MS;
  if ((b.how !== "load" && b.how !== "switch") || !ms(b.first) || (b.page !== undefined && !ms(b.page))) return null;
  const parts = [b.connect, b.server, b.download], some = parts.some((v) => v !== undefined);
  if (some && (b.page === undefined || !parts.every(ms))) return null;
  if (b.code !== undefined && (b.how !== "load" || !ms(b.code))) return null;
  if (b.compressed !== undefined && (b.how !== "load" || b.page === undefined || typeof b.compressed !== "boolean")) return null;
  if (b.miss !== undefined && (b.copy !== false || (b.miss !== "none" && b.miss !== "late"))) return null;
  // Left out, not refused, when it can't be right: it is an answer's header, which anything in between may have changed.
  const own = some && ms(b.own) && b.own <= (b.server as number) ? { own: b.own } : {};
  for (const k of ["reload", "phone", "app", "copy"] as const) if (typeof b[k] !== "boolean") return null;
  return { how: b.how, first: b.first, ...(b.page !== undefined ? { page: b.page as number } : {}), ...(typeof b.compressed === "boolean" ? { compressed: b.compressed } : {}), ...(some ? { parts: { connect: b.connect as number, server: b.server as number, download: b.download as number, ...own } } : {}), ...(b.code !== undefined ? { code: b.code as number } : {}), reload: b.reload as boolean, phone: b.phone as boolean, app: b.app as boolean, copy: b.copy as boolean, ...(b.miss !== undefined ? { miss: b.miss } : {}) };
}

export function chatOpenedLine(o: ChatOpened, link: "local" | "fixed" | "temporary"): string {
  const yes = (v: boolean) => (v ? 1 : 0);
  return `Chat opened how=${o.how} first=${o.first}${o.page === undefined ? "" : ` page=${o.page}`}${o.parts ? ` connect=${o.parts.connect} server=${o.parts.server} download=${o.parts.download}${o.parts.own === undefined ? "" : ` own=${o.parts.own}`}` : ""}${o.code === undefined ? "" : ` code=${o.code}`}${o.compressed === undefined ? "" : ` compressed=${yes(o.compressed)}`} reload=${yes(o.reload)} device=${o.phone ? "phone" : "desk"} app=${yes(o.app)} link=${link} copy=${yes(o.copy)}${o.miss ? ` miss=${o.miss}` : ""}`;
}

/** At most CHAT_OPENED_PER_MINUTE a minute, on a monotonic clock. */
export function chatOpenedLimiter(now: () => number = () => performance.now()): () => boolean {
  let since = -Infinity, count = 0;
  return () => { const at = now(); if (at - since >= 60_000) { since = at; count = 0; } return ++count <= CHAT_OPENED_PER_MINUTE; };
}
