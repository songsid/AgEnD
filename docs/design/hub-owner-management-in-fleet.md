# Shared-agent owner management in Fleet Settings → Hub

M-4182, S-316. Status: accepted by the leader (12/5). Revised for Lumen's UX review (comment 7440567767) and the leader's rulings on it. Fable reviews the authorization sections, Lumen the UX sections, and the leader accepts.

## Product contract

Everything the owner of a shared agent does moves to the Fleet that runs the agent: **Settings → Hub → Shared agents**. That covers sharing it, choosing who may ask (people, teams, and AD groups where a Hub admin may add them), for how long, extending, removing, pausing and resuming, stopping, and reading recent questions. ClassicBot rooms shared on the Hub follow the same path (decision 215c8928).

The Hub keeps the record of who may ask and enforces it on every question. It no longer has a page where the owner changes it. The Hub drops its **My agents** sidebar row and page, and it drops creating personal agents (the separate Windows Runtime). Old links land on a plain page that says where the controls went.

Nothing is copied or converted. Grants, pauses, expiries, stopped lists and GUID-bound group grants stay in the Hub tables they live in today. The Fleet page reads and changes them through new owner calls on the member link it already holds. The Hub stays the system of record, so there is no second copy that could drift.

The 2026-12-06 user decision moves **My AI apps** to the top of **My agents**, followed by **Shared agents** and **Messages from your agents**. The old My AI apps link opens the new section. The Hub administrator’s AI apps policy stays in Administration. Letting an AI app answer questions is a separate card.

**Amendment, 2026-12-07 (M-4225).** The user amended f2d263d6: the owner also manages who may ask an agent already shared from their Fleet on the Hub, under **My agents → Shared agents**. That covers allowing people, teams and (for Hub admins) AD groups, the length, Extend, Revoke, Pause and Resume, and Recent questions. The Hub page calls the same catalog, sharing and rooms services as owner-manage-v1, with the signed-in person as the owner; each service refuses anything that person does not own. Sharing an agent, Share again, Stop sharing, the intro, usage visibility and room finding stay Fleet-only. Fleet Settings keeps its full management. Both sides read the one Hub record, so a change on either side shows on the other's next read, and a stale revision or sharing epoch is refused.

## 1. Inventory and new homes

Every owner action on today's Hub owner pages, with where it lives after this change. File and line references are to `release/2.3.5-alpha` at 15936cee1.

