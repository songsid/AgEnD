# A fixed public URL with Cloudflare Tunnel

AgEnD can use your Cloudflare **remotely managed tunnel connector token** for
the dashboard public link. Its hostname stays the same when you reopen the
link, so a phone's Add to Home Screen shortcut keeps its address. Leaving the
hostname unset retains the existing random quick tunnel.

How this compares with the dashboard reached directly and with the temporary public link, feature by feature: [The three ways in, compared](web-dashboard.md#the-three-ways-in-compared).

Open the public link from AgEnD's dashboard menu as usual. Close, sign-in
verification and session revocation still apply. With a fixed hostname the
lifetime may be longer than a quick tunnel's 1–480 minutes: up to 10080
minutes (7 days), or `0` for no expiry. After expiry or a fleet restart, reopen
the link at the same address — or let AgEnD reopen it after a restart with
`auto_open` (see [Longer lifetime and reopening after a
restart](#longer-lifetime-and-reopening-after-a-restart)). Login terminals and
preview tunnels retain their existing separate behavior.

## Create the tunnel

You need a domain managed by Cloudflare DNS and a locally available
cloudflared binary (AgEnD can install its pinned copy as usual). No Cloudflare
API key or DNS-edit permission is stored in AgEnD.

1. In the Cloudflare dashboard, open **Networking → Tunnels → Create a
   tunnel**. Create a remotely managed Cloudflared tunnel. In the name field,
   **type any name**, for example `agend-home`; you do not need to select one
   from a list. Some accounts show this under Cloudflare One → Networks →
   Connectors.
2. In the connector installation instructions, copy **only the long token
   string starting with `eyJ`**. On Windows, the displayed command may look
   like `cloudflared.exe service install eyJ…`: the token follows
   `service install`, with no `--token` flag. Other command examples put it
   after `--token`. In either case, paste just that long string into AgEnD,
   without the command, flag, spaces or quotation marks. Do not run the
   installation command or install a separate cloudflared service for this
   tunnel: AgEnD owns its connector process. Use a dedicated tunnel for this
   host.
3. Return to **Networking → Tunnels** and open the tunnel you just created
   (`agend-home` in this example). Open **that tunnel's Routes tab**, then
   **Add route → Published application**. The account-wide **Networks →
   Routes** page is for private IP/CIDR routes; it is not the page for this
   setup. Choose your subdomain and domain, for example `agend.example.com`.
4. In **Add published application**, enter this complete value in the single
   **Service URL** field: **`http://127.0.0.1:19282`**. Include `http://` in the
   field; there is no separate Type dropdown to find. **Do not add a trailing
   `/` or any path.** Leave the route's Path field empty and the HTTP Host
   Header override unset, then save with **Add route**. This is AgEnD's
   restricted public gateway; **do not point it at the main web port 19280**.
   If 19282 is occupied, choose another port in both AgEnD and this route.

If Cloudflare rejects `http://127.0.0.1:19282/` with
“Validation failed: http://127.0.0.1:19282/ is an invalid address, ingress rules don't support proxying to a different path on the origin service”,
remove the final `/` so the Service URL is exactly `http://127.0.0.1:19282`.

Dashboard labels can change; see Cloudflare's current
[dashboard setup](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/get-started/create-remote-tunnel/)
and [run parameters](https://developers.cloudflare.com/tunnel/reference/run-parameters/).

## Configure AgEnD

On the direct, signed-in dashboard (not through the public link), open
**Settings → Access & security**:

1. Enter `agend.example.com` in **Fixed public hostname**. An HTTPS root URL
   such as `https://agend.example.com/` also works. No wildcard, IP address,
   port, path, query, user information or fragment is accepted.
2. Set **Port for the fixed address** to 19282, or the port used above. Valid
   edits immediately appear in the sticky **unsaved changes** bar. Select
   **Save**, then confirm the requested change when prompted.
3. Paste the token into the masked **Cloudflare connector token** field and
   select **Set token**. Confirm the change when prompted. It is checked for
   format locally; validity and routing are checked when opening the link.
   Surrounding whitespace and a matching pair of quotes are removed. Paste a
   single base64/base64url connector token, not the command or `--token` flag.
   Its decoded JSON must contain an account tag, tunnel UUID and encoded tunnel
   secret. Invalid input shows: “Paste only the long string that starts with eyJ.”
4. Open the public link from AgEnD's dashboard menu. Readiness must return
   this exposure's own marker through the fixed HTTPS hostname before AgEnD
   shares the sign-in URL. Then sign in on the phone and Add to Home Screen.

The configuration contains only a reference:

```yaml
web:
  public_link:
    hostname: agend.example.com
    tunnel_token_env: AGEND_CLOUDFLARE_TUNNEL_TOKEN
    origin_port: 19282
    ttl_minutes: 120      # 1–10080 with a hostname, or 0 = no expiry
    protocol: http2
    auto_open: false      # true: reopen after AgEnD starts (hostname only)
```

The token is stored in the existing private `~/.agend/.env` (or the current
AGEND_HOME), written atomically with mode 0600 on Unix. Settings never reads
it back; only configured/not-configured status is returned. It reaches
cloudflared via its child-only `TUNNEL_TOKEN` environment variable, never a
command-line argument. Raw named-mode child diagnostics remain private. AgEnD
classifies them into fixed, sanitized failure reasons instead of echoing vendor
output or credentials. Local processes with the same OS identity can still
inspect private files or process environments; this does not isolate mutually
untrusted users sharing an OS account.

Setting or clearing the token, or changing named settings, closes the current
exposure; reopen it afterward. **Clear token** erases its value and keeps an empty override in `.env`, so an old service environment cannot restore it after restart. To
return to quick tunnels, also blank the hostname and apply the Web settings.
A named hostname with a missing token fails; it never silently opens a random
replacement URL. A busy port, invalid token, wrong route or a wrong readiness
page also leaves public access closed. Check the route, port and connector
token, then reopen. Cloudflare Access can add another layer, but an Access
challenge in front of `/signin` prevents AgEnD's marker probe from succeeding;
configure any such policy with that limitation in mind.

## HTML previews on the fixed address

Without more setup, each time the fixed link opens, AgEnD opens a temporary
Cloudflare address (a quick tunnel) for HTML previews. Cloudflare sometimes
limits how many of those one machine may create, and a preview then says
"Cloudflare is limiting new temporary links from the AgEnD computer". That notice
links here: **Set up a fixed preview address**.

A fixed preview address is a second route on the **same** tunnel. It must be a
different name from the dashboard's. A preview on the dashboard's own name
would share its origin, and so its sign-in.

1. In Cloudflare, open this tunnel's **Routes** tab → **Add route →
   Published application**. Use a name such as `preview.agend.example.com`
   and the Service URL **`http://127.0.0.1:19281`**. That is AgEnD's preview
   port: the web port plus one, or `web.preview_port`. It is not the origin
   port above. Save the route. Cloudflare adds its DNS record itself.
2. In **Settings → Access & security**, enter the name under **Preview address**
   (shown once a fixed hostname is set) and save.
3. With the fixed link open, press **Check preview address**. It checks that
   the name resolves and that `https://<name>/frame` comes back from this
   AgEnD's preview port. It starts nothing.

```yaml
web:
  public_link:
    hostname: agend.example.com
    preview_hostname: preview.agend.example.com
```

With it, the fixed link's pages frame `https://<preview_hostname>/frame` and no
temporary preview address is opened. AgEnD's preview port answers that name
only while the fixed link is open. The dashboard on the AgEnD computer keeps its
own local preview port. `web.preview_origin`, when set, still comes first.

## Longer lifetime and reopening after a restart

Only with a fixed hostname (a quick tunnel's random address changes on every
opening, so it keeps 1–480 minutes and is never opened automatically):

- **`ttl_minutes`** accepts 1–10080 (7 days), or **`0` = no expiry**: the link
  stays open until it is closed (Close, `/web revoke`), a named setting or the
  token changes, public links are turned off, or AgEnD stops. `/web` and the
  private sign-in message then say "no expiry" instead of a time. The lifetime
  is fixed when the link opens: a changed lifetime applies at the next opening;
  Close the link to end the current one.
- **`auto_open: true`** (default `false`) reopens the link once after AgEnD
  starts — after the web server is listening and the chat connections are up —
  for the admin who last opened a named link with `/web`, with the same
  readiness check as a manual open. Nothing is posted and no sign-in code is
  sent: the link's sign-in page still requires a code. Get one with `/web`
  (it joins the open link and sends its address and a code privately), or ask
  for one on the sign-in page from a browser that signed in before — a phone's
  home-screen shortcut, for example; the code goes to you by DM.
- Nothing is reopened until an admin has opened the named link at least once
  with `/web`, or when that admin is no longer a fleet admin of that General.
  **Close** and **`/web revoke`** also stop it until the next `/web`, so a
  restart never undoes a deliberate close.
- A failed reopen is logged and retried twice (after 30 seconds and 2
  minutes, for a network still coming up). If it still fails, that admin gets
  one DM showing the failed step, as `/web` would; run `/web` to try again.

In Settings → Access & security, the minutes field allows 0–10080 and the **Reopen the
public link when AgEnD starts** box appears once a hostname is filled in.
Blanking the hostname with more than 480 minutes, `0` or `auto_open` set is
refused until those fit a quick tunnel.

A link without expiry is reachable on the internet for as long as it is open:
anyone with the address sees the sign-in page. Signing in still needs a
single-use code that only reaches an admin privately, and every sign-in through
the link is announced in General, as before.

**Authorizing a browser over the link (#2453).**
A browser signed in over your hostname can use **Authorize this browser** (see
web-dashboard: Who the agent sees).
- **It is on by default.** `web.verified_authority.named_link: false` turns it
  off. Turning it back on waits for a fleet admin's confirmation.
- **Only this exact hostname counts.** A quick tunnel has its own option,
  `quick_link` (see web-dashboard).
- **The authority ends with the link:** Close, `/web revoke`, expiry, a
  restart (an `auto_open` reopening is a new link), or turning the option off.

## If opening fails

`/web` and the public-link control in Web settings explain the failed step. Named
failures use fixed messages; raw connector output, tokens and identifiers are not
shown. Check the matching setting, then reopen:

| Reason | Next step |
| --- | --- |
| Connector token refused | Copy only the long `eyJ…` token and use **Set token** again. |
| Published application not reached | Check the tunnel's own Routes tab, hostname and DNS. |
| Different page answered | Point the published application at `http://127.0.0.1:19282`; check redirects or Cloudflare Access challenges. |
| Local origin unreachable | Check the route's Service URL and that its port matches AgEnD's origin port. |
| Cannot connect to Cloudflare (the tunnel is down) | Ask the network administrator to allow outbound connections to Cloudflare (port 7844), or set the protocol to `http2`. |
| Connected, but the AgEnD computer can't open its own address | The tunnel is up; the AgEnD computer's network blocks the domain or its DNS (some networks filter new domains). It may still work from another network, such as a phone on mobile data. Ask the network administrator to allow the domain. |
| Local origin port already in use | Close the conflicting program, or choose another port in both AgEnD and the Cloudflare route. |

A failed readiness check never opens the link. Unknown failures keep a generic
next step rather than exposing arbitrary connector output. Saving a token is a
local format check, not proof that Cloudflare accepts it; opening the link verifies
credentials and routing.

## Test connection

**Settings → Access & security → Public link** has a **Test connection** button once a domain is filled in. It tests the
values as they are in the form, saved or not. It uses the token typed in the token card if there is one, else the saved one.
Each step shows ✓ or ✗, and every ✗ says what to do next:

1. **The domain, port and token** are well-formed.
2. **The AgEnD computer answers on the port.** For the test, AgEnD answers on `127.0.0.1:<port>`, the address the Cloudflare route's service must point to. The step fails on the dashboard's own port, or on a port another program holds.
3. **The tunnel connects to Cloudflare.** A test connector starts with the token, for up to 20 seconds. The token is passed in its environment and never shown.
4. **The domain can be looked up** through a public resolver.
5. **The domain reaches this AgEnD.** An HTTPS request to the domain must come back with this test's own random value. Any other page does not count.

While your link is open with exactly these values, the test checks that link as it is and starts nothing beside it. With
other values, close the link first. One test runs at a time; it ends within a minute and stops everything it started.

## Acceptance with your Cloudflare account

Development tests use a stub and make no real tunnel calls. With your own
account, verify:

1. Open the named link, sign in, and check that unsigned-in browsers still
   require verification. Save the phone shortcut.
2. Close and reopen: the hostname is identical, old exposure sessions are
   revoked, and the saved shortcut opens the new sign-in page.
3. After TTL expiry or restart, verify it is closed; reopen and use the same
   shortcut. There should be no requirement to save a new URL. With
   `ttl_minutes: 0`, `/web` says "no expiry"; with `auto_open: true`, restart
   AgEnD and check the shortcut's sign-in page loads without a `/web`, and
   still asks for a code.
4. Try a wrong hostname/route or invalid token: opening fails and no URL is
   published as ready. Restore the correct values and reopen.
5. Check Settings reads, chat and logs: no token value. On Linux, check the
   owned cloudflared process command line locally: it has `run`, without
   `--token` or the token value. Do not share `/proc/.../environ` or `.env`.
6. Clear the token and hostname, apply, then open again: the existing quick
   tunnel behavior returns. Avoid repeated real quick-tunnel smoke tests on
   networks where Cloudflare rate-limits them.

[繁體中文](named-tunnel.zh-TW.md)
