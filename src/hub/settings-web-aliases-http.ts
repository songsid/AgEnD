/**
 * M-4300: fleet Settings → Hub → Hub address → "Also accept these addresses" (hub.webAliases), for this computer's host
 * owner only — the web-address routes' gate (`hubSetupSession`), never the Hub directory administrator, a header token,
 * a guest or a public link. GET reads the list; prepare checks a new list; commit seals it (the writer's v7 op) and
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
import { hubProtectionRemoved, hubWebAddressesOf, type HubEmailState, type HubWebAddresses } from "./web-addresses.js";
import type { HubLinkNoticeDeps, HubLinkNoticeLine } from "../hub-link-notice.js";

export interface HubWebAliasesControl {
  /** The hub.* block in force (raw). */
  readHub(): unknown;
  writer: HubWebAliasesSettingsWriter;
  /** M-5838: whether the running Hub can send codes. */
  email(): HubEmailState;
  /** After a commit: the Hub mounts again with the sealed list. */
  settle(): void;
}
export interface HubWebAliasesHttpDeps extends HubLinkNoticeDeps {
  hubSetupSession?(req: IncomingMessage): HubInitHostOwner | null;
  hubWebAliases?(): Promise<HubWebAliasesControl>;
  /** M-5838: the same notice for a change made on the AgEnD computer itself, for what removes protection or changes the preview destination. */
  hubLocalNotice?(lines: readonly HubLinkNoticeLine[]): void;
}

const prefix = "/api/settings/hub/web-aliases";
const PROBLEMS: ReadonlySet<string> = new Set<HubWebAliasProblem>(["not-a-list", "too-many", "invalid", "trailing-dot", "duplicate", "hub-address", "member-address", "preview-address", "preview-host", "other-list", "no-email", "stopped", "choice"]);
/** M-4309: the Notice's lines, one per external address added; M-5838: and one per protection removed, which is told wherever it was done. */
function noticeLines(summary: { from: HubWebAddresses; to: HubWebAddresses }): { added: HubLinkNoticeLine[]; notifyEverywhere: HubLinkNoticeLine[] } {
  const had = new Set(summary.from.external.map(x => x.origin.toLowerCase())), removed = hubProtectionRemoved(summary.from, summary.to);
  return { added: summary.to.external.filter(x => !had.has(x.origin.toLowerCase())).map(x => ({ key: "hub_link_notice.web_alias", args: [x.origin] })),
    notifyEverywhere: [
      ...summary.to.external.flatMap(row => row.preview && row.preview !== summary.from.external.find(old => old.origin === row.origin)?.preview
        ? [{ key: "hub_link_notice.web_preview", args: [row.origin, row.preview] }] : []),
      ...summary.from.external.filter(row => row.preview && !summary.to.external.some(next => next.origin === row.origin && next.preview))
        .map(row => ({ key: "hub_link_notice.web_preview_off", args: [row.origin] })),
      ...removed.gateOff.map(origin => ({ key: "hub_link_notice.web_gate_off", args: [origin] })), ...removed.internal.map(origin => ({ key: "hub_link_notice.web_internal", args: [origin] }))] };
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
      const { external, internal } = hubWebAddressesOf(hub);
      // `aliases` is for a Settings page still open from before the update; it can read the list but no longer save it.
      send(res, 200, { ok: true, webOrigin: hub.webOrigin, external, internal, email: control.email(), max: HUB_WEB_ALIASES_MAX, aliases: external.map(x => x.origin) });
      return;
    }
    if (action === "/prepare") {
      // A page from before the switches sends only names: refused, so an address is never added without a choice.
      if (input.addresses === undefined) throw new HubSettingsError("stale");
      const out = control.writer.prepare(input.addresses, actor, current);
      send(res, 200, { ok: true, ...out });
      return;
    }
    const out = control.writer.commit(String(input.ref ?? ""), actor, current);
    // Told as soon as it is sealed (as the Hub address does): a closed connection or a lapse after it still posts. The
    // sealed change's own summary names what it added, so nothing is remembered from the prepare (no book entry to bound).
    const { added, notifyEverywhere } = noticeLines(out.summary), lines = [...added, ...notifyEverywhere];
    deps.hubLinkNotices?.committed(source, input.ref, lines.length ? { kind: "link", lines } : undefined);
    if (!source.overLink && notifyEverywhere.length) try { deps.hubLocalNotice?.(notifyEverywhere); } catch { /* a notice never fails the change */ }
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