| Today on the Hub | Route and service | After this change |
| --- | --- | --- |
| List my shared agents (`HubMine`, `hub-my-agents.js`) | `GET /hub/v1/me/agents`, `GET /hub/v1/exposures` (owner rows) | The Shared agents list in Fleet Settings → Hub. Each shared row shows a summary or state tag and can be expanded (§6) |
| ClassicBot rooms shared on the Hub | Same exposure and grant tables (215c8928) | Already rows in the same list (`kind: "classic-room"`, with its tag, `settings-hub.js:314`). They get the same expanded row and owner calls |
| Refresh the list | `POST /me/agents/refresh` → `agent.catalog-refresh` | Not needed. The Fleet is the source of its own agent list |
| Share or stop from the Hub page (tick + "Share N", stop dialog) | `POST /me/agent-sharing` → `exposure.request` | Already on the Fleet: the per-agent **Share** switch. The Hub-page path is removed with its Fleet setting and Undo notices (§4) |
| Reuse the previous ask list after a stop | `GET/POST /me/agents/:id/previous-access` | **Use the previous list**, offered on a row that is shared again while its stopped list is kept. It reinstates access, so it joins the held batch and its Apply (G2). AD-group entries need a Hub admin (G6, §5) |
| Allow who may ask: person, team, AD group; 1/7/30/90 days; paste many | `POST /hub/v1/grants`, `POST /exposures/:id/grant-subjects/search`, `POST /grants/preview` | **Allow someone to ask** in the expanded row: search, kind tabs, duration chips (default 7 days, as the Hub picker ships) and paste-many. Picks gather into one pending change with one Apply. Groups appear only where the Hub says this owner may add them (G6) |
| Extend a grant (today: re-grant, which closes the asker's chat, `catalog.ts:509`) | `POST /hub/v1/grants` again | **Extend** on each grant, with the same duration chips and the new end date shown. This becomes a real expiry update on the Hub (new owner op `extend`, §5). It keeps the grant, its rooms and the asker's chat |
| Revoke a grant | `DELETE /hub/v1/grants/:id?revision=` | **Remove** on each grant, with a confirm |
| Pause or resume answering | `POST /exposures/:id/sharing` (`sharing-pause-v1`) | **Pause sharing** / **Resume sharing** on the collapsed row, with one line telling it apart from the Share switch (§6) |
| Stop sharing (owner freeze) | `POST /exposures/:id/freeze` | The Share switch turned off, which withdraws (§3, "Freeze and Withdraw"). The owner freeze is not carried over; the Hub admin freeze stays |
| Recent questions (last 20; asker, time, stage; no text) | `GET /exposures/:id/activity` (audited) | **Recent questions** in the expanded row, with the same fields, the shipped stage words and the same audit |
| Edit the intro the askers see | `PUT /exposures/:id/intro` | **Intro** in the expanded row |
| Show the quota band to askers | `POST /exposures/:id/quota` | Switch **Show usage level to askers** |
| Findable in rooms | `GET/PUT /exposures/:id/room-discovery` | Switch **People can add it to rooms** |
| Rooms this agent is in, and Leave | `GET /exposures/:id/rooms`, `DELETE /rooms/:id/members/:mid` | **Rooms** in the expanded row, with **Remove from room** and a confirm. Over the link this is an agent-only removal scoped to the exposure (§5 `room-remove`), never the room manager's member removal |
| Requests to add my agent to a room: the inbox (accept with an agent, or decline) and the owner switch "Accept requests" | `hub-room-owner-requests.js`; `/hub/v1/agent-requests…`; `GET/PUT /me/agent-request-settings` | **Stays on the Hub.** It is a notice-like inbox about rooms, not agent management, and the switch belongs beside it. Its "My agents" link (`hub-room-owner-requests.js:108`) opens the pointer page |
| Empty My agents page: how a person with no agent gets one | `HubMine` empty state | The **Hub welcome page** carries that guidance ("Share an agent from your Fleet: Settings → Hub"). Its "Manage" and "Connect" links (`hub-welcome.js:111-112`), which went to My agents, are replaced by that text |
| Personal agent: get command, enroll, configure, publish, replace computer, disconnect | `/hub/v1/me/personal-agent*` | **Removed.** Existing ones are frozen (D2, §4) |

Two items stay on the Hub because they are not owner pages. `GET /hub/v1/exposures` is also the askable catalog behind New chat, and the admin freeze (`POST /hub/v1/admin/exposures/:id/freeze`) is a Hub admin control.

## 2. Authorization

### Who acts

A Fleet has exactly one Hub owner. It is fixed when the Fleet pairs (`pairing.ts:20-23`), and the Hub reads it from the authenticated link (`HubLinkContext.owner`), never from anything the Fleet sends. Owner calls over the link act as that person, and the Hub checks every call against that owner. This is the model `people.search` already uses for the agents' `hub_people_search` tool (`rooms/service.ts:526`).

On the Fleet, the people who can reach Settings → Hub are its admins. That means an admin session, or the host's header token. Read-only and guest sessions see nothing (`settings-api.ts:110-121`). A Fleet admin acts as the Hub owner for that Fleet's own agents. This is already true for sharing: any Fleet admin can publish or withdraw. The page says so in one line under the Shared agents heading: "Changes here are made as {owner}, this Fleet's Hub owner." The owner's display name comes from `owner.view`. The Fleet may send the acting session's display label as an advisory `actor` field. It is never an identity, the Hub never grants anything because of it, and the Hub does not store it (the audit record has no free-text field). The Fleet keeps it in its own log.

### Gates and the threat each one answers

| Gate | Where | Threat it answers |
| --- | --- | --- |
| **G1. Admin session or header token** on `/api/hub/member/agents/*` | Fleet | A read-only or guest Fleet user changing who may reach the owner's agents, or reading who asked them. The same gate already protects list and withdraw. The header token reads and narrows only; it never authorizes widening on its own (G2) |
| **G2. Widening goes through one Settings pending change**: add, extend, resume, findable on, and Use the previous list. A batch of picks is one change with one Apply. The changes route accepts only a confirmed Settings replay (`isSettingsReplay` and `settingsRequestLocalAdmin`), the same rule publish has today (`settings-api.ts:1330-1333`); the header token alone gets `admin_confirmation_required`. Narrowing runs at once: remove, pause, withdraw, findable off, remove from room | Fleet | A stolen or borrowed remote session widening access. The pending change is where the owner's own Settings confirmation choices apply: an authenticator code for pages not on the AgEnD computer, or "Only this computer can authorize" (`settingsTotpState`, `fleet-manager.ts:6716`). With those choices off, Apply is one click. **Extend and Resume keep the hold**, because both widen access (in time, or back to answering) and a stolen session could use either. They cost no extra click, because they join the same batch and Apply. Narrowing can't harm anyone, so it gets no extra step (decision reduce-overdesigned-permissions) |
| **G3. Owner from the link.** The Hub builds the request context for `link.owner` and re-checks `ownerEligible` (`policy.ts:95`). Its `requireAdmin` is real, not a refusal (unlike the people-search context, `rooms/service.ts:530`): with Roles off it is the configured-administrator check sessions use (`sessions.ts:92`, after `requirePerson`); with Roles on, `core.management` already calls `management.require(ctx, "hub.admin")` with this context (`http/core.ts:54-56`). Both are tested | Hub | A Fleet claiming to act for someone else, and an owner whose directory account was disabled continuing to grant access |
| **G4. Fleet binding.** The exposure must have `fleet_id` equal to the link's Fleet and `source_kind = 'fleet'`. A grant must belong to such an exposure | Hub | Confused deputy: one Fleet's admins managing another Fleet's agents that happen to have the same owner (the two Fleets may have different admins). It also keeps personal-agent exposures out of reach |
| **G5. Revision and epoch checks** (`exposureRevision`, grant `revision`, `sharingEpoch`) as the HTTP routes do today | Hub | Lost updates: a stale Fleet page undoing a newer change made from another tab |
| **G6. AD groups stay Hub-admin only** (M-4147, `hubAdminForGroups`; D1). For group search, preview, grant, **extend** and the group entries of **Use the previous list**, the Hub checks `hub.admin` for `link.owner` (through G3's `requireAdmin`) and requires `ad-direct-guid`. `owner.view` returns `canGrantGroups` so the Fleet only offers groups when they will work. Any owner can still remove a group grant, as M-4147 promises | Hub | Granting a whole directory group is a wide blast radius. The user restricted it to Hub admins (hmsg-a920bf8b). Extending a group grant widens it in time, so it is the same act |
| **G7. Bounded search.** Search returns at most 20 rows with only display name and login, and for groups the GUID, `cn` and DN, the same three fields the Hub page gets today (`grant-search.ts:18`); never email or directory configuration. It uses the existing 30-units-per-minute bucket, keyed per owner and Fleet | Hub | Directory enumeration through a Fleet. A token holder could otherwise page the whole directory faster than the Hub page allows |
| **G8. Activity reads stay audited** (`exposure.activity-read`, plus the handler's `owner.fleet-request` row naming the Fleet) | Hub | Owner snooping on who asked is allowed, but leaves a trace the Hub admin can see, as today |
| **G9. Capability negotiation** (`owner-manage-v1`, §5) | both | An older peer receiving a frame it doesn't know drops the whole link (`socket.ts:41-49`). Neither side sends owner frames unless both agreed |
| **G10. Idempotent writes.** Every write carries a required `operationId`. The Hub records `(fleetId, operationId, op, payload digest, result)` in the same transaction as the effect and keeps it 24 hours. A retry with the same id and digest gets the recorded result, but only after the same G3, G4 and G6 checks a fresh call would pass; the same id with another digest is `conflict`. The record is scoped to the authenticated Fleet, its credential generation and the link owner, so no other Fleet, a re-paired Fleet or a new owner can replay it; an ordinary reconnect keeps the generation and replays (§5) | Hub | A timeout followed by a retry creating two grants, or extending twice |

No other gate is added. In particular, there is no per-agent owner PIN, no second confirmation for narrowing, and no Hub-side approval of Fleet requests. None of them answers a threat that G1–G10 leave open.

### Away from the Fleet's computer

The Hub page could be opened from anywhere on the company network, but a Fleet's dashboard often can't. Decision 7933bf90 (M-3278) already covers this. A verified admin reaches Settings → Hub over the Fleet's named or temporary public link, and the Settings writes accept that session.

Checked in code: the pending-change replay treats an admin session on the public link as a local admin while the link is current (`fleet-manager.ts:6463`, `localAdmin: () => record.tier === "admin" && (!exposure || exposure.isCurrent())`). The narrowing routes take an admin session on any listener (`guestSettingsCaller`). `linkNonAdmin` refuses only non-admins (`settings-api.ts:121`).

So away from the computer, the owner can do everything above over the public link. The one exception is an owner who turned on "Only this computer can authorize". For them, widening changes wait until they are back at the AgEnD computer, while narrowing (Pause sharing, Remove) still works remotely.

With no public link and away from the computer, the only remaining control is the Hub administrator's freeze. The pointer page says so in one line (`hubPointer.away`).

### Directory search through the Fleet

The Fleet never talks to the directory. It sends `owner.search` with the exposure, its revision, the kind (person, team or group) and either a query or pasted entries. The Hub runs the existing `HubGrantSearch.search` as `link.owner` (G3, G4, G6, G7) and returns the same bounded rows the Hub page returns today. A group result carries `{objectId (GUID), cn, dn}`. The grant call sends back the same subject the browser sends today, `{kind: "group", group: {realm, objectId}, dn, includeNested?}` (`catalog.ts:47`). The Hub resolves the DN through `resolvePolicyGroup` and refuses with `conflict` unless the resolved realm, GUID and DN all match what was sent (`catalog.ts:465-484`), exactly as the browser path does. So the Fleet holds a label for display, never authority.

## 3. Data: what carries over

No data moves: every table stays where it is and keeps its meaning. One behaviour changes, the way an owner stops sharing: the owner freeze goes and Share off withdraws, which settles pending questions at once instead of leaving them in place ("Freeze and Withdraw" below; leader-decided 12/5, see Decisions).

- **Grants** (`hub_grants`: subject, permissions, `starts_at`, `expires_at`, `state`, `revision`, `approved_by`) stay in place and keep applying to every question through the same evaluator. The Fleet page lists them through `owner.view`. An expired grant stays listed as expired until removed, as today.
- **Extend** updates `expires_at` and `revision` on the same row. It writes no new grant, so `grant_id`, the asker's rooms and their chat stay as they are.
- **Group grants** keep their GUID-bound subject and DN label. They stay listed and removable, even by an owner who is no longer a Hub admin, as M-4147 already promises.
- **Pauses** (`sharing_paused`, `sharing_epoch`) keep their meaning. The Fleet's Pause and Resume call the same `HubSharingService.change`, so resume re-proves `sharingPermission` as it does today.
- **Expiries** keep running; nothing resets them.
- **Owner freezes** (`frozen_through`) that already exist stay. Such a row shows the Share switch off, with "Stopped on the Hub" under it. Turning the switch on republishes with a new revision, which already lifts a freeze (`catalog.ts:185`). There is no second button.
- **Stopped ask lists** (`hub_stopped_ask_lists`) stay and back **Use the previous list**.
- **Intros, quota visibility and room discovery** stay in their tables. Room request settings stay on the Hub with their inbox.

### Freeze and Withdraw

The Fleet page has a single way to stop sharing, the Share switch, which withdraws. The owner freeze is not carried over. The two do not preserve the same things, so here is what changes:

- **Freeze** (`catalog.ts:543-554`) raises `frozen_through` and leaves the grant rows in place. Those grants are bound to the frozen revision. Lifting a freeze needs a newer revision from the Fleet (`catalog.ts:185`), and grants never apply across revisions, so a frozen agent's grants never answer again. Pending questions are not settled; they fail at authorization.
- **Withdraw** settles pending questions as "owner stopped sharing" in the same transaction (`sharing-withdrawal.ts:12-27`), revokes the grants, and keeps the stopped list for 24 hours (`sharing-retention.ts:31-42`). Use the previous list restores it only for the current Fleet generation, only its still-active, unexpired entries, and only as new grant ids (`sharing-previous-access.ts:18-27, 47-64`). Direct chats reopen for restored people (`reopenDirectRoom`).

So the continuity that is lost is small and already lost today: a freeze's grant ids never come back either. What Withdraw adds is a 24-hour window and new grant ids. The control that keeps who may ask, with the same grant ids and rooms, is **Pause sharing** (`sharing_paused`). It is on every collapsed row and is the recommended "stop for now". Rows already frozen before this change have no kept list (the restore refuses a frozen image), so they don't offer Use the previous list after sharing again. The design keeps this trade-off; its confirmation is recorded under Decisions.

## 4. Hub removal

**UI.** Remove the My agents page and its parts:
- `hub-my-agents.js`, `hub-my-agents-model.js`, `hub-my-agents-strings.js`;
- `hub-grant-picker.js`, `hub-grant-strings.js`;
- the owner half of `hub-personal-agent.js`;
- in `panel-hub.js`: `HubMine`, `HubAgentPage`, `AllowDialog`, `LegacyAllowDialog`, `readActivity`, `stateTag`, `grantSummary` (lines 1353–1540), the string registers `hubSharing`, `hubPastAccess` and `hubGrantStatus`, `TITLES.exposures`, the session-menu item "mine", the launcher pill `hub-launch-share`, and the sidebar row `row("exposures", …)` in `HubSide` (line 745);
- the matching CSS (`hub-my-agents.css`, `hub-grant-picker.css`, `hub-sharing.css`);
- the `HUB_UI_MODULES` entries (`compose.ts:97`).

String keys used only there go with them. `rowMenu` and `revokeItem` stay, because the Admin Fleet list uses them. The shipped stage words (`stageAnswered`, `stageWaiting`, `stageNot`) move to the Fleet strings.

**Routes.** Remove the browser-only owner routes:
- `/hub/v1/me/agents`, `/me/agents/refresh`, `/me/agents/:id/previous-access`;
- `/hub/v1/me/agent-sharing[/:id]`;
- `POST /hub/v1/grants`, `DELETE /hub/v1/grants/:id`, `/grants/preview`;
- `/exposures/:id/{grant-subjects/search, activity, sharing, freeze, intro, quota, room-discovery, rooms}`;
- `/hub/v1/me/personal-agent*`.

The services they call stay, because the owner frames call them. Keep:
- `GET /hub/v1/exposures` (New chat);
- the room-request inbox and its routes, including `/me/agent-request-settings`;
- the admin freeze;
- the admin personal-agent settings, until the personal runtime is gone (below).

**Sharing from the Hub page.** The Hub stops offering `agent-catalog-v1`, `exposure-request-v1` and `agent-catalog-lapse-v1` in its welcome. Those use the no-slot pattern, so an older Fleet simply stops sending catalogs, and nothing breaks. On the Fleet, the switch **Let me share agents from the Hub page**, its 24-hour Undo notices and the `exposure.request` handler are removed in the same release. The leader marks decision 2101c5b2 superseded when this ships.

**Personal agents (D2).** Creation, enrollment and the owner page are removed. At the removal release:
- every `source_kind = 'personal'` exposure is frozen, so it no longer answers;
- `/runtime/v1/enroll*` refuses with `hubPointer.personalRetired`, which points to My AI apps;
- `/runtime/v1/connect` closes the socket with the same reason;
- the admin personal-agent settings card is removed.

The rows are kept, and there is no migration step, as the user asked. The leader retires decision fc41da46 along with personal agents.

**Old URLs and the pointer page.** `/ui/hub/exposures`, with or without `?agent=…&grant=1`, keeps serving the Hub shell, and the shell shows a plain pointer page. It has a heading line (`hubPointer.moved`) and lists each connected Fleet from `GET /me/fleets`, with its name and whether it is online. A Fleet whose last connection did not negotiate `owner-manage-v1` carries `hubPointer.updateFleet` on its own line. With no connected Fleet, the page shows `hubPointer.noFleet`. The away line (`hubPointer.away`) closes the page.

The Hub records no Fleet web address (the link carries the Hub's own web origin, not the Fleet's), so the page names Fleets without linking to them. The personal-agent paths show `hubPointer.personalRetired`. `app-route.js` keeps the route mapping so the pointer renders inside the shell.

**Inbound links.**
- **Fleet side:** the "Allow someone to ask…" link (`settings-hub.js:339`) and `agent-who-can-use.js:199` open that agent's row on the same page, expanded and scrolled into view.
- **Hub side:** the Hub holds no Fleet address, so `hub-room-owner-requests.js:108` and `hub-intro-notice.js:15` can only open the pointer page, and they do. `hub-welcome.js:111-112` becomes text (§1). `hub-personal-agent.js:66,76` goes away.

**No owner notice at the removal release.** The user asked for no transition notes, and owners already share from Fleet Settings → Hub. The pointer page catches old links (leader, 12/5).

**Older Fleets still connected (D3).** An older Fleet never negotiates `owner-manage-v1`. It keeps working: its agents stay shared, every grant keeps applying, and the Share switch still withdraws. What it loses is changing who may ask until it updates. Its "Allow on Hub…" link lands on the pointer page, which marks that Fleet with `hubPointer.updateFleet`. There is no one-release Hub owner page.

**Older Hub, newer Fleet.** If the Hub doesn't offer `owner-manage-v1`, the Fleet shows today's Shared agents section unchanged, with `hubOwner.hubTooOld` under the heading.

## 5. Member protocol: `owner-manage-v1`

**Negotiation.** The Hub offers `owner-manage-v1` in its welcome. The member opts in by sending the first owner frame, the same no-slot pattern as `agent-catalog-v1` (`server.ts:243-262`). It costs no hello slot; 25 of the 32 are in use.

**Frames.** One request/result pair keeps the union small and reuses the HTTP routes' validation:
- `owner.request {op, input, operationId, actor?}`, member to Hub; `operationId` (UUID) is required for every write op and refused on reads;
- `owner.result {ok: true, value} | {ok: false, code, retryable}`, Hub to member, echoing `requestId` and `linkEpoch`.

`op` is a closed enum, and `input` is a discriminated union validated by the same zod schemas the browser routes use today:

| `op` | Input | Hub service |
| --- | --- | --- |
| `view` | `{cursor?}` | one page of exposure summaries for this Fleet and owner: id, revision, display name, state (published, paused, frozen, withdrawn), `sharingEpoch`, grant count and earliest expiry, quota and discovery flags, stopped-list presence. Plus, on every page, `canGrantGroups` and the owner's display name. No grant lists |
| `detail` | `{exposureId}` | one exposure: the summary fields plus intro text and the first page of grants |
| `grants` | `{exposureId, cursor?}` | one page of grants: id, revision, subject kind and label, display name and login for people, state, `expiresAt` |
| `search` | `{exposureId, exposureRevision, kind, q \| entries}` | `HubGrantSearch.search` |
| `grant-preview` | group subject | `catalog.previewGrant` (digest) |
| `grant` | `{exposureId, exposureRevision, subject, days, previewDigest?}` (one subject, the browser's `selectedSubject`) | `catalog.grant`, unchanged: one subject, one transaction |
| `extend` | `{grantId, revision, days}` | **new** `catalog.extendGrant`: sets `expires_at = now + days` when that is later than the current expiry (`not-longer` otherwise) and bumps `revision`. It keeps the grant id, rooms and chats. Audits `grant.extended`; group grants are G6 |
| `revoke` | `{grantId, revision}` | `catalog.revokeGrant` |
| `sharing` | `{exposureId, revision, sharingEpoch, paused}` | `HubSharingService.change` |
| `previous-access` | `{action: "view", exposureId}` or `{action: "use", exposureId, revision, digest}` | `HubPreviousAccess.view` / `.use`. The view adds `groupCount`. Use checks G6 first: for an owner who is not a Hub admin, group entries are skipped and returned as `groupsSkipped: n`; people and teams are restored. For a Hub admin, all entries are restored. (Today's browser restore has no such check; slice 4 removes that path) |
| `activity` | `{exposureId}` | `rooms.activity` (audited) |
| `intro` | `{exposureId, revision, text}` | `HubAgentIntros.save` (source `owner`) |
| `quota` | `{exposureId, revision, visible}` | `quota.setVisible` |
| `room-discovery` | `{exposureId, exposureRevision, ifRevision, findable}` | `HubRoomAgentDiscovery.setting` |
| `rooms` | `{exposureId, cursor?}` | `groupRooms.roomsForExposure`, paged: ordered by room name then id, at most 100 rooms per page, with the byte bound below; `cursor` is the last row's `(name, id)` |
| `room-remove` | `{exposureId, roomId}` | **new** `groupRooms.removeAgent`: in one write fence it reads the exposure (owner `link.owner`, `fleet_id` the link's Fleet, `source_kind = 'fleet'`) and the room's member row with `kind = 'agent'`, `subject = exposureId`, `owner_at_join = link.owner`, and deletes only that row. There is no member id input, so no person and no other agent can be removed, and a room manager's rights never apply. After the commit it does what `changeMember` does today (`rooms/service.ts:1008-1011`): `agents.sweep(roomId)` and the `member.changed` event, so open room views and pending agent deliveries update |

**Hub side.** The handler builds the `HubRequestContext` for `link.owner` with session id `member:<fleetId>` (G3), checks G4 before calling the service, and writes one `owner.fleet-request` audit row (the person, `fleetId`, `exposureId`, `reasonCode` = the op) from the same `record` callback, so it commits with the effect. The services' own audit rows (`grant.created`, `exposure.paused`, …) stay as they are. Pause and Resume change the authorization version, which reconnects every Fleet (`refreshAuthorization`); the handler runs that refresh after its `owner.result` has been sent (bounded by 1 s), so the reply isn't lost to its own reconnect. The leases are already gone in the commit, so the delay sits inside the existing in-transit lease window. Errors map to the codes the routes already use (`not-found`, `conflict`, `denied`, `unsupported`, `limited`, `unavailable`), plus `owner-ineligible` for G3 and `not-longer` for extend.

**Writes and replay (G10).** Every write service (`catalog.grant`, `extendGrant`, `revokeGrant`, `HubSharingService.change`, `HubPreviousAccess.use`, `HubAgentIntros.save`, `quota.setVisible`, `HubRoomAgentDiscovery`, `removeAgent`) takes an optional `record(db, tx, result)` callback that it runs inside its own transaction, after the effect. The owner handler passes one that inserts into a new `hub_owner_operations(fleet_id, generation, owner, operation_id, op, digest, exposure_id, result, at)` table with primary key `(fleet_id, operation_id)`. `digest` is SHA-256 over the canonical `{op, input}`. Before calling a service, the handler looks the id up:
- No row: call the service.
- A row for another `generation` or `owner` (the Fleet re-paired, or its owner changed): refuse `stale`. The stored result is never returned and the service isn't called.
- A row with another digest: `conflict`.
- A row with the same digest: first run the checks a fresh call would pass now: G3 (the owner still eligible), G4 (the exposure still this Fleet's and this owner's, `source_kind = 'fleet'`), and G6 when the op touched a group (a group grant, a group grant's extend, a previous list whose result restored groups). If they pass, return the recorded result; if not, return that refusal.

An ordinary reconnect keeps the Fleet's generation, so a retry after it replays. Rows older than 24 hours are pruned. A replay whose effect rolled back left no record, so it simply runs again.

**Batches.** The Fleet's held change is a list of up to 50 items (grant, extend, resume, findable on, use previous list). Apply sends them as separate `owner.request` writes, in order, each with its own `operationId` stored in the held change, so a retried Apply replays rather than repeats. The batch is not atomic: the services are separate and a grant is one transaction per subject. Each item succeeds or fails on its own. When any item fails, the Fleet re-reads `view` and `detail` and shows `hubOwner.partial` with the failed items' reasons, and the pending change ends; nothing is retried behind the owner's back.

**Timeouts.** The link RPC timeout is 5 s. A group grant re-resolves a GUID against the directory and can take longer, so owner frames get a 20 s bound. A write that times out is reported as "not confirmed", and the Fleet re-reads `view`. Retrying with the same `operationId` is safe (G10).

**Limits.** Every reply is byte-bounded, not just row-bounded. The Hub adds rows to a page until the next row would take the serialized `owner.result` past 192 KiB (the frame limit is 256 KiB, `protocol.ts:78`), and returns an opaque `cursor` for the rest. Row caps sit under that: 64 exposure summaries per `view` page and 100 grants per `grants` page (a grant row is at most about 1.6 KiB with a full DN label). `rooms` pages at 100 rooms, `activity` returns 20 rows, `search` 20 rows (a pasted list resolves at most 50 entries with at most 10 candidates each, about 100 KiB). The cursor is the last row's sort key, signed with nothing and trusted for nothing: the next page re-runs G3 and G4.

**Fleet side.** New member API under the existing Settings path:
- `GET /api/hub/member/agents?cursor=` and `GET /api/hub/member/agents/:exposureId`, plus `GET …/:exposureId/grants?cursor=`. The Fleet forwards `cursor` to the Hub unchanged and returns the Hub's next `cursor`; it never builds or reads one;
- `POST …/search`;
- `POST /api/hub/member/agents/changes`: the batch (grants, extends, resume, findable on, use previous list) as one held change (G2), accepted only as a confirmed Settings replay;
- `DELETE …/grants/:grantId`;
- `POST …/pause`;
- `GET …/activity`;
- `PUT …/intro` and `PUT …/quota`, which run at once (they change only what askers see about the owner's own agent, and reach nobody new);
- `PUT …/room-discovery`, off only (on goes in the batch);
- `GET …/rooms?cursor=` (paged the same way) and `DELETE …/rooms/:roomId` (the agent leaves that room, `room-remove`).

All of these are G1, with `Idempotency-Key` on writes, mapped onto `operationId`. The Fleet caches nothing beyond the open page.

## 6. UX (for Lumen)

### Layout

The Shared agents section keeps its per-agent Share switch. Under the heading are the "made as" line (`hubOwner.madeAs`), `hubOwner.pauseNote` (shown once here, not on each row), and, when the Hub is too old, `hubOwner.hubTooOld`.

**Collapsed row.** It has these parts:
- the Share switch and the name (with the ClassicBot tag where it applies);
- a summary line (`hubOwner.summary`), or a state: `hubOwner.nobodyYet`, `hubOwner.paused`, `hubOwner.stoppedOnHub`, or `hubOwner.unreachable`;
- **Pause sharing** / **Resume sharing**. What Pause keeps is explained once under the heading (`hubOwner.pauseNote`).

Only one row is open at a time. Opening a row from a link ("Allow someone to ask…" or `agent-who-can-use`) expands that row and scrolls it into view.

**Expanded row.** Sections in order:
1. **Who may ask**: a list with a kind icon, the name, and "Valid until {date}" or "Expired". Each entry has **Extend** (duration chips, the new end date shown, and `hubOwner.extendNote`) and **Remove**. Below the list is **Allow someone to ask**: kind tabs (People, Teams, and AD groups when allowed), search, paste-many, and duration chips with 7 days preselected.
2. **Recent questions**: the last 20, as name · time · stage (Answered / Waiting / Not answered).
3. **Intro**.
4. **Settings**: show usage level, people can add it to rooms.
5. **Rooms**: each room with **Remove from room** (confirm).

**Long lists.** The Shared agents list, Who may ask and Rooms each end with **Show more** (`hubOwner.more`, the shipped Fleet wording) when the Hub returned a cursor. It loads the next page below the rows already shown, so the owner can reach and remove the agent from every room.

**After sharing.** A row that was just shared and has no grants shows `hubOwner.nobodyYet`. Once Share is applied, it opens straight to Allow someone to ask.

**One Apply.** Picks, extends, a resume and findable-on gather in one pending change. The bar reads as a sentence of what Apply will do, built from the parts (`hubOwner.pending.*`), for example "Allow 3 people to ask Reviewer for 30 days · Extend 1 person's access · Resume sharing". Narrowing actions run at once and show their own confirm where they end access. Items apply one by one; if any fails, the row reloads with `hubOwner.partial` (§5 Batches). Use the previous list shows `hubOwner.previousGroupsNeedAdmin` beside it when the owner can't add the list's AD groups.

**Loading and failure.**
- While `owner.view` loads, the expanded row shows `hubOwner.loading`.
- If the Hub can't be reached, the row keeps the Share switch, shows `hubOwner.unreachable` in place of the summary, and disables owner actions until the link is back.
- A G5 conflict shows `hubOwner.changedElsewhere` and reloads the row.
- A timeout shows `hubOwner.notConfirmed` and reloads the row.
- Some batch items failed: `hubOwner.partial`, with each failed item's reason.

### Strings (drafts)

Copy follows rule 7093bf80 and the Hub terms: zh-TW 房間 (not 聊天室), 分享 (not 共享), and 聊天 for chatting with an Agent.

| Key | en | zh-TW |
| --- | --- | --- |
| `hubOwner.madeAs` | Changes here are made as {owner}, this Fleet's Hub owner. | 在這裡所做的變更，都會以這台 Fleet 的 Hub 擁有者 {owner} 的名義進行。 |
| `hubOwner.whoMayAsk` | Who may ask | 誰可以提問 |
| `hubOwner.allow` | Allow someone to ask (shipped `allowOnHub`, without the ellipsis inside the row) | 允許他人提問 |
| `hubOwner.kindPeople` | People | 人員 |
| `hubOwner.kindTeams` | Teams | 團隊 |
| `hubOwner.kindGroups` | AD groups | AD 群組 |
| `hubOwner.groupsAdminOnly` | Only a Hub admin can add an AD group. Add people or a team instead. | 只有 Hub 管理員可以新增 AD 群組。請改為新增人員或團隊。 |
| `hubOwner.groupExtendAdminOnly` | Only a Hub admin can extend an AD group's access. You can remove it. | 只有 Hub 管理員可以延長 AD 群組的提問權限。你可以移除它。 |
| `hubOwner.days` | {n} days (1 day) | {n} 天 |
| `hubOwner.until` | Valid until {date} | 有效到 {date} |
| `hubOwner.expired` | Expired | 已過期 |
| `hubOwner.extend` | Extend | 延長 |
| `hubOwner.extendNote` | Their chat stays open. Access now ends on {date}. | 對方的聊天會保持開啟，提問權限改為到 {date} 結束。 |
| `hubOwner.notLonger` | That date isn't later than the current one. Choose a longer time. | 這個日期沒有比目前的更晚，請選擇更長的期間。 |
| `hubOwner.remove` | Remove | 移除 |
| `hubOwner.removeAsk` | Remove {name}? Their access to this agent ends now, and their chat with it closes. | 要移除 {name} 嗎？對方向這個 Agent 提問的權限會立即結束，與它的聊天也會關閉。 |
| `hubOwner.pause` | Pause sharing | 暫停分享 |
| `hubOwner.resume` | Resume sharing | 繼續分享 |
| `hubOwner.pauseNote` | Pause keeps who may ask. Turning Share off stops sharing the agent on the Hub; when you share it again, you can reuse the previous list. | 暫停會保留可提問的人。關閉「分享」會停止在 Hub 上分享這個 Agent；再次分享時可以用回先前的名單。 |
| `hubOwner.paused` | Paused | 已暫停 |
| `hubOwner.stoppedOnHub` | Stopped on the Hub | 已在 Hub 上停止 |
| `hubOwner.nobodyYet` | Shared · nobody may ask yet | 已分享 · 還沒有人可以提問 |
| `hubOwner.previousList` | Use the previous list | 使用先前的名單 |
| `hubOwner.recent` | Recent questions | 最近的提問 |
| `hubOwner.recentNone` | No questions yet. | 還沒有人提問。 |
| stage words | shipped `stageAnswered` / `stageWaiting` / `stageNot`: Answered / Waiting / Not answered | 已回答 / 等待中 / 未回答 |
| `hubOwner.intro` | Intro | 簡介 |
| `hubOwner.showUsage` | Show usage level to askers | 讓提問者看到用量等級 |
| `hubOwner.findable` | People can add it to rooms | 其他人可以把它加入房間 |
| `hubOwner.rooms` | Rooms | 房間 |
| `hubOwner.removeFromRoom` | Remove from room | 從房間移除 |
| `hubOwner.removeFromRoomAsk` | Remove {agent} from {room}? People in that room can't ask it there anymore. | 要把 {agent} 從「{room}」移除嗎？那個房間的成員將無法再在那裡向它提問。 |
| `hubOwner.summary` | Non-zero parts only, joined with " · "; singular for 1: "1 person" / "{n} people", "1 team" / "{n} teams", "1 group" / "{n} groups" | 只列出不為零的項目，以「 · 」連接：{n} 位人員、{n} 個團隊、{n} 個群組 |
| `hubOwner.pending.allow` | Allow {who} to ask {agent} for {days} | 允許{who}向 {agent} 提問 {days} |
| `hubOwner.pending.extend` | Extend {n} person's access / Extend {n} people's access | 延長 {n} 項提問權限 |
| `hubOwner.pending.resume` | Resume sharing {agent} | 繼續分享 {agent} |
| `hubOwner.pending.findable` | Let people add {agent} to rooms | 讓其他人可以把 {agent} 加入房間 |
| `hubOwner.more` | Show more (as shipped in the Fleet UI) | 顯示更多 |
| `hubOwner.pending.previous` | Use the previous list for {agent} | 為 {agent} 用回先前的名單 |
| `hubOwner.previousGroupsNeedAdmin` | one: The people and teams are back on the list. 1 AD group on it needs a Hub administrator to add. / other: The people and teams are back on the list. {n} AD groups on it need a Hub administrator to add. | 先前名單中的人員和團隊已用回；其中 {n} 個 AD 群組要由 Hub 管理員加入。 |
| `hubOwner.partial` | Part of this change applied. The list shows what is in place now; apply the rest again. | 這次的變更只套用了一部分。清單顯示目前實際的狀態，其餘的請再套用一次。 |
| `hubOwner.loading` | Loading from the Hub… | 正在從 Hub 載入… |
| `hubOwner.unreachable` | Can't reach the Hub right now. Sharing stays as it was; changes are available when the Hub is back. | 目前無法連線到 Hub。分享狀態維持不變，Hub 恢復後即可變更。 |
| `hubOwner.ownerIneligible` | The Hub no longer lets {owner} manage sharing. Ask your Hub administrator. | Hub 已不再允許 {owner} 管理分享，請洽 Hub 管理員。 |
| `hubOwner.changedElsewhere` | This changed elsewhere. Showing the latest. | 這項設定已在其他地方變更，目前顯示最新狀態。 |
| `hubOwner.searchLimited` | Too many searches in a minute. Try again shortly. | 一分鐘內搜尋太多次，請稍後再試。 |
| `hubOwner.notConfirmed` | Showing the Hub's latest state. Check that your change is in it. | 目前顯示 Hub 的最新狀態，請確認你的變更已在其中。 |
| `hubOwner.hubTooOld` | Ask your Hub administrator to update the Hub to manage who may ask here. | 請 Hub 管理員更新 Hub，才能在這裡管理誰可以提問。 |
| `hubPointer.moved` | Shared agents are managed in the Fleet that runs them: open that Fleet's Settings → Hub. | 分享的 Agent 改在執行它的 Fleet 上管理：請開啟那台 Fleet 的「設定 → Hub」。 |
| `hubPointer.online` / `offline` | Online / Offline | 在線 / 離線 |
| `hubPointer.updateFleet` | Update AgEnD on that Fleet to manage who may ask. | 請更新那台 Fleet 的 AgEnD，才能管理誰可以提問。 |
| `hubPointer.noFleet` | You have no Fleet connected to this Hub. Share an agent by connecting a Fleet from its Settings → Hub. | 你目前沒有連接到這個 Hub 的 Fleet。請在 Fleet 的「設定 → Hub」連接後再分享 Agent。 |
| `hubPointer.away` | Away from your Fleet? A verified admin can open its Settings → Hub through the Fleet's public link. Otherwise, a Hub administrator can stop an agent from answering. | 不在 Fleet 旁邊嗎？已驗證的管理員可以透過 Fleet 的公開連結開啟「設定 → Hub」；否則可請 Hub 管理員讓 Agent 停止回答。 |
| `hubPointer.personalRetired` | Personal agents are replaced by My AI apps: connect your own Claude Code or Codex there. | 個人 Agent 已由「我的 AI App」取代：請在那裡連接你自己的 Claude Code 或 Codex。 |
| `hubWelcome.shareHow` | Share an agent from your Fleet: Settings → Hub. | 要分享 Agent，請到你的 Fleet：「設定 → Hub」。 |

## 7. PR slices

| # | Slice | Depends on | Formal review | Captures |
| --- | --- | --- | --- | --- |
| 1 | Protocol `owner-manage-v1`; the Hub `owner.request` handler (G3–G10) over the existing services; new `catalog.extendGrant`, `groupRooms.removeAgent` and the `hub_owner_operations` replay table with each write service's `record` callback; tests: wrong Fleet, personal exposure, stale revision, group without admin (grant, extend, previous-list group entries skipped), the linked owner's `requireAdmin` with Roles off and on, disabled owner, older-member negotiation, replayed `operationId` (same digest replays, other digest conflicts, another Fleet can't replay), a stored result refused after a generation or owner change and re-checked against G3/G4/G6 before it is returned, room removal limited to this Fleet's agent row with its sweep and `member.changed`, `rooms` paging past 100 rooms, `view`/`grants` pages staying under 192 KiB at 64 exposures × 200 grants, extend keeps rooms open | — | Fable (authorization) | none (server only) |
| 2 | Fleet member client and `/api/hub/member/agents/*` (G1, G2 batch, idempotency), plus tests with a fake Hub: a public-link admin session applying a batch, the header token refused on the changes route, a partly failing batch, and a retried Apply replaying its stored operation ids | 1 | Fable | none |
| 3 | Fleet Settings → Hub per-agent management UI and strings (en/zh-TW), hidden while the Hub lacks `owner-manage-v1` | 2 | Prism (parity) + Lumen (UX) | Desk and phone, light and dark, en and zh-TW, covering: collapsed list; just shared with nobody allowed; expanded row; add form with groups allowed and refused; the batch pending bar; Extend with its note; an expired grant; paused with the pause note; stopped on the Hub; recent questions empty and filled; the Hub unreachable; a Fleet admin who is not the owner (the made-as line); Show more on a long Who may ask list and a long Rooms list; arriving from "Allow someone to ask…" on an agent far down the list; a phone with several agents and one row open; the Remove and Remove from room confirms; the older-Hub line |
| 4 | Hub removal: My agents row, page and routes; grant picker; Hub-page sharing (stop offering its capabilities, plus the Fleet switch, Undo and handler); personal-agent creation and the D2 freeze; pointer page; welcome text; inbound links re-pointed; tests removed or replaced | 3, same release | Fable + Prism | The Hub sidebar without the row; the pointer page with Fleets online and offline, with an older Fleet, and with none; the room-request list with its new link target; the Hub welcome page for a person with no agent; New chat still listing shared agents; the personal-agent retirement line |
| 5 | Docs: the Hub skill's owner sections (`SKILL.md` 394–470 and 912–960), the web-dashboard skill, website docs, changelog fragments (copy PASS) | 3, 4 | the leader (copy) | — |

Slices 3 and 4 ship in the same release, so there is never a release in which neither the Hub nor the Fleet can change who may ask.

## Decisions (leader, 12/5)

On #4856 @3fb3ae665:
- **D1.** Keep M-4147: AD groups stay Hub-admin only (the user's 12/4 decision). G6 stands as written, and extending a group grant falls under it.
- **D2.** Freeze and refuse existing personal agents at the removal release, with `hubPointer.personalRetired` pointing to My AI apps.
- **D3.** Older Fleets lose changes to who may ask until they update. There is no one-release Hub owner page.
- The leader marks 2101c5b2 (Hub-page sharing) superseded when slice 4 ships, and retires fc41da46 (Windows Runtime install) along with personal agents.

On Lumen's review (comment 7440567767), @9c20398e:
- Extend is a real expiry update that keeps the chat open, with the duration chips.
- Pause sharing sits on the collapsed row with the pause note.
- There is one control for a stopped row: the Share switch.
- A shared agent with nobody allowed yet has its own state, and the add form uses the shipped label "Allow someone to ask".
- One Apply covers a batch, and the bar says what it will do. G2 keeps Extend and Resume, with the threat named above.
- Every state listed by Lumen has an en and a zh string, and `hubTooOld` names the Hub administrator.
- A "made as" line names whose name changes are made under.
- ClassicBot rooms follow the same path. The room-request inbox stays on the Hub. The no-agent guidance moves to the welcome page.
- Lumen's limits on Hub-side links stand as stated.
- Away-from-computer access goes through the public link (7933bf90), checked above.
- No owner notice at the removal release.
- Lumen's UX PASS string points (comment 7440638873): pauseNote reworded so it matches the previous list kept in §3 and shown once under the heading; pending.extend says what is extended; zh 那台 Fleet and 那個房間.

### Leader-decided 12/5 (Prism's review)

- The owner freeze goes. Share off withdraws and keeps the list 24 hours for Use the previous list; Pause is the keep-everyone control. Rows frozen before the change have no kept list, which is fine (§3 "Freeze and Withdraw").
- Use the previous list joins the held batch with one Apply. The header token reads and narrows only.
- AD groups on a previous list are skipped for an owner who isn't a Hub admin, and the page says how many.
- A batch applies item by item; when an item fails the row reloads and nothing retries silently.
- Strings `pending.previous`, `previousGroupsNeedAdmin` (one/other) and `partial` as in the table (rule 7093bf80).
