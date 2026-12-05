# Shared-agent owner management in Fleet Settings → Hub

M-4182, S-316. Status: accepted by the leader (12/5), pending Lumen's UX pass. Fable reviews the authorization sections, Lumen the UX sections, and the leader accepts.

## Product contract

Everything the owner of a shared agent does moves to the Fleet that runs the agent: **Settings → Hub → Shared agents**. That covers sharing it, choosing who may ask (people, teams and AD groups), for how long, revoking, pausing and resuming, stopping, and reading recent questions. The Hub keeps the record of who may ask and enforces it on every question. It no longer has a page where the owner changes it. The Hub drops its **My agents** sidebar row and page, and it drops creating personal agents (the separate Windows Runtime). Old links land on a plain page that says where the controls went.

Nothing is copied or converted. Grants, pauses, expiries, stopped lists and GUID-bound group grants stay in the Hub tables they live in today. The Fleet page reads and changes them through new owner calls on the member link it already holds. The Hub stays the system of record, so there is no second copy that could drift.

"My AI apps" (#4855, M-4181) is a separate person-level Hub row and stays as it is. Letting an AI app answer questions is a separate card and out of scope here.

## 1. Inventory and new homes

Every owner action on today's Hub owner pages, with where it lives after this change. File and line references are to `release/2.3.5-alpha` at 15936cee1.

| Today on the Hub | Route and service | New home in Fleet Settings → Hub |
| --- | --- | --- |
| List my shared agents (`HubMine`, `hub-my-agents.js`) | `GET /hub/v1/me/agents`, `GET /hub/v1/exposures` (owner rows) | The Shared agents list. Each shared row gains a summary ("4 people · 1 team · paused") and an expand control |
| Refresh the list | `POST /me/agents/refresh` → `agent.catalog-refresh` | Not needed. The Fleet is the source of its own agent list |
| Share or stop from the Hub page (tick + "Share N", stop dialog) | `POST /me/agent-sharing` → `exposure.request` | Already on the Fleet: the per-agent Share switch. The Hub-page path is removed with its Fleet setting and Undo notices (§4) |
| Reuse the previous ask list after a stop | `GET/POST /me/agents/:id/previous-access` | Row action **Use the previous list** after Share again, while the stopped list is kept |
| Allow who may ask: person, team, AD group; 1/7/30/90 days; paste many | `POST /hub/v1/grants`, `POST /exposures/:id/grant-subjects/search`, `POST /grants/preview` | **Who may ask** inside the expanded row: an add form with search and a duration picker. Groups appear only where the Hub says this owner may add them (§2, G6) |
| Extend or renew a grant | Re-grant the same subject (the old grant is revoked and rooms closed, `catalog.ts:509`) | Row action **Extend** on each grant, using the same re-grant. The copy says that renewing starts a new access period |
| Revoke a grant | `DELETE /hub/v1/grants/:id?revision=` | **Remove** on each grant, with a confirm |
| Pause or resume answering | `POST /exposures/:id/sharing` (`sharing-pause-v1`) | **Pause sharing** / **Resume sharing** on the row (the shipped terms) |
| Stop sharing (owner freeze) | `POST /exposures/:id/freeze` | The existing Share switch turned off, which withdraws (§3). The owner freeze button is not carried over; the Hub admin freeze stays |
| Recent questions (last 20; asker, time, stage; no text) | `GET /exposures/:id/activity` (audited) | **Recent questions** inside the expanded row, with the same fields and the same audit |
| Edit the intro the askers see | `PUT /exposures/:id/intro` | **Intro** inside the expanded row |
| Show the quota band to askers | `POST /exposures/:id/quota` | Switch **Show usage level to askers** |
| Findable in rooms | `GET/PUT /exposures/:id/room-discovery` | Switch **People can add it to rooms** |
| Rooms this agent is in, and Leave | `GET /exposures/:id/rooms`, `DELETE /rooms/:id/members/:mid` | **Rooms** inside the expanded row, with **Remove from room** |
| Accept room agent requests (per owner) | `GET/PUT /me/agent-request-settings` | One owner-level switch under the Shared agents heading |
| Personal agent: get command, enroll, configure, publish, replace computer, disconnect | `/hub/v1/me/personal-agent*` | **Removed.** See §4 for agents that already exist |

Two items stay on the Hub because they are not owner pages. `GET /hub/v1/exposures` is also the askable catalog behind New chat, and the admin freeze (`POST /hub/v1/admin/exposures/:id/freeze`) is a Hub admin control.

## 2. Authorization

### Who acts

A Fleet has exactly one Hub owner. It is fixed when the Fleet pairs (`pairing.ts:20-23`), and the Hub reads it from the authenticated link (`HubLinkContext.owner`), never from anything the Fleet sends. Owner calls over the link act as that person, and the Hub checks every call against that owner. This is the model `people.search` already uses for the agents' `hub_people_search` tool (`rooms/service.ts:526`).

On the Fleet, the people who can reach Settings → Hub are its admins. That means an admin session, or the host's header token. Read-only and guest sessions see nothing, and over the public link only an admin passes (`settings-api.ts:110-121`). A Fleet admin acts as the Hub owner for that Fleet's own agents. This is already true for sharing: any Fleet admin can publish or withdraw. The Fleet sends the acting session's display label as an advisory `actor` field for the Hub audit line. It is never an identity, and the Hub never grants anything because of it.

### Gates and the threat each one answers

| Gate | Where | Threat it answers |
| --- | --- | --- |
| **G1. Admin session or header token** on `/api/hub/member/agents/*` | Fleet | A read-only or guest Fleet user changing who may reach the owner's agents, or reading who asked them. The same gate already protects publish and withdraw |
| **G2. Held change for widening only** (add or extend a grant, resume a pause, set findable in rooms on), using the existing Settings pending-change pattern that publish uses (`settings-effect.ts:91`). Narrowing runs at once (remove, pause, withdraw, findable off), as withdraw does today | Fleet | A stolen or mistaken admin session quietly opening the owner's agents to more people. Narrowing can't harm anyone, so it gets no extra step (decision reduce-overdesigned-permissions) |
| **G3. Owner from the link.** The Hub builds the request context for `link.owner` and re-checks `ownerEligible` (`policy.ts:95`) | Hub | A Fleet claiming to act for someone else, and an owner whose directory account was disabled continuing to grant access |
| **G4. Fleet binding.** The exposure must have `fleet_id` equal to the link's Fleet and `source_kind = 'fleet'`. A grant must belong to such an exposure | Hub | Confused deputy: one Fleet's admins managing another Fleet's agents that happen to have the same owner (the two Fleets may have different admins). It also keeps personal-agent exposures out of reach |
| **G5. Revision and epoch checks** (`exposureRevision`, grant `revision`, `sharingEpoch`) as the HTTP routes do today | Hub | Lost updates: a stale Fleet page undoing a newer change made from another tab |
| **G6. AD groups stay Hub-admin only** (M-4147, `hubAdminForGroups`). For group search, preview and grant, the Hub checks `hub.admin` for `link.owner` and requires `ad-direct-guid`. `owner.view` returns `canGrantGroups` so the Fleet only offers groups when they will work | Hub | Granting a whole directory group is a wide blast radius. The user restricted it to Hub admins (hmsg-a920bf8b). Decided (D1): M-4147 stands for the Fleet page |
| **G7. Bounded search.** Search returns at most 20 rows with only display name, login, and for groups `cn` and GUID; never email or directory configuration. It uses the existing 30-units-per-minute bucket, keyed per owner and Fleet | Hub | Directory enumeration through a Fleet. A token holder could otherwise page the whole directory faster than the Hub page allows |
| **G8. Activity reads stay audited** (`exposure.activity-read`, with `via` and `actor`) | Hub | Owner snooping on who asked is allowed, but leaves a trace the Hub admin can see, as today |
| **G9. Capability negotiation** (`owner-manage-v1`, §5) | both | An older peer receiving a frame it doesn't know drops the whole link (`socket.ts:41-49`). Neither side sends owner frames unless both agreed |
| **G10. Idempotent writes.** Every write carries an `operationId`, and the Hub keeps its result for the replay window | Hub | A timeout followed by a retry creating two grants, or revoking a re-created grant |

No other gate is added. In particular, there is no per-agent owner PIN, no second confirmation for narrowing, and no Hub-side approval of Fleet requests. None of them answers a threat that G1–G10 leave open.

### Directory search through the Fleet

The Fleet never talks to the directory. It sends `owner.search` with the exposure, its revision, the kind (person, team or group) and either a query or pasted entries. The Hub runs the existing `HubGrantSearch.search` as `link.owner` (G3, G4, G6, G7) and returns the same bounded rows the Hub page returns today. A group result carries `{objectId (GUID), cn, dn}`. The grant call sends back the GUID, and the Hub re-resolves it through `resolvePolicyGroup` before writing, exactly as the browser path does. So the Fleet holds a label for display, never authority.

## 3. Data: what carries over

Nothing moves, so everything carries over unchanged.

- **Grants** (`hub_grants`: subject, permissions, `starts_at`, `expires_at`, `state`, `revision`, `approved_by`) stay in place and keep applying to every question through the same evaluator. The Fleet page lists them through `owner.view`.
- **Group grants** keep their GUID-bound subject and DN label. They stay listed and revocable, even by an owner who is no longer a Hub admin, as M-4147 already promises.
- **Pauses** (`sharing_paused`, `sharing_epoch`) keep their meaning. The Fleet's Pause and Resume call the same `HubSharingService.change`, so resume re-proves `sharingPermission` as it does today.
- **Expiries** keep running; nothing resets them.
- **Owner freezes** (`frozen_through`) that already exist stay. The row shows "Stopped on the Hub" with **Share again**. That republishes with a new revision, which already lifts a freeze (`catalog.ts:185`).
- **Stopped ask lists** (`hub_stopped_ask_lists`) stay and back **Use the previous list**.
- **Intros, quota visibility, room discovery and agent-request settings** stay in their tables.

One semantic choice: the Fleet page has a single way to stop sharing, the Share switch, which withdraws. Withdrawing settles grants and keeps the stopped list (`settleSharingWithdrawal`, `keepStoppedList`), so nothing that a freeze kept is lost: the list comes back through Use the previous list. Offering both "stop" (freeze) and "unshare" (withdraw) on one row would be two buttons for one intent.

## 4. Hub removal

**UI.** Remove the My agents page and its parts:
- `hub-my-agents.js`, `hub-my-agents-model.js`, `hub-my-agents-strings.js`;
- `hub-grant-picker.js`, `hub-grant-strings.js`;
- the owner half of `hub-personal-agent.js`;
- in `panel-hub.js`: `HubMine`, `HubAgentPage`, `AllowDialog`, `LegacyAllowDialog`, `readActivity`, `stateTag`, `grantSummary` (lines 1353–1540), the string registers `hubSharing`, `hubPastAccess` and `hubGrantStatus`, `TITLES.exposures`, the session-menu item "mine", the launcher pill `hub-launch-share`, and the sidebar row `row("exposures", …)` in `HubSide` (line 745);
- the matching CSS (`hub-my-agents.css`, `hub-grant-picker.css`, `hub-sharing.css`);
- the `HUB_UI_MODULES` entries (`compose.ts:97`).

String keys used only there go with them. `rowMenu` and `revokeItem` stay, because the Admin Fleet list uses them.

**Routes.** Remove the browser-only owner routes:
- `/hub/v1/me/agents`, `/me/agents/refresh`, `/me/agents/:id/previous-access`;
- `/hub/v1/me/agent-sharing[/:id]`;
- `POST /hub/v1/grants`, `DELETE /hub/v1/grants/:id`, `/grants/preview`;
- `/exposures/:id/{grant-subjects/search, activity, sharing, freeze, intro, quota, room-discovery, rooms}`;
- `/hub/v1/me/agent-request-settings`;
- `/hub/v1/me/personal-agent*`.

The services they call stay, because the owner frames call them. Keep `GET /hub/v1/exposures` (New chat), the admin freeze, and admin personal-agent settings until the personal runtime is gone (below).

**Sharing from the Hub page.** The Hub stops offering `agent-catalog-v1`, `exposure-request-v1` and `agent-catalog-lapse-v1` in its welcome. Those use the no-slot pattern, so an older Fleet simply stops sending catalogs, and nothing breaks. On the Fleet, the switch **Let me share agents from the Hub page**, its 24-hour Undo notices and the `exposure.request` handler are removed in the same release. This supersedes the 11-17 decision "Hub sharing from the Hub page: tick + Share N"; the leader updates that decision.

**Personal agents.** Creation, enrollment and the owner page are removed. Decided (D2), for agents that already exist: at the removal release, freeze every `source_kind = 'personal'` exposure, so it no longer answers. Make `/runtime/v1/enroll*` refuse with `hubPointer.personalRetired`, which points to My AI apps. Make `/runtime/v1/connect` close the socket with the same reason. Keep the rows, and add no migration step, as the user asked. The admin personal-agent settings card goes with them.

**Old URLs.** `/ui/hub/exposures`, with or without `?agent=…&grant=1`, keeps serving the Hub shell. The shell shows a plain page with `hubPointer.moved`. The Hub records no Fleet web address (the link carries the Hub's own web origin, not the Fleet's), so the page is text only and names the person's connected Fleets from `GET /me/fleets`. The personal-agent paths show the same retirement line. Old bookmarks and the links in older Fleets therefore land somewhere useful. `app-route.js` keeps the route mapping so the pointer renders inside the shell.

**Inbound links to re-point.** On the Fleet: the "Allow someone to ask…" link (`settings-hub.js:339`) and `agent-who-can-use.js:199` now open the agent's own row on the same page. On the Hub: `hub-room-owner-requests.js:108`, `hub-welcome.js:111-112` and `hub-intro-notice.js:15` now point to the Fleet. `hub-personal-agent.js:66,76` goes away.

**Older Fleets still connected.** An older Fleet never negotiates `owner-manage-v1`. It keeps working:
- its agents stay shared;
- every grant keeps applying;
- the Share switch still withdraws.

What it loses is changing who may ask until it updates: its "Allow on Hub…" link lands on the pointer page. That page names the reason when the Hub can tell that the person's Fleets are older ("Update AgEnD on that Fleet to manage who may ask"). The alternative is keeping the Hub owner page alive only for owners whose Fleets lack the capability. That keeps all the removed code and both UIs in sync for one release, so it is not recommended. The pilot Fleets update on the beta channel.

**Older Hub, newer Fleet.** If the Hub doesn't offer `owner-manage-v1`, the Fleet shows today's Shared agents section unchanged, including its "Allow on Hub…" link.

## 5. Member protocol: `owner-manage-v1`

**Negotiation.** The Hub offers `owner-manage-v1` in its welcome. The member opts in by sending the first owner frame, the same no-slot pattern as `agent-catalog-v1` (`server.ts:243-262`). It costs no hello slot; 25 of the 32 are in use.

**Frames.** One request/result pair keeps the union small and reuses the HTTP routes' validation:
- `owner.request {op, input, operationId?, actor?}`, member to Hub;
- `owner.result {ok: true, value} | {ok: false, code, retryable}`, Hub to member, echoing `requestId` and `linkEpoch`.

`op` is a closed enum, and `input` is a discriminated union validated by the same zod schemas the browser routes use today:

| `op` | Input | Hub service |
| --- | --- | --- |
| `view` | `{exposureId?}` | owner rows for this Fleet: grants, state, pause/epoch, freeze, intro, quota and discovery flags, stopped-list presence, `canGrantGroups` |
| `search` | `{exposureId, exposureRevision, kind, q \| entries}` | `HubGrantSearch.search` |
| `grant-preview` | group subject | `catalog.previewGrant` (digest) |
| `grant` | `{exposureId, exposureRevision, subject, days, includeNested?, previewDigest?}` | `catalog.grant` |
| `revoke` | `{grantId, revision}` | `catalog.revokeGrant` |
| `sharing` | `{exposureId, revision, sharingEpoch, paused}` | `HubSharingService.change` |
| `previous-access` | `{exposureId}` view or use | `HubPreviousAccess` |
| `activity` | `{exposureId}` | `rooms.activity` (audited) |
| `intro` | `{exposureId, intro}` | `HubAgentIntros.save` (source `owner`) |
| `quota` | `{exposureId, visible}` | `quota.setVisible` |
| `room-discovery` | `{exposureId, findable}` | `HubRoomAgentDiscovery` |
| `rooms` | `{exposureId}` list, or `{roomId, memberId}` remove | `groupRooms.roomsForExposure` / room member removal |
| `request-settings` | owner-level get/set | `room-agent-requests` |

**Hub side.** The handler builds the `HubRequestContext` for `link.owner` with session id `member:<fleetId>` (G3), checks G4 before calling the service, and audits with `via: "fleet"` and the advisory `actor`. Errors map to the codes the routes already use (`not-found`, `conflict`, `denied`, `unsupported`, `limited`, `unavailable`).

**Timeouts.** The link RPC timeout is 5 s. A group grant re-resolves a GUID against the directory and can take longer, so owner frames get a 20 s bound. A write that times out is reported as "not confirmed", and the Fleet re-reads `view`. Retrying with the same `operationId` is safe (G10).

**Limits.** Frames stay well under 256 KiB. `view` is paged at 64 exposures, which matches the snapshot limit, and up to 200 grants per exposure, with a "more" cursor.

**Fleet side.** New member API under the existing Settings path:
- `GET /api/hub/member/agents/:exposureId` and `GET /api/hub/member/agents`;
- `POST …/search`;
- `POST …/grants` (held, G2);
- `DELETE …/grants/:grantId`;
- `POST …/sharing` (held only for resume);
- `GET …/activity`;
- `PUT …/intro`, `PUT …/quota`, `PUT …/room-discovery` (held only for on);
- `GET/DELETE …/rooms`;
- `GET/PUT /api/hub/member/request-settings`.

All of these are G1, with `Idempotency-Key` on writes, mapped onto `operationId`. The Fleet caches nothing beyond the open page.

## 6. UX (for Lumen)

The Shared agents section keeps its per-agent Share switch. A shared row gets an expand chevron and a one-line summary. Expanded, it shows these sections in order:
1. **Who may ask**: a list with a kind icon, name, "until <date>", and per-row Extend and Remove, followed by **Add people**. The add form has a search box, kind tabs (People, Teams, and AD groups when allowed), duration chips (1 day, 7 days, 30 days, 90 days) and a paste-many field.
2. **Pause sharing** or **Resume sharing** (the shipped terms).
3. **Recent questions**: the last 20, as name · time · stage.
4. **Intro**.
5. **Settings**: show usage level, people can add it to rooms.
6. **Rooms**.

The owner-level switch "Accept requests to add my agents to rooms" sits under the heading. A widening change (add, extend, resume, findable on) shows the existing pending-change bar with **Apply**, exactly as Share does today. Copy stays factual and positive. Every refusal names who can fix it, for example: "Only a Hub admin can add an AD group. Add people or a team instead."

### New strings (drafts)

| Key | en | zh-TW |
| --- | --- | --- |
| `hubOwner.whoMayAsk` | Who may ask | 誰可以提問 |
| `hubOwner.addPeople` | Add people | 新增人員 |
| `hubOwner.kindPeople` | People | 人員 |
| `hubOwner.kindTeams` | Teams | 團隊 |
| `hubOwner.kindGroups` | AD groups | AD 群組 |
| `hubOwner.groupsAdminOnly` | Only a Hub admin can add an AD group. Add people or a team instead. | 只有 Hub 管理員可以新增 AD 群組。請改為新增人員或團隊。 |
| `hubOwner.days` | {n} days | {n} 天 |
| `hubOwner.until` | Until {date} | 到 {date} |
| `hubOwner.extend` | Extend | 延長 |
| `hubOwner.extendNote` | Extending starts a new access period from today. | 延長會從今天起重新計算可提問的期間。 |
| `hubOwner.remove` | Remove | 移除 |
| `hubOwner.removeAsk` | Remove {name}? Their access to this agent ends now, and their chat with it closes. | 要移除 {name} 嗎？對方向這個 Agent 提問的權限會立即結束，與它的對話也會關閉。 |
| `hubOwner.pause` | Pause sharing (shipped term) | 暫停分享 |
| `hubOwner.resume` | Resume sharing (shipped term) | 繼續分享 |
| `hubOwner.paused` | Paused | 已暫停 |
| `hubOwner.stoppedOnHub` | Stopped on the Hub | 已在 Hub 上停止 |
| `hubOwner.previousList` | Use the previous list | 使用先前的名單 |
| `hubOwner.recent` | Recent questions | 最近的提問 |
| `hubOwner.recentNone` | No questions yet. | 還沒有人提問。 |
| `hubOwner.intro` | Intro | 簡介 |
| `hubOwner.showUsage` | Show usage level to askers | 讓提問者看到用量等級 |
| `hubOwner.findable` | People can add it to rooms | 其他人可以把它加入房間 |
| `hubOwner.rooms` | Rooms | 房間 |
| `hubOwner.removeFromRoom` | Remove from room | 從房間移除 |
| `hubOwner.acceptRoomRequests` | Accept requests to add my agents to rooms | 接受把我的 Agent 加入房間的請求 |
| `hubOwner.summary` | Non-zero parts only, joined with " · "; en singular for 1: "1 person" / "{n} people", "1 team" / "{n} teams", "1 group" / "{n} groups" | 只列出不為零的項目，以「 · 」連接：{n} 位人員、{n} 個團隊、{n} 個群組 |
| `hubOwner.notConfirmed` | Showing the Hub's latest state. Check that your change is in it. | 目前顯示 Hub 的最新狀態，請確認你的變更已在其中。 |
| `hubOwner.hubTooOld` | Update the Hub to manage who may ask here. | 請更新 Hub，才能在這裡管理誰可以提問。 |
| `hubPointer.moved` | Shared agents are managed in the Fleet that runs them: open that Fleet's Settings → Hub. | 分享的 Agent 改在執行它的 Fleet 上管理：請開啟那台 Fleet 的「設定 → Hub」。 |
| `hubPointer.updateFleet` | Update AgEnD on that Fleet to manage who may ask. | 請更新該 Fleet 的 AgEnD，才能管理誰可以提問。 |
| `hubPointer.personalRetired` | Personal agents are replaced by My AI apps: connect your own Claude Code or Codex there. | 個人 Agent 已由「我的 AI App」取代：請在那裡連接你自己的 Claude Code 或 Codex。 |

## 7. PR slices

| # | Slice | Depends on | Formal review | Captures |
| --- | --- | --- | --- | --- |
| 1 | Protocol `owner-manage-v1`, the Hub `owner.request` handler (G3–G10) over the existing services, plus tests: wrong Fleet, personal exposure, stale revision, group without admin, disabled owner, older-member negotiation, replayed `operationId` | — | Fable (authorization) | none (server only) |
| 2 | Fleet member client and `/api/hub/member/agents/*` (G1, G2, idempotency), plus tests with a fake Hub | 1 | Fable | none |
| 3 | Fleet Settings → Hub per-agent management UI and strings (en/zh-TW), hidden while the Hub lacks `owner-manage-v1` | 2 | Prism (parity) + Lumen (UX) | Desk and phone, light and dark, en and zh-TW: collapsed list; expanded row; add form with groups allowed and refused; pending-change bar; paused; stopped on the Hub; recent questions empty and filled; refusal text; older-Hub fallback |
| 4 | Hub removal: My agents row, page and routes; grant picker; Hub-page sharing (stop offering its capabilities, plus the Fleet switch, Undo and handler); personal-agent creation and the D2 retirement; pointer page; inbound links re-pointed; tests removed or replaced | 3, same release | Fable + Prism | The Hub sidebar without the row; the pointer page with connected Fleets listed, with none, and with an older Fleet; the personal-agent retirement line |
| 5 | Docs: the Hub skill's owner sections (`SKILL.md` 394–470 and 912–960), the web-dashboard skill, website docs, changelog fragments (copy PASS) | 3, 4 | the leader (copy) | — |

Slices 3 and 4 ship in the same release, so there is never a release in which neither the Hub nor the Fleet can change who may ask.

## Decisions (leader, 12/5, on #4856 @3fb3ae665)

- **D1.** Keep M-4147: AD groups stay Hub-admin only (the user's 12/4 decision). "incl. AD groups" in the card described today's list; it did not lift M-4147. G6 stands as written.
- **D2.** Freeze and refuse existing personal agents at the removal release. The refusal text is `hubPointer.personalRetired`, which points to My AI apps.
- **D3.** Older Fleets lose changes to who may ask until they update. There is no one-release Hub owner page.
- The leader marks decision 2101c5b2 (Hub-page sharing) superseded when slice 4 ships, and retires fc41da46 (Windows Runtime install) along with personal agents.

Copy follows rule 7093bf80 and the Hub terms: zh-TW 房間 (not 聊天室) and 分享 (not 共享).
