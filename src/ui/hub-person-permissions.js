/**
 * S-300 (S-293 §3, batch D): on the directory-check card, what one person can do and where each ability comes from — read
 * only (POST /hub/v1/admin/people/permissions; Hub administrators; kept directory answers, never a directory read or a write).
 * Exclusions are shown, never edited (user 12/5, design §8 Q5). Each source links to where it is edited, as the Permissions
 * table does. "Can't tell" says why, without steering anyone to the directory check (it can sign the person out; leader).
 */
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { roleName } from "./hub-role-view.js";

register("hubPersonPerms", {
  en: {
    title: "What this person can do", lead: "Read only. Each ability shows why it is or isn’t allowed.",
    loading: "Reading…", failed: "Couldn’t read this person’s permissions. Try again.", denied: "Only a Hub administrator can see this.",
    chat: "Chat with agents", share: "Share agents", connect: "Connect a Fleet", rooms: "Create rooms", apps: "Use their own AI app", personal: "Personal agents",
    allow: "Allowed", deny: "Not allowed", unknown: "Can’t tell", legacy: "Allowed", code: "With a code or approval",
    unknownWhy: "No recent directory answer for this person, so this can’t be shown yet. It appears after they next sign in.",
    role: "Role: {0}", roleGroup: "Role: {0} (AD group {1})", until: ", until {0}",
    listGroup: "Allowed list: AD group {0}", listTeam: "Allowed list: team {0}", listPerson: "Allowed list: their own entry",
    excluded: "Excluded on the allowed list", paused: "The allowed list is paused, so it gives this to no one",
    pausedConnect: "Only with a join code, an invitation or a Hub administrator’s approval: the allowed list is paused",
    legacyChat: "No limits yet: everyone who can sign in (the agent’s owner must still allow them)", legacyShare: "No limits yet: everyone who can sign in, from their own Fleet",
    legacyConnect: "No limits yet; connecting still needs a join code, an invitation or a Hub administrator’s approval",
    ineligible: "The directory says this person can no longer use the Hub",
    administrator: "The first administrator", namedPerson: "Named list: their own entry", namedTeam: "Named list: team {0}", namedGroup: "Named list: AD group {0}",
    roomsEveryone: "Everyone who can chat with agents may create rooms", appsEveryone: "Everyone who can sign in", off: "Off for everyone",
    none: "Nothing grants it", aTeam: "a team",
  },
  "zh-TW": {
    title: "這個人可以做什麼", lead: "只能查看。每一種能力都列出可以或不可以的原因。",
    loading: "讀取中…", failed: "無法讀取這個人的權限，請再試一次。", denied: "只有 Hub 管理員可以查看。",
    chat: "和 Agent 聊天", share: "分享 Agent", connect: "連接 Fleet", rooms: "開房間", apps: "用自己的 AI App", personal: "個人 Agent",
    allow: "可以", deny: "不可以", unknown: "無法判斷", legacy: "可以", code: "需加入碼或核准",
    unknownWhy: "這個人最近沒有組織目錄的回覆，所以還不能顯示。他下次登入後就會出現。",
    role: "角色：{0}", roleGroup: "角色：{0}（AD 群組 {1}）", until: "，到 {0} 為止",
    listGroup: "允許清單：AD 群組 {0}", listTeam: "允許清單：團隊 {0}", listPerson: "允許清單：他自己的項目",
    excluded: "在允許清單上被排除", paused: "允許清單已暫停，清單目前不給任何人這項權限",
    pausedConnect: "只能靠加入碼、邀請或 Hub 管理員核准：允許清單已暫停",
    legacyChat: "目前沒有限制：所有可以登入的人，但仍要 Agent 擁有者允許", legacyShare: "目前沒有限制：所有可以登入的人，分享自己 Fleet 的 Agent",
    legacyConnect: "目前沒有限制；連接仍需要加入碼、邀請或 Hub 管理員核准",
    ineligible: "組織目錄表示這個人已不能使用 Hub",
    administrator: "第一位管理員", namedPerson: "名單：他自己的項目", namedTeam: "名單：團隊 {0}", namedGroup: "名單：AD 群組 {0}",
    roomsEveryone: "所有可以和 Agent 聊天的人都可以開房間", appsEveryone: "所有可以登入的人", off: "全部關閉",
    none: "沒有任何來源允許", aTeam: "一個團隊",
  },
});
const tp = (key, ...a) => t(`hubPersonPerms.${key}`, ...a);
// Where each source is edited (the Permissions table's views).
export const PERSON_SOURCE_VIEWS = Object.freeze({ roles: "permissions", list: "allowed-list", features: "features" });
const LEGACY = { chat: "legacyChat", share: "legacyShare", connect: "legacyConnect" };
const dnName = (dn) => (typeof dn === "string" && /^CN=([^,]+)/i.exec(dn)?.[1]) || dn || "";
const day = (ms) => { try { return new Date(ms).toLocaleDateString(); } catch { return ""; } };

