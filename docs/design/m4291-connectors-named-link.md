# AgEnD connectors over the fixed (named) public link (M-4291)

Status: decided and built in this PR. The leader first chose B, then A with a security Notice (2026-12-09, after Fable's early look).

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

### 3. Changes keep the held-change confirmation (A), with a security Notice for stdio commands
- Every connector change over the fixed link is a held change, as locally. The confirmation layer proposes it only for the
  verified admin (`connectorsOverLink`, checked before anything is held). It is confirmed as any Settings change is (the
  11-09 rule, #3486 / AGEND-122): the verified admin's own Apply now, their authenticator code when their own switch is on,
  "Only this computer can authorize", or the General/DM card.
- A save that adds or changes a stdio command (`ConnectorPlan.stdioCommand`) is recorded on the held change. That covers:
  - a new stdio server;
  - any change to a saved one except its display name (command, arguments, environment …), compared canonically;
  - a server changed from a web address to a command;
  - any key value typed or brought in.
  Confirmed off the AgEnD computer, it posts the never-silent security Notice (below).
- Why not B (the card only): Fable's early look showed it doesn't stop its threat. A stolen verified session can already ask General or any agent to run the same command, because the agents run shell as the Fleet's account. The Notice makes such a change visible to the owner instead.

### 3b. Fable's early look (added to this PR)
- **Never silent:** a stdio command change confirmed off the AgEnD computer posts the never-silent Notice. That covers Apply now over the link or from a LAN page, and a code confirmation. The Notice goes through `postSettingsRemoteNotice`, kind `command` ("runs a command on the AgEnD computer"), on a web-only fleet too. The held change records `stdioCommand` wherever it was proposed, and its summary names the command line, the plain environment and the key names.
- **One test per server at a time:** Test starts the saved command, so a second Test while one runs answers `409 test_running`.
- **The card's authority:** the replay is the server's own request with no link context, so a General card confirming a change proposed over the link still applies after the asker's role has lapsed. Apply now keeps asking `current()` at execution.

### 4. The tab
- `settings-agend-connectors.js` no longer decides from `dataset.publicLink` alone. It asks `GET /api/settings/connectors`.
- On `403 connectors_local_only`, or on a `404` over a link, it shows the #4950 line as today: no buttons and no error.
- On `200` it shows the full tab. A change answers `pending_confirmation`, and the page shows the pending-change notice it already uses for other Settings changes.
- New strings: the Notice kind `settings_confirm.remote_kind_command` and the tab's `err_test_running`.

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
- Import reveal shows a plaintext value from another AI tool's MCP config, read from the host's home and every agent workspace (`findImportableConnectors`). Those are third-party credentials AgEnD never stored, so 7933bf90's secrets view is not their basis. The basis (Fable's early look) is that a verified admin over the fixed link can already reach the host through the agents, which run shell as the same account. Reveal stays one position at a time and bound to the session that asked.
- `/api/settings/connector` (the agent's connector, singular), already on the link.
