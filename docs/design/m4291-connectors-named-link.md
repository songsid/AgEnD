# AgEnD connectors over the fixed (named) public link (M-4291)

Status: decided (the leader chose B on 2026-12-09) and built in this PR.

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

### 3. Changes keep the held-change confirmation; a stdio command over the link waits for the General/DM card (B)
- Every connector change over the fixed link is a held change, as locally. The confirmation layer proposes it only for the
  verified admin (`connectorsOverLink`, checked before anything is held).
- **The leader's B.** A save that adds or changes a stdio command (`ConnectorPlan.stdioCommand`) is marked. That covers:
  - a new stdio server;
  - any change to a saved one except its display name (command, arguments, environment …), compared canonically;
  - a server changed from a web address to a command;
  - any key value typed or brought in.
  Proposed over the link, the held change carries `hostOrCardOnly`. While it is set, no browser off the AgEnD computer confirms it:
  - `settingsSelfConfirmation` offers no Apply now;
  - `settingsCodeSession` and `settingsTotpState` offer no authenticator code.
  It is confirmed on the General/DM card, or in the browser on the AgEnD computer. The page shows the existing line "To apply it, press Confirm on the card in General on …".
- The threat it answers: a stolen verified session on the fixed link could otherwise run any command it likes as the Fleet's account. A stdio command is arbitrary code, unlike a vetted CLI package.
- HTTP servers, renaming, the agents choice, removal and the tools review follow A: they are confirmed as other Fleet changes over the link are.
- #3352 F1's rule (Hub-outward changes never confirmed by the asker's own browser) is only a comment in `settings-effect.ts` today: AGEND-122 made those changes "confirmed as any change is", and `opensLink` only picks the Notice. So `hostOrCardOnly` is the one field this adds to the held change. No other mechanism is new: the card, the store and the replay are the existing ones.

### 4. The tab
- `settings-agend-connectors.js` no longer decides from `dataset.publicLink` alone. It asks `GET /api/settings/connectors`.
- On `403 connectors_local_only`, or on a `404` over a link, it shows the #4950 line as today: no buttons and no error.
- On `200` it shows the full tab. A change answers `pending_confirmation`, and the page shows the pending-change notice it already uses for other Settings changes.
- No new strings: a marked change's page shows the existing "press Confirm on the card in General" line.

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

## Not changed
- The temporary link, guests, and read sessions.
- Import reveal (a plaintext value from a local MCP config) is a read for a verified admin over the fixed link, like the secrets view under 7933bf90.
- `/api/settings/connector` (the agent's connector, singular), already on the link.
