# Hub: also accept other browser addresses (M-4300)

**Changed since (#6110):** Settings now has two lists, internal and external addresses, and the writer's op is `web-addresses` (journal v6). `hub.webAliases` holds the external ones, each with a switch for the device gate. An internal address is accepted for pages and sign-in the same way. See [hub-device-gate.md](hub-device-gate.md). Sections 5 and 8 describe the older single list.

## 1. Why

A Hub's browser pages and sign-in accept exactly one address, `hub.webOrigin`.

The case that prompted this (12/10, names changed):
- The Hub's address is the internal `https://hub.corp.example.com`, and it stays the live internal address.
- The owner added a separate Cloudflare route, `https://hub.example.org`, to the same Hub.

What happens on the Cloudflare address today:
1. The page loads.
2. Signing in sends `POST /hub/v1/session` with `Origin: https://hub.example.org`.
3. `HubSessions.sameOrigin` (src/hub/sessions.ts:217) requires `Origin === hub.webOrigin` and refuses with `HttpError(403, "cross-site")`. The Hub host's log shows exactly this: `route: "/hub/v1/session"`, `cause: "HttpError:cross-site"`.
4. The page shows the zh-TW wrong-password text, because panel-hub.js maps every code except backpressure and unavailable to the wrong-password text. The password is never checked.

**Changing the Hub address** to the Cloudflare host would break the internal address the same way. So the Hub needs to accept both.

## 2. Decision

`hub.webAliases`: up to 4 extra HTTPS origins (5 addresses in all) that the Hub accepts for its browser pages and sign-in, set by the Hub host's owner. The Hub address (`webOrigin`) and the Fleet connection address (`memberOrigin`) are unchanged.

| | Hub address (primary) | Also-accepted address |
|---|---|---|
| Pages, sign-in, cookies, CSRF | yes | yes |
| Links the Hub makes (invitations, organization link, Fleets' "open Hub", MCP file links) | yes | no (they keep naming the primary) |
| Hub MCP (OAuth issuer and resource) | yes | no (an MCP client is added with the primary address) |
| Fleet connections | member address, unchanged | unchanged |

## 3. What changes

1. **Same-origin check.** `sameOrigin` accepts `Origin` equal to `webOrigin` or to one of `webAliases`. The `Sec-Fetch-Site` rule is unchanged. This is the only security check that changes.
2. **Sessions remember their address.** A sign-in at an alias records that address on the session (`hub_session_origins`). Every session lookup refuses a session whose address is no longer the Hub address or a listed alias, so removing an alias ends its sessions at once (reads carry no `Origin` to check). A rotated administrator session keeps its predecessor's address. A session signed in at the Hub address has no row.
3. **Cookies.** No change. The session cookie is `__Host-agend_hub_<hubId>` (Secure, Path=/, no Domain), so each address has its own cookie, and a sign-in on one address doesn't sign you in on the other. CSRF tokens belong to the session, so they're per address too.
4. **Pages.** No change. The web listener answers whatever Host it's given. It builds URLs from `webOrigin` and never from Host or `X-Forwarded-*`. The Hub reads no `X-Forwarded-*` header anywhere.
5. **HTML previews.** The preview frame's allowed parents (`previewFrameResponse(…, [dashboardOrigin])`) become the primary plus the aliases, so a preview opened from an alias page still shows.
6. **The refusal says why.**
   - The 403's body gains the address the Hub accepts: `{ code: "cross-site", webOrigin }`. Nothing new leaks: any unauthenticated request already gets it, on every address the listener answers (`POST /mcp` with no token returns 401 with `WWW-Authenticate: Bearer resource_metadata="<webOrigin>/.well-known/oauth-protected-resource/mcp"`, src/hub/mcp/http.ts). The client shows it only when it is a bare https origin.
   - panel-hub.js shows a message naming both addresses, instead of "wrong password".
7. **Settings.** Settings → Hub → Hub address gets "Also accept these addresses": a list with Add and Remove. (The write path is in §5.)

## 4. Validation

An alias must be:
- a bare HTTPS origin (no path, query, user or fragment);
- not equal to `webOrigin` or `memberOrigin`, and not the preview origin;
- unique in the list, with at most 4 entries.

The same rules apply in `settingsOf` (src/hub/compose/server.ts), so a hand-edited fleet.yaml with a bad alias fails the same way as a bad `webOrigin`.

## 5. Write path

**Who.** The Hub host's owner, on the fleet's own Settings page, the same owner and gate as the Hub address card (`hubSetupSession` → host owner, src/hub/settings-web-address-http.ts). It is not the Hub directory administrator: the address list is about how this computer is reached.

**Route.** `GET /api/settings/hub/web-aliases`, `POST …/prepare`, `POST …/commit`, next to the web-address routes.
- No probe, no certificate step and no D3 decision: the aliases don't change the Hub's identity, certificate or member address.

**Writer.** The sealed-settings writer the Hub rename uses (src/hub/settings-commit.ts) gains an op, `web-aliases`, with its own journal version (v5) and exact-keys check, so an older AgEnD stops at recovery instead of guessing:
- staged receipt, manifest and the old/new facts, journal, a re-check at the commit point, the manifest, `saveHub` (`hub.webAliases`, removed when empty), then `finish`;
- the actor is the host owner (`{ kind: "host-owner", sessionId, requestId }`); commit requires the same session that prepared it, and both its own authority check and the one it was prepared under (the web-address op's binding);
- recovery finishes an interrupted commit file by file and refuses anything changed outside it;
- `webAliases` joins the plan digest the same way `webAddress` does (src/hub/init/plan-digest.ts). An empty list removes the key, so a Hub that never had aliases keeps its digest.

**Effect.** The commit remounts the Hub server in the same process, as a rename does:
- browser sessions survive, except those signed in at an alias that was just removed (§3.2);
- connected Fleets reconnect on their own within seconds (250 ms backoff, then doubling);
- the page waits for `/hub/v1/session` to answer, as the rename page does.

**Changing the Hub address** (the primary) refuses a new address that is already in the alias list. The owner removes it from the list first.

## 6. Behind Cloudflare: what the owner sets up

The Hub serves HTTPS itself (`hub.webTls`, the Hub's browser certificate), named for the primary address.

For the Cloudflare route:
- **A hostname that serves only this Hub, on every path.** An alias widens the Hub's same-origin defense to everything served at that hostname, so it must not also front another app.
- **Open it only while it's needed.** Adding the alias puts the Hub's sign-in on the internet: the directory password crosses Cloudflare, and repeated wrong passwords can lock a directory account. For a short opening, run the tunnel only while it's needed, then remove the alias (that ends the sessions signed in there) and stop the tunnel.
- **Cloudflare Access for anything longer.** Put a Cloudflare Access policy (the organization's identity provider) on the hostname, so only the organization's people reach the sign-in page.
- **Tunnel (cloudflared).** Point the public hostname at the Hub's web listener, `https://10.0.0.5:8443`. Verify the Hub's certificate: set `originServerName` to the Hub address's host (`hub.corp.example.com`) and `caPool` to the Hub's browser certificate (or the CA that issued it). Never `noTLSVerify`.
- **Proxied DNS (orange cloud).** Use SSL mode Full. Full (strict) needs a certificate Cloudflare trusts for the alias name.
- **Leave these alone.** Don't rewrite `Origin` (Cloudflare doesn't by default). Don't strip cookies. Don't cache `/hub/v1/*` (the Hub sends `Cache-Control: no-store`).
- **WebSockets.** If the pages use live updates over WebSocket, the route must allow them (Cloudflare allows them by default).
- **Then** add the Cloudflare address under "Also accept these addresses".

**What the Hub sees.** Behind a tunnel, every browser request comes from cloudflared's address:
- The Hub's web log lists that address instead of the person's.
- The Hub's MCP rate limit is keyed by client address, but MCP stays on the primary address.
- The sign-in limits (per login name and per directory account) apply as on the internal address, and they don't depend on the client address. A Cloudflare Access policy is the outer limit.

## 7. Risks (for Fable)

- **CSRF scope.** Accepting an alias widens the same-origin defense to whoever controls that hostname. Only the Hub host's owner can add one, and the Settings line says to list only addresses that reach this Hub.
- **Sessions per address.** A person who uses both addresses signs in on each. Signing out ends only that address's session.
- **Removal.** Removing an alias ends the sessions signed in there (§3.2), and the next request from that address is refused.
- **Internet exposure.** A public alias puts the directory sign-in on the internet. No sign-in throttle is added here (user 12/10: the Cloudflare opening is temporary). The setup says to open the tunnel only while needed and put Cloudflare Access in front for anything longer.
- **Previews.** Previews load from the Hub's internal preview origin, so from outside the internal network an alias page shows the preview frame but not its content. Known limit.
- **Leaked links.** Links always name the primary address, so a person on the Cloudflare address who follows a Hub-made link lands on the internal address. That's expected for an internal primary. Owners who want the Cloudflare address in links should make it the primary (Hub address change) and keep the internal one as an alias.

## 8. Strings (to the leader)

- Settings, the title: "Also accept these addresses"
- Settings, the hint (PASS): "The Hub's pages and sign-in also work at these addresses. List only a hostname that serves this Hub alone, on every path (for example a Cloudflare or reverse-proxy hostname for this Hub). Links the Hub makes keep using the Hub address."
- Settings, the buttons: Add / Remove
- Sign-in refusal: "This page's address ({0}) isn't one this Hub accepts, so sign-in was refused before your password was checked. Open the Hub at {1}, or ask the Hub's administrator to add this address under Settings → Hub → Hub address."
- Validation errors and the zh-TW copy: in src/ui/settings-hub-web-aliases.js (sent to the leader with the code).

## 8b. Certificates

The Hub's browser certificate names only the primary address (src/hub/init/browser-certificate.ts). An alias that people open through a proxy or tunnel needs nothing more: the proxy's certificate is what the browser sees. An alias opened directly, with no proxy, would show a certificate warning. That case is out of scope: it's what the Hub address change is for.

## 9. Size

About one agent-day: the check, the parse, the preview list, the refusal message, the Settings list and its write path, plus tests and Fable's review.
