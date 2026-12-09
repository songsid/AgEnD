# AgEnD connectors over the fixed (named) public link (M-4291)

Status: design for review. The build follows in this PR after review.

## Today

- `/api/settings/connectors*` is not in the public link's route list (`isPublicWebRoute`, `src/public-web-gateway.ts`). The gateway refuses it before `settings-api.ts` runs, on both the fixed link and the temporary trycloudflare link. #4946 recorded this as "this computer only" in `tests/link-parity-audit-m3680.test.ts`, because a stdio connector is a command run as the Fleet's account.
- Settings → AgEnD connectors shows the #4950 line over any link ("AgEnD connectors can be viewed and changed only on the AgEnD computer's own dashboard."). It decides this from `document.body.dataset.publicLink` and makes no request.
- The handler already has these checks:
  - A request over a link from anyone but an admin-tier session gets `403 admin_required` (`linkNonAdmin`).
  - Every change is a held change (`settings-effect.ts`, `isConnectorMutation`). That means adding, editing, enabling or disabling a server, changing its agents, a tools review, or removing a server. A change runs only as a confirmed replay (`isSettingsReplay`), with `authority: { primaryGeneral: true }`, the same as a CLI install or a clock sync.

## Change

### 1. Gateway: the fixed link only
- Add the connectors routes to the link's settings manifest as an exact method and path list:
  - `GET /api/settings/connectors`
  - `GET /api/settings/connectors/import`
  - `POST /api/settings/connectors/stage`
  - `POST /api/settings/connectors/import/preview`
  - `POST /api/settings/connectors/import/reveal`
  - `POST /api/settings/connectors/servers/<id>/test`
  - The mutation paths `isConnectorMutation` already names.
- In `createPublicWebGateway`, these paths are answered `404` unless the request came in on the fixed link (`named`), as `/ui/events` already is. The temporary link stays as it is today.

### 2. Handler: a verified admin only
- Over the gateway, the connectors block admits the request only when:
  - it came in on the fixed link (`gatewayRequestContext(req).named`), and
  - the session's settings role is ok (`evaluateSettingsRole` through FleetManager's `settingsRole`). That means: an admin-tier session on the current token epoch, web authority enabled, the fixed-link option on, an account that is an admin of its connection or the web-only owner, and not "Only this computer can authorize".
- This is checked through a new context callback, `connectorsOverLink(req): boolean`, asked again after reading a request body, as other link-admin checks are (`permitWebContinuation`).
- Anyone else over a link gets `403 connectors_local_only`: an unverified or read-only session, a temporary-link request that somehow reached the handler, or a session whose role lapsed. A guest never reaches Settings.
- Locally nothing changes.

### 3. Changes keep the existing held-change confirmation
- A connector change over the fixed link is the same held change as locally, and it is confirmed by the existing paths. No new mechanism.
- **Decision needed: see "Open question" below.**

### 4. The tab
- `settings-agend-connectors.js` no longer decides from `dataset.publicLink` alone. It asks `GET /api/settings/connectors`.
- On `403 connectors_local_only`, or on a `404` over a link, it shows the #4950 line as today: no buttons and no error.
- On `200` it shows the full tab. A change answers `pending_confirmation`, and the page shows the pending-change notice it already uses for other Settings changes.
- No new strings are planned. If the open question goes to B, one line may be needed ("Confirm this in General or your DM"); it would come to the leader.

### 5. Audit and tests
- Link-parity audit: the connectors entries change from "this computer only" to "fixed link, verified admin; the temporary link refuses".
- Tests:
  - Gateway: named versus temporary for each route (passed versus 404).
  - Handler:
    - verified admin → 200;
    - admin-tier but role not ok (fixed-link option off, "Only this computer", token rotated) → 403 `connectors_local_only`;
    - read session → 403;
    - guest refused.
  - A mutation over the link without replay → 403 `admin_confirmation_required`. With a held change → `pending_confirmation`.
  - UI: the line on 403 and 404, the full tab on 200.

## Open question for the leader: who confirms a stdio change made over the link

Today a held change is confirmed at once when the asker's own session passes `settingsSelfConfirmation` ("Apply now", #2170 / AGEND-122). Over the fixed link that is already true for a verified admin's CLI install and other host-level changes (decision 7933bf90). The exceptions:
- an admin whose own "ask for my code" switch is on, who gives their authenticator code;
- "Only this computer can authorize", which waits for the General/DM card or the host.

- **A (recommended; no new mechanism):** connector changes over the fixed link follow exactly that rule, like a CLI install over the link. General is told of a change confirmed from the web where a chat card could have been posted (the existing notice).
- **B (stricter):** an *added or changed stdio command* over the link is never confirmed by the asker's own browser. It always waits for the primary General's card (or DM), or the host. This is the rule `settings-effect.ts` describes for Hub-outward changes (#3352 F1). It needs one flag on that held change (e.g. `selfConfirm: "local-only"`), honoured in `settingsSelfConfirmation` when the request is a gateway one. HTTP servers and enable, disable, remove and agents changes stay as in A.

The card's wording ("General / DM card") reads as B. A matches "reuse the existing mechanism". I'll build whichever is chosen.

## Not changed
- The temporary link, guests, and read sessions.
- Import reveal (a plaintext value from a local MCP config) is a read for a verified admin over the fixed link, like the secrets view under 7933bf90.
- `/api/settings/connector` (the agent's connector, singular), already on the link.
