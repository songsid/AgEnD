// S-299 (S-293 §3, batch C): Administration → Permissions opens with "Who can do what" — read-only, for Hub administrators.
// Each ability lists every place that grants it, read live from the same answers the editors read, and each source is a link
// to where it is edited. The words follow the server's decisions (src/hub/roles/evaluate.ts, rooms/admin.ts, mcp/policy.ts,
// personal/owner-host.ts): nothing here decides who may do what. Below it, the Roles and Allowed list sub-tabs.
import { html, useEffect, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { navigate } from "/assets/app-nav.js";
import { Skeleton } from "/assets/ui-states.js";
import { personRows } from "./hub-person-permissions.js";
import { roleName } from "./hub-role-view.js";
import { hr } from "./hub-roles-strings.js";
import { policyRows } from "./hub-policy-subjects.js";

register("hubPermSummary", {
  en: {
    access: "Who has access?", known: "Based on people the Hub knows. People with unknown access are listed separately.",
    granted: "Has access", empty: "No one has confirmed access.", conditional: "Needs a code or approval",
    unknown: "Unknown", progress: "Checked {0} of {1} people", more: "Check more",
    incomplete: "No one has confirmed access yet. Some people haven't been checked.",
    title: "Who can do what", lead: "Each ability lists every place that grants it. Any one of them is enough.", ability: "Ability", sources: "Granted by", sep: ", ",
    chat: "Chat with agents", share: "Share agents", connect: "Connect a Fleet", rooms: "Create rooms", apps: "Use their own AI app", personal: "Personal agents",
    legacyChat: "No limits yet: everyone who can sign in (the agent’s owner must still allow them)", legacyShare: "No limits yet: everyone who can sign in, from their own Fleet",
    legacyConnect: "A join code, an invitation or a Hub administrator’s approval",
    legacyNote: "No limits yet: everyone who can sign in can chat with agents whose owners allowed them, and share agents from their own Fleet. Connecting a Fleet still needs a join code, an invitation or a Hub administrator’s approval. The limits start when you add the first entry.",
    paused: "Nobody: the allowed list is paused", pausedConnect: "Only with a join code, an invitation or a Hub administrator’s approval: the allowed list is paused",
    pausedNote: "The allowed list is paused: until it is turned back on, nobody can chat with agents or share agents, and a Fleet connects only with a join code, an invitation or a Hub administrator’s approval (except for excluded people).",
    listOne: "Allowed list: 1 entry", listN: "Allowed list: {0} entries", roles: "Roles: {0}", noRoles: "Roles: none",
    excludedOne: "Excluded: 1 person", excludedN: "Excluded: {0} people", codesOne: "Join codes: 1 live", codesN: "Join codes: {0} live",
    roomAdmins: "Hub administrators",
    roomChat: "people who can chat with agents",
    roomPeople: "people on the list",
    roomTeams: "members of listed teams",
    roomRoles: "people with a role that allows room creation",
    adminsOnly: "Hub administrators only",
    admins: "Hub administrators: always", everyone: "Everyone who can chat with agents: {0}", on: "on", off: "off",
    named: "Named list: {0}, {1}", personOne: "1 person", personN: "{0} people", teamOne: "1 team", teamN: "{0} teams",
    entriesOne: "Named list: 1 entry", entriesN: "Named list: {0} entries", allSignIn: "Everyone who can sign in", offAll: "Off for everyone",
    unread: "Couldn’t read this. Reload the page to try again.",
    rootNote: "The first administrator isn’t counted in the Administrator role; “{0}” under {1} gives them chat, share and connect a Fleet.",
    sub: "Permission settings", subRoles: "Roles and assignments", subAllowed: "Allowed list",
  },
  "zh-TW": {
    access: "誰有權限？", known: "依 Hub 已知的人員列出，無法判斷權限的人會另外列出。",
    granted: "有權限", empty: "沒有確認有權限的人。", conditional: "需要加入碼或核准",
    unknown: "無法判斷", progress: "已檢查 {0} 人，共 {1} 人", more: "繼續檢查",
    incomplete: "目前還沒有人確認有權限，還有人尚未檢查。",
    title: "誰可以做什麼", lead: "每一種能力列出所有給它的地方。任何一個來源允許，就算允許。", ability: "能力", sources: "從哪裡來", sep: "、",
    chat: "和 Agent 聊天", share: "分享 Agent", connect: "連接 Fleet", rooms: "開房間", apps: "用自己的 AI App", personal: "個人 Agent",
    legacyChat: "目前沒有限制：所有可以登入的人，但仍要 Agent 擁有者允許", legacyShare: "目前沒有限制：所有可以登入的人，分享自己 Fleet 的 Agent",
    legacyConnect: "加入碼、邀請或 Hub 管理員核准",
    legacyNote: "目前沒有限制：所有可以登入的人，都能和擁有者允許他使用的 Agent 聊天，也能分享自己 Fleet 的 Agent。連接 Fleet 仍需要加入碼、邀請或 Hub 管理員核准。新增第一個項目後就會開始限制。",
    paused: "沒有人：允許清單已暫停", pausedConnect: "只能靠加入碼、邀請或 Hub 管理員核准：允許清單已暫停",
    pausedNote: "允許清單已暫停：重新開啟之前，沒有人能和 Agent 聊天或分享 Agent；連接 Fleet 只能靠加入碼、邀請或 Hub 管理員核准（已排除的人除外）。",
    listOne: "允許清單：1 個", listN: "允許清單：{0} 個", roles: "角色：{0}", noRoles: "角色：沒有",
    excludedOne: "已排除：1 人", excludedN: "已排除：{0} 人", codesOne: "加入碼：1 組有效", codesN: "加入碼：{0} 組有效",
    roomAdmins: "Hub 管理員",
    roomChat: "可以和 Agent 聊天的人",
    roomPeople: "名單上的人",
    roomTeams: "名單上團隊的成員",
    roomRoles: "角色允許開房間的人",
    adminsOnly: "僅限 Hub 管理員",
    admins: "Hub 管理員：一定可以", everyone: "所有可以和 Agent 聊天的人：{0}", on: "開", off: "關",
    named: "名單：{0}、{1}", personOne: "1 人", personN: "{0} 人", teamOne: "1 個團隊", teamN: "{0} 個團隊",
    entriesOne: "名單：1 個", entriesN: "名單：{0} 個", allSignIn: "所有可以登入的人", offAll: "全部關閉",
    unread: "讀不到這一項。請重新整理頁面再試一次。",
    rootNote: "第一位管理員不算在「管理員」角色裡；到「{1}」按「{0}」才有前三項。",
    sub: "權限設定", subRoles: "角色與指派", subAllowed: "允許清單",
  },
});
export const hps = (key, ...a) => t(`hubPermSummary.${key}`, ...a);
const count = (n, one, many) => n === 1 ? hps(one) : hps(many, n);

/** Where each source is edited: Administration's ?view=. */
export const SOURCE_VIEWS = Object.freeze({ roles: "permissions", list: "allowed-list", codes: "people", features: "features" });
const SELF = [["chat", "ask_agents", "legacyChat"], ["share", "publish_agents", "legacyShare"], ["connect", "pair_fleet", "legacyConnect"]];
const current = (a, now) => a.startsAt <= now && (a.expiresAt === null || a.expiresAt === undefined || a.expiresAt > now);
// An allowed-list AD group is carried as an assignment (src/hub/roles/convert.ts): it is the allowed list's, not a role's.
const listAssignment = (a) => String(a.id).startsWith("legacy:group:");

/** Role names that grant `perms` to someone now (a current assignment; connect needs at least one Fleet). */
function roleNames(view, perms, now, needsFleet = false) {
  const policy = view?.policy; if (!policy) return null;
  const roles = new Map(policy.roles.map((r) => [r.id, r])), names = [];
  for (const a of policy.assignments) {
    const role = roles.get(a.roleId);
    if (!role || listAssignment(a) || !current(a, now) || !perms.some((p) => role.permissions.includes(p))) continue;
    if (needsFleet && !((a.maxFleets ?? role.defaultMaxFleets) > 0)) continue;
    const name = roleName(role, view); if (!names.includes(name)) names.push(name);
  }
  return names;
}
const rolesLine = (names) => names === null ? null : { text: names.length ? hps("roles", names.join(hps("sep"))) : hps("noRoles"), to: SOURCE_VIEWS.roles };
const failed = () => ({ text: hps("unread"), failed: true });

/**
 * The table's rows from the answers read (each `{ok:false}` or null when it could not be read; `rooms`/`apps`/`personal`
 * undefined when this Hub doesn't offer the feature). Pure: the tests pin each row against the server's rules.
 */
export function permissionRows({ roles, list = null, codes = null, rooms, apps, personal } = {}, now = Date.now()) {
  const view = roles?.ok ? roles.view : null, policy = list?.ok ? list.policy : null;
  const state = policy?.state ?? view?.policy?.state ?? null, rolesActive = view?.policy?.rolesActive === true;
  const rows = [];
  for (const [key, cap, legacy] of SELF) {
    let sources;
    if (state === null) sources = [failed()];
    else if (state === "never-enabled") sources = [{ text: hps(legacy), to: SOURCE_VIEWS.list }];
    // Prism: paused stops the list's and roles' self-service, but a join code or an administrator's approval still connects a
    // Fleet (prepareCodeRegistration / prepareManualRegistration), unless the owner is excluded.
    else if (state === "suspended") {
      const denied = cap === "pair_fleet" && policy ? (policy.denies ?? []).filter((d) => d.deny?.includes(cap)).length : 0;
      sources = [{ text: hps(cap === "pair_fleet" ? "pausedConnect" : "paused"), to: SOURCE_VIEWS.list },
        denied ? { text: count(denied, "excludedOne", "excludedN"), to: SOURCE_VIEWS.list } : null].filter(Boolean);
    }
    else {
      const fleet = cap === "pair_fleet";
      const entries = policy ? policyRows(policy).filter((r) => r.allow?.includes(cap) && (!fleet || r.maxFleets >= 1)).length : null;
      const denied = policy ? (policy.denies ?? []).filter((d) => d.deny?.includes(cap)).length : 0;
      sources = [rolesLine(roleNames(view, [cap], now, fleet)) ?? (roles ? failed() : null),
        entries === null ? failed() : { text: count(entries, "listOne", "listN"), to: SOURCE_VIEWS.list },
        denied ? { text: count(denied, "excludedOne", "excludedN"), to: SOURCE_VIEWS.list } : null].filter(Boolean);
    }
    if (key === "connect" && codes) {
      const live = codes.ok && Array.isArray(codes.codes) ? codes.codes.filter((c) => c?.state === "live").length : null;
      if (live === null) sources.push(failed()); else if (live) sources.push({ text: count(live, "codesOne", "codesN"), to: SOURCE_VIEWS.codes });
    }
    rows.push({ key, sources, settled: state === "suspended" && key !== "connect" });
  }
  if (rooms !== undefined) {
    const r = rooms?.ok ? rooms : null;
    // Reuse the source row's live assignments. Missing data must never imply admins alone.
    const creators = rolesActive ? roleNames({ ...view, policy: { ...view.policy, roles: view.policy.roles.filter((x) => x.kind !== "admin") } }, ["rooms.create", "hub.admin"], now) : null;
    const complete = typeof r?.everyone === "boolean" && Array.isArray(r.people) && Array.isArray(r.teams)
      && (roles === undefined || typeof view?.policy?.rolesActive === "boolean");
    const summary = complete ? [hps("roomAdmins"), r.everyone && hps("roomChat"), r.people.length && hps("roomPeople"),
      r.teams.length && hps("roomTeams"), creators?.length && hps("roomRoles")].filter(Boolean).join(hps("sep")) : null;
    const adminsOnly = complete && !r.everyone && !r.people.length && !r.teams.length && !creators?.length;
    rows.push({ key: "rooms", summary: adminsOnly ? hps("adminsOnly") : summary, settled: adminsOnly, sources: [{ text: hps("admins"), to: SOURCE_VIEWS.features },
      r ? { text: hps("everyone", hps(r.everyone ? "on" : "off")), to: SOURCE_VIEWS.features } : failed(),
      r ? { text: hps("named", count((r.people ?? []).length, "personOne", "personN"), count((r.teams ?? []).length, "teamOne", "teamN")), to: SOURCE_VIEWS.features } : null,
      // Role grants for rooms count only while roles are on (rooms/admin.ts after S-298); the Administrator role is "Hub administrators".
      rolesLine(creators)].filter(Boolean) });
  }
  if (apps !== undefined) {
    const a = apps?.ok ? apps : null;
    rows.push({ key: "apps", settled: a?.enabled === false, sources: [!a ? failed() : { text: !a.enabled ? hps("offAll") : a.everyone ? hps("allSignIn") : count((a.subjects ?? []).length, "entriesOne", "entriesN"), to: SOURCE_VIEWS.features }] });
  }
  if (personal !== undefined) {
    const p = personal?.ok ? personal : null;
    rows.push({ key: "personal", settled: p?.enabled === false, sources: !p ? [failed()] : !p.enabled ? [{ text: hps("offAll"), to: SOURCE_VIEWS.features }]
      : [{ text: hps("admins"), to: SOURCE_VIEWS.features }, { text: hps("named", count((p.people ?? []).length, "personOne", "personN"), count((p.teams ?? []).length, "teamOne", "teamN")), to: SOURCE_VIEWS.features }] });
  }
  return rows;
}
/**
 * The notes under the table: the allowed list's state in full, and the first administrator's own access — said to the first
 * administrator only (the Roles button is theirs) and only while the list is on (paused, it would give them nothing; Prism).
 */
export function permissionNotes({ roles = null, list = null } = {}) {
  const view = roles?.ok ? roles.view : null, state = list?.ok ? list.policy?.state : view?.policy?.state;
  const viewerIsRoot = !!view?.root && !!view?.actor && view.root.realm === view.actor.realm && view.root.objectId === view.actor.objectId;
  return [state === "never-enabled" ? "legacyNote" : state === "suspended" ? "pausedNote" : null,
    state === "enabled" && viewerIsRoot && view.rootSelfUsed === false ? "rootNote" : null].filter(Boolean);
}

// Keep conditional connections and missing directory answers out of the confirmed list.
export function accessGroups(people, ability, teams, previous) {
  const groups = { granted: [], conditional: [], unknown: [] };
  if (previous) for (const key of Object.keys(groups)) groups[key] = previous[key].slice();
  for (const person of people) {
    const row = personRows(person.view, teams).find(r => r.key === ability);
    if (row?.outcome === "deny") continue;
    const group = row?.outcome === "allow" || row?.outcome === "legacy" ? "granted"
      : row?.outcome === "code" ? "conditional" : "unknown";
    groups[group].push({ person: person.person, displayName: person.displayName, login: person.login, reasons: group === "granted" ? row.sources.map(s => s.text) : [] });
  }
  // Keep the stable server cursor even when names change. Sort each growing list in the reader’s locale.
  for (const list of Object.values(groups)) list.sort((a, b) =>
    (a.displayName || a.login).localeCompare(b.displayName || b.login) || a.login.localeCompare(b.login));
  return groups;
}

function AccessPage({ client, ability }) {
  const [after, setAfter] = useState(null), [page, setPage] = useState(null);
  useEffect(() => {
    let live = true;
    const read = async () => {
      const r = await client.permissionPage(after);
      if (!live || !r?.ok || !Array.isArray(r.people) || !Number.isSafeInteger(r.total)) return null;
      let teams = new Map();
      if (!after && ability === "rooms" && client.teams) {
        try {
          const names = await client.teams();
          if (names?.ok) teams = new Map(names.teams.map(team => [team.id ?? team.teamId, team.name]));
        } catch { /* The source still says "a team" if its name is unavailable. */ }
      }
      return { ...r, teams };
    };
    read().catch(() => null).then(r => {
      if (!live) return;
      setPage(previous => {
        if (!r) return { failed: true };
        const checked = (previous?.checked ?? 0) + r.people.length;
        // Don't present an incomplete check as final when the number of known people changes.
        if ((previous && previous.total !== r.total) || (r.next ? checked >= r.total : checked !== r.total))
          return { failed: true };
        const teams = previous?.teams ?? r.teams;
        const groups = accessGroups(r.people, ability, teams, previous?.groups);
        return { groups, checked, total: r.total, next: r.next, after, teams };
      });
    });
    return () => { live = false; };
  }, [client, ability, after]);
  if (!page) return html`<div aria-busy="true"><${Skeleton} variant="rows" lines=${2} /></div>`;
  if (page.failed) return html`<p role="alert" class="err">${hps("unread")}</p>`;
  const groups = page.groups;
  return html`<div class="hub-access-page">
    <p class="note">${hps("known")}</p>
    <p role="status">${hps("progress", page.checked, page.total)}</p>
    ${Object.entries(groups).map(([key, people]) => !people.length && key !== "granted" ? null : html`
      <div key=${key} data-access=${key}><strong>${hps(key)}</strong>
        ${!people.length ? html`<p class="note">${hps(page.next ? "incomplete" : "empty")}</p>` : html`
          <ul class="hub-perm-sources">${people.map(p => html`<li key=${p.person}>
            <bdi>${p.displayName || p.login}</bdi>
            ${p.displayName && p.displayName !== p.login ? html`<small><bdi>${p.login}</bdi></small>` : null}
            ${p.reasons.length ? html`<div class="note">${p.reasons.join(hps("sep"))}</div>` : null}
          </li>`)}</ul>`}
      </div>`)}
    ${page.next ? html`<div><button type="button" class="btn" disabled=${page.after !== after}
      onClick=${() => setAfter(page.next)}>${hps("more")}</button></div>` : null}
  </div>`;
}

export function EffectiveAccess({ client, ability, revision }) {
  const [expanded, setExpanded] = useState(false);
  if (!client?.permissionPage) return null;
  return html`<details class="hub-access" onToggle=${e => setExpanded(e.currentTarget.open)}>
    <summary>${hps("access")}</summary>
    ${expanded ? html`<${AccessPage} key=${revision} client=${client} ability=${ability} />` : null}
  </details>`;
}

const open = (view) => (e) => { if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return; e.preventDefault(); navigate(`/ui/hub/admin?view=${view}`); };
/**
 * The table. `features`: which feature rows this Hub offers ({rooms, apps, personal}), and `roles: false` where it serves no roles; `scope`: the session's csrf, which the
 * AI apps and personal agents reads are bound to.
 */
export const PERMISSIONS_CHANGED = "agend:hub-permissions-changed";
export function PermissionsSummary({ client, features = {}, scope = null }) {
  const [data, setData] = useState(null), [tick, setTick] = useState(0);
  // Prism: the editors under the table (allowed list, roles, root defaults) announce a saved change; read everything again.
  useEffect(() => { const again = () => setTick((n) => n + 1); const w = globalThis.window; w?.addEventListener(PERMISSIONS_CHANGED, again); return () => w?.removeEventListener(PERMISSIONS_CHANGED, again); }, []);
  useEffect(() => {
    let live = true;
    const read = (fn) => Promise.resolve().then(fn).catch(() => ({ ok: false }));
    const has = (m) => typeof client?.[m] === "function";
    // M-5074: roles only where this Hub serves them (session role-settings-v1); a Hub without them (a binding awaiting repair)
    // shows its other sources, not "Couldn't read this". A caller that does not say (an older page) reads them as before.
    void Promise.all([features.roles !== false && has("roles") ? read(() => client.roles()) : features.roles === false ? undefined : null, has("groupPolicy") ? read(() => client.groupPolicy()) : null,
      has("enrolmentCodes") ? read(() => client.enrolmentCodes()) : null,
      features.rooms ? read(() => client.roomCreators()) : undefined, features.apps ? read(() => client.aiAppsSettings(client.aiAppsScope?.())) : undefined,
      features.personal ? read(() => client.personalAgentSettings(scope)) : undefined])
      .then(([roles, list, codes, rooms, apps, personal]) => { if (live) setData({ roles, list, codes, rooms, apps, personal }); });
    return () => { live = false; };
  }, [client, scope, features.rooms, features.apps, features.personal, features.roles, tick]);
  if (!data) return html`<section class="card hub-perm-summary" aria-busy="true"><h3>${hps("title")}</h3><${Skeleton} variant="rows" lines=${4} /></section>`;
  const rows = permissionRows(data), notes = permissionNotes(data);
  return html`<section class="card hub-perm-summary" data-perm-summary="1"><h3>${hps("title")}</h3><p class="note">${hps("lead")}</p>
    <table class="hub-perm-table"><thead><tr><th scope="col">${hps("ability")}</th><th scope="col">${hps("sources")}</th></tr></thead><tbody>
      ${rows.map((r) => {
        const sources = html`<ul class="hub-perm-sources">
          ${r.sources.map((s, i) => html`<li key=${i}>${s.to ? html`<a href=${`/ui/hub/admin?view=${s.to}`} onClick=${open(s.to)}>${s.text}</a>` : html`<span class=${s.failed ? "err" : ""}>${s.text}</span>`}</li>`)}</ul>`;
        return html`<tr key=${r.key} data-ability=${r.key}><th scope="row">${hps(r.key)}</th><td>
          ${r.summary ? html`<strong>${r.summary}</strong>` : null}
          ${sources}
          ${r.settled ? null : html`<${EffectiveAccess} key=${scope} client=${client} ability=${r.key} revision=${tick} />`}
        </td></tr>`;
      })}
    </tbody></table>
    ${notes.map((k) => html`<p key=${k} class="note" data-perm-note=${k}>${k === "rootNote" ? hps(k, hr("rootDefaults"), hps("subRoles")) : hps(k)}</p>`)}</section>`;
}
/** Roles and Allowed list, under the table. `current`: "roles" or "allowed-list". */
export function PermissionSubTabs({ current }) {
  return html`<nav class="hub-admin-tabs hub-perm-subtabs" aria-label=${hps("sub")} data-perm-subtabs="1">
    ${[["permissions", "roles", "subRoles"], ["allowed-list", "allowed-list", "subAllowed"]].map(([view, k, word]) => html`<a key=${k} href=${`/ui/hub/admin?view=${view}`}
      class=${`hub-admin-tab${k === current ? " active" : ""}`} aria-current=${k === current ? "page" : undefined} onClick=${open(view)}>${hps(word)}</a>`)}</nav>`;
}