/** One self-service source (chat / share / connect) → { text, to }. */
function selfSource(key, s) {
  switch (s.kind) {
    case "role": { const name = roleName({ id: s.roleId, roleName: s.roleName, roleKind: s.roleKind, systemRole: s.systemRole });
      return { text: `${s.via === "group" ? tp("roleGroup", name, dnName(s.group?.dn) || s.group?.objectId) : tp("role", name)}${s.expiresAt ? tp("until", day(s.expiresAt)) : ""}`, to: PERSON_SOURCE_VIEWS.roles }; }
    case "list-group": return { text: tp("listGroup", dnName(s.dn) || s.objectId), to: PERSON_SOURCE_VIEWS.list };
    case "list-team": return { text: tp("listTeam", s.name || tp("aTeam")), to: PERSON_SOURCE_VIEWS.list };
    case "list-person": return { text: tp("listPerson"), to: PERSON_SOURCE_VIEWS.list };
    case "excluded": return { text: tp("excluded"), to: PERSON_SOURCE_VIEWS.list };
    case "paused": return { text: tp(key === "connect" ? "pausedConnect" : "paused"), to: PERSON_SOURCE_VIEWS.list };
    case "legacy": return { text: tp(LEGACY[key]), to: PERSON_SOURCE_VIEWS.list };
    case "ineligible": return { text: tp("ineligible"), to: null };
    default: return null;
  }
}
const named = (s, teams) => s.kind === "administrator" ? { text: tp("administrator"), to: null }
  : s.kind === "person" ? { text: tp("namedPerson"), to: PERSON_SOURCE_VIEWS.features }
  : s.kind === "team" ? { text: tp("namedTeam", s.name || teams.get(s.teamId ?? s.id) || tp("aTeam")), to: PERSON_SOURCE_VIEWS.features }
  : s.kind === "group" ? { text: tp("namedGroup", s.name || s.id), to: PERSON_SOURCE_VIEWS.features } : null;

