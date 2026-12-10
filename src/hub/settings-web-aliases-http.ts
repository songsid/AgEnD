/**
 * M-4300: fleet Settings → Hub → Hub address → "Also accept these addresses" (hub.webAliases), for this computer's host
 * owner only — the web-address routes' gate (`hubSetupSession`), never the Hub directory administrator, a header token,
 * a guest or a public link. GET reads the list; prepare checks a new list; commit seals it (the writer's v5 op) and
 * remounts the Hub. Design: docs/design/hub-web-aliases.md.
 *
 * M-4309: also over the fixed public link, for its verified admin (`hubSetupSession` admits them, as for the Hub address);
 * a change made there that adds an address posts the security Notice (HubLinkNoticeBook), naming each address added.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { HubInitHostOwner } from "./init/types.js";
import { readBoundedWebBody } from "../web-body.js";
import { parseStrictJson } from "./validation.js";
import { HubSettingsError, type HubWebAliasesSettingsWriter } from "./settings-commit.js";
import { HUB_WEB_ALIASES_MAX, type HubWebAliasProblem } from "./web-aliases.js";
import type { HubLinkNoticeDeps, HubLinkNoticeLine } from "../hub-link-notice.js";

export interface HubWebAliasesControl {
  /** The hub.* block in force (raw). */
  readHub(): unknown;
  writer: HubWebAliasesSettingsWriter;
  /** After a commit: the Hub mounts again with the sealed list. */
  settle(): void;
}
export interface HubWebAliasesHttpDeps extends HubLinkNoticeDeps {
  hubSetupSession?(req: IncomingMessage): HubInitHostOwner | null;
  hubWebAliases?(): Promise<HubWebAliasesControl>;
}

const prefix = "/api/settings/hub/web-aliases";
const PROBLEMS: ReadonlySet<string> = new Set<HubWebAliasProblem>(["not-a-list", "too-many", "invalid", "trailing-dot", "duplicate", "hub-address", "member-address", "preview-address"]);
/** M-4309: the Notice's lines — one per address the change adds (a removal opens nothing, so it has none). */
function addedLines(summary: unknown): HubLinkNoticeLine[] {
  const s = obj(summary), list = (v: unknown) => (Array.isArray(v) ? v.filter((a): a is string => typeof a === "string" && a.trim() !== "") : []);
  const had = new Set(list(s.from).map(a => a.toLowerCase()));
  return list(s.to).filter(a => !had.has(a.toLowerCase())).map(a => ({ key: "hub_link_notice.web_alias", args: [a] }));
}
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {});

function send(res: ServerResponse, status: number, body: unknown) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });
  res.end(JSON.stringify(body));
}

export function handleHubWebAliasesHttp(req: IncomingMessage, res: ServerResponse, url: URL, deps: HubWebAliasesHttpDeps): boolean {
  if (![prefix, `${prefix}/prepare`, `${prefix}/commit`].includes(url.pathname)) return false;
  if (!deps.hubSetupSession || !deps.hubWebAliases) { send(res, 404, { ok: false, code: "unavailable" }); return true; }
  let owner: HubInitHostOwner | null;
  try { owner = deps.hubSetupSession(req); } catch { owner = null; }
  if (!owner) { send(res, 403, { ok: false, code: "host_session_required" }); return true; }
  const action = url.pathname.slice(prefix.length);
  if (url.search || req.method !== (action ? "POST" : "GET")) { send(res, 400, { ok: false, code: "invalid" }); return true; }
  const source = owner;
  let closed = false;
  res.once("close", () => { if (!res.writableEnded) closed = true; });
  const current = () => !closed && source.current() === true;
  const actor = { kind: "host-owner" as const, sessionId: source.sessionId, requestId: source.requestId };
  void (async () => {
    if (!current()) throw new HubSettingsError("denied");
    let input: Record<string, unknown> = {};
    if (action) {
      if (req.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json" || req.headers["content-encoding"] !== undefined) throw new HubSettingsError("invalid");
      try { input = obj(parseStrictJson(await readBoundedWebBody(req, 16 * 1024), 16 * 1024)); }
      catch { throw new HubSettingsError("invalid"); }
    }
    if (!current()) throw new HubSettingsError("denied");
    const control = await deps.hubWebAliases!();
    if (!current()) throw new HubSettingsError("denied");
    if (!action) {
      const hub = obj(control.readHub());
      if (typeof hub.webOrigin !== "string") throw new HubSettingsError("unavailable");
      const aliases = Array.isArray(hub.webAliases) ? hub.webAliases.filter((a): a is string => typeof a === "string") : [];
      send(res, 200, { ok: true, webOrigin: hub.webOrigin, aliases, max: HUB_WEB_ALIASES_MAX });
      return;
    }
    if (action === "/prepare") {
      const out = control.writer.prepare(input.aliases, actor, current);
      send(res, 200, { ok: true, ...out });
      return;
    }
    const out = control.writer.commit(String(input.ref ?? ""), actor, current);
    // Told as soon as it is sealed (as the Hub address does): a closed connection or a lapse after it still posts. The
    // sealed change's own summary names what it added, so nothing is remembered from the prepare (no book entry to bound).
    const added = addedLines(out.summary);
    deps.hubLinkNotices?.committed(source, input.ref, added.length ? { kind: "link", lines: added } : undefined);
    try { control.settle(); } catch { /* the sealed change stands; the next apply mounts it */ }
    send(res, 200, { ok: true, ...out });
  })().catch((error: unknown) => {
    const code = error instanceof HubSettingsError ? error.code : "unavailable";
    const status = code === "denied" ? 403 : code === "expired" ? 410 : code === "invalid" ? 400 : ["stale", "busy", "unchanged"].includes(code) ? 409 : 503;
    const problem = error instanceof HubSettingsError && code === "invalid" && PROBLEMS.has(error.message) ? { problem: error.message } : {};
    send(res, status, { ok: false, code, ...problem });
  });
  return true;
}
