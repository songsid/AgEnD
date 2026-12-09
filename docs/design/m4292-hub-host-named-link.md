# M-4292: Settings → Hub host surfaces over the fixed public link, for a verified admin

Status: approved by the leader (2026-12-09) and built in this PR.

## What the user asked for
Settings → Hub should be fully adjustable over the fixed domain (user, 12/9). Today these are the host owner's surfaces and
stay on the AgEnD computer (M-3278 in the link-parity audit):

| Card | Routes (`/api/settings/hub/…`) | Secrets typed in it |
|---|---|---|
| Set up a Hub | `setup`, `/prepare`, `/test`, `/commit`, `/cancel`, `/ca/inspect`, `/ca/fetch` | directory bind password, browser certificate private key |
| Directory | `directory`, `/prepare`, `/test`, `/save`, `/cancel`, `/ca/inspect`, `/ca/fetch` | bind password (`/prepare`); `/save`'s sign-in password is a proof, never stored |
| Hub address | `web-address`, `/prepare`, `/commit` | an imported certificate's private key (`mode: "import"`) |
| Fleet connection address | `member-address`, `/prepare`, `/commit` | none (AgEnD makes the key) |
| Directory security notices | `security-notices/directory…` | none |

"Run this Hub", previews, retention, membership and the browser certificate are already served to the link's admin
(M-3278, `isPublicPrivilegedSettingsRoute`). Their cards are hidden today only because the Hub tab mounts them under
the host marker. This change makes them show.

## Who gets them: the same rule as M-4291
- **Gateway.** An exact list of methods and paths, `isPublicHubHostRoute`, is served on the fixed (named) link only. The
  temporary link answers 404 before anything is dispatched, as for connectors. The matcher captures suffixes without
  their slash, so the #5010 firewall pin sees no new top-level segments: these all sit under `api`.
- **The host-owner gate.** `hubSetupSession(req)` today admits only `hostSessionHere`: the host's own admin session on
  loopback, never the gateway. It gains a second source, the link's verified admin:
  - the fixed link (`gatewayRequestContext(req).named === true`);
  - `settingsRole(req).ok`, the same verified-admin evaluation as `connectorsOverLink` (admin tier, current token
    epoch, web authority on, the link option on, an admin account or the web-only owner);
  - the session's own authorization (`authorizeSession`): on the gateway the `Origin` must be the fixed link's own, and a
    write must carry its CSRF proof, as for every other route.

  It returns the same `HubInitHostOwner` shape: `ownerKey` is the session record and `current()` re-asks all three. Every
  handler already re-asks `current()` before the body, after it, after the control's work and before answering, so a
  role that lapses mid-request is refused there.
- **The markers.** `web-api.ts` emits `data-hub-setup`, `-directory-settings`, `-directory-notices`, `-web-address` and
  `-member-address` for that same link admin. They are not emitted for the temporary link, an unverified session or a
  guest.
- **Refused, unchanged.** The temporary link, an unverified or read session, and a guest stay refused, and the tab shows
  the existing local-only line.

## Secrets typed over the link: Apply now plus a never-silent security Notice (A, as in M-4291)
- These surfaces are not held changes. Each is the owner's own `prepare` and `commit` (or the setup's confirmation).
  Under the 11-09 rule, a verified admin's own commit is their Apply now, so no card wait is added.
- When a commit made over the link carries a typed secret, it posts the never-silent security Notice through
  `postFleetSecurityNotice`. The same goes for any commit made off the AgEnD computer. This covers a web-only fleet too.
  The Notice is posted only once the commit has succeeded, and it names:
  - the card;
  - what changed, never the value: "bind password" or "certificate private key";
  - who changed it and the outcome.

  It reuses `settings_confirm.remote_notice` with the existing kind `secret` ("changes a secret"). The summary lines are
  new strings, listed below.
- `/save`'s sign-in password only proves the admin can still sign in to the directory. It is checked and dropped, never
  stored, so it posts no Notice.

## The leader's decisions
1. **Address changes over the link post the Notice too,** with the existing kind `link` ("opens a public link"). The line
   names the new address: "Hub address: changed to …" or "Fleet connection address: changed to …".
2. **The directory CA fetch is served over the link as is:** it has the same reach the admin already has through the agents.

## Built
- `HubLinkNoticeBook` (`src/hub/link-host-notice.ts`) remembers a prepare made over the link by session and reference. It
  posts once, after that session's successful commit, and forgets a cancel or a restored save.
- An owner made by the link gate carries `overLink: { who }`. The page markers over a gateway need it too.

## Tests
- Gateway: every route on the fixed link with its method only; the temporary host gets 404 before dispatch; the
  firewall pin is unchanged.
- `hubSetupSession`: the link admin is admitted; the temporary link, a role that says no, a read session, a guest and a
  cross-origin POST are refused; `current()` turns false when the role lapses.
- Each handler: a role that lapses during the body, or during the control's work, gives 403.
- Markers: emitted for the link admin only.
- Notice: a commit carrying a secret over the link posts once, after success, naming the field and never the value; a
  failed commit posts nothing; the host's own page posts nothing.
- UI: the cards mount over the fixed link; the temporary link keeps the local-only line.
- Link-parity audit: the five M-3278 lines are removed.
- Mutations of each guard, as in #5020.

## Strings (to the leader)
- Notice summary lines (EN / zh-TW):
  - "Hub directory: its service account password was changed." / 「Hub 目錄：服務帳號密碼已變更。」
  - "Hub setup: the directory's service account password was set." / 「Hub 設定：已設定目錄的服務帳號密碼。」
  - "Hub setup: a browser certificate and its private key were imported." / 「Hub 設定：已匯入瀏覽器憑證與私鑰。」
  - "Hub address: a certificate and its private key were imported." / 「Hub 位址：已匯入憑證與私鑰。」
  - "Hub address: changed to {0}." / 「Hub 位址：已改為 {0}。」
  - "Fleet connection address: changed to {0}." / 「Fleet 連接位址：已改為 {0}。」
- The tab needs no new line: the cards are the existing ones.

## Not changed
- What each card does, its checks and its Hub-side decisions (`withWebAddressDecision` and the others).
- Hub listener routes and Hub sessions: this is the Fleet's Settings only.
- The temporary link.