/** The rows, pure: { key, outcome, sources: [{ text, to }], why? }. A feature the Hub doesn't offer (null) has no row. */
export function personRows(view, teams = new Map()) {
  if (!view) return [];
  const rows = [];
  // A paused "connect" names the code/approval path in its own text (S-299 wording); "explicit-connect" adds no line.
  for (const key of ["chat", "share", "connect"]) {
    const a = view[key]; if (!a) continue;
    const sources = (a.sources ?? []).map((s) => selfSource(key, s)).filter(Boolean);
    // Leader: connecting while the list is never on or paused still works with a join code or an approval — a third tag.
    const byCode = key === "connect" && (a.sources ?? []).some((s) => s.kind === "legacy" || s.kind === "paused");
    rows.push({ key, outcome: byCode ? "code" : a.outcome, sources });
  }
  if (view.rooms) {
    const chat = view.chat?.outcome, r = view.rooms, sources = (r.sources ?? []).map((s) => named(s, teams)).filter(Boolean);
    for (const s of r.roles?.sources ?? []) sources.push(selfSource("rooms", s));
    if (r.everyone && (chat === "allow" || chat === "legacy")) sources.push({ text: tp("roomsEveryone"), to: PERSON_SOURCE_VIEWS.features });
    const allowed = (r.sources ?? []).length > 0 || r.roles?.outcome === "allow" || (r.everyone && (chat === "allow" || chat === "legacy"));
    const unknown = !allowed && (r.roles?.outcome === "unknown" || (r.everyone && chat === "unknown"));
    rows.push({ key: "rooms", outcome: allowed ? "allow" : unknown ? "unknown" : "deny", sources });
  }
  if (view.apps) {
    const sources = view.apps.enabled === false ? [{ text: tp("off"), to: PERSON_SOURCE_VIEWS.features }]
      : view.apps.sources.map((s) => s.kind === "everyone" ? { text: tp("appsEveryone"), to: PERSON_SOURCE_VIEWS.features } : named(s, teams)).filter(Boolean);
    rows.push({ key: "apps", outcome: view.apps.outcome, sources });
  }
  if (view.personal) {
    // Fable R1: the outcome is the server's (a Hub-administrator role can add one too); a role source reads as a role.
    rows.push({ key: "personal", outcome: view.personal.outcome,
      sources: view.personal.enabled ? view.personal.sources.map((s) => s.kind === "role" ? selfSource("personal", s) : named(s, teams)).filter(Boolean) : [{ text: tp("off"), to: PERSON_SOURCE_VIEWS.features }] });
  }
  return rows.map((row) => row.outcome === "unknown" ? { ...row, why: tp("unknownWhy") } : row);
}

/** The section, under the picked person on the directory-check card. `person` is "realm/objectId". */
export function PersonPermissions({ client, person }) {
  const [view, setView] = useState(null), [teams, setTeams] = useState(new Map());
  useEffect(() => {
    let live = true; setView(null);
    Promise.resolve().then(() => client.personPermissions(person)).then((r) => { if (live) setView(r && r.ok !== false ? { ok: true, data: r } : { ok: false, status: r?.status }); },
      () => { if (live) setView({ ok: false }); });
    if (typeof client.teams === "function") Promise.resolve().then(() => client.teams()).then((r) => {
      if (live && r?.ok) setTeams(new Map((r.teams ?? []).map((x) => [x.id ?? x.teamId, x.name])));
    }, () => {});
    return () => { live = false; };
  }, [client, person]);
  const rows = view?.ok ? personRows(view.data, teams) : [];
  return html`<div class="hub-person-perms" data-person-perms>
    <h4>${tp("title")}</h4><p class="note">${tp("lead")}</p>
    ${!view ? html`<p class="note" role="status">${tp("loading")}</p>`
      : !view.ok ? html`<p class="err" role="alert">${tp(view.status === 401 || view.status === 403 ? "denied" : "failed")}</p>`
      : html`<table class="hub-perm-table hub-person-perm-table"><tbody>
        ${rows.map((row) => html`<tr key=${row.key} data-ability=${row.key} data-outcome=${row.outcome}>
          <th scope="row">${tp(row.key)}</th>
          <td><span class=${`tag ${row.outcome === "allow" || row.outcome === "legacy" ? "ok" : row.outcome === "unknown" ? "warn" : ""}`}>${tp(row.outcome)}</span></td>
          <td>${row.sources.length ? html`<ul class="hub-perm-sources">${row.sources.map((s, i) => html`<li key=${i}>${s.to ? html`<a href=${`/ui/hub/admin?view=${s.to}`}>${s.text}</a>` : s.text}</li>`)}</ul>`
              : row.why ? null : html`<ul class="hub-perm-sources"><li class="note">${tp("none")}</li></ul>`}
            ${row.why ? html`<p class="note" data-why>${row.why}</p>` : null}</td></tr>`)}
      </tbody></table>`}
  </div>`;
}
