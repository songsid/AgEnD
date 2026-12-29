# Hub device gate on external addresses (#6110)

## 1. What it does

On an external address with its switch on, a new browser gets one page: it asks for the account name and mails a 6-digit code to that account's organization email. The right code stores a device pass in the browser. Only then does the ordinary sign-in show. The Hub address and internal addresses are unchanged.

**What it can't do.** The gate learns the address from the request's Host name, and whoever opens the connection chooses that name unless a web proxy sets it. So the gate protects only where the internet path is a tunnel or web proxy that passes on the listed name. Where raw connections reach the Hub (a router's port forward, `ssh -R`, a TCP tunnel), a visitor can name the Hub address and skip it. Settings and the administrator guide say so.

## 2. Addresses and switches

| Key in `hub.*` | Holds |
|---|---|
| `webAliases` | external addresses, at most 4 |
| `webAliasGates` | one value per external address: `on`, `off` or `unset` (never chosen) |
| `webInternal` | internal addresses, at most 4 |

- **No `webAliasGates` key at all** is a Hub from before this feature. Its addresses are external and never chosen: same behaviour as before, plus one item in Needs you for each.
- **Once the key exists, a listed address without a value counts as on.** Every save writes the whole key.
- All three are in the sealed settings digest. A hand-edited file no longer matches, and an AgEnD that doesn't know the keys computes another digest. Either way the Hub doesn't start, so it never runs without its gate. The published 2.5.1-beta.10 and 2.5.0 were run against such a home and refuse it.
- A new external address starts on. Without Hub email it can only be added as never chosen, by a button that says so. The server checks email when a save is prepared and again when it is made. A switch that is already on stays on when email goes away.
- One address can't be in both lists, or move across in a single save.
- Settings on the Hub's own computer is the only place to change them. Saves go through the sealed writer (`src/hub/settings-commit.ts`, op `web-addresses`, journal v6). A v5 journal left by an older AgEnD is still finished. A save from a page older than the two lists is refused as `stale`.
- Turning a switch off, or adding an internal address, posts a security notice, on the Hub's own computer too.

## 3. Which requests see the gate

`HubDeviceGate.handle` runs first for every web request (`serveWebRequest`, `src/hub/compose/server.ts`), and `admits` for every upgrade, so nothing behind them needs a check of its own. With no switch on, neither does anything. A Hub with a switch on doesn't start without the gate.

| Names in the request | Result |
|---|---|
| Every name is one external address, switch on | the gate |
| Every name is one external address, switch off | no gate |
| Every name is the Hub address or one internal address, no Cloudflare header | no gate |
| The Hub address or an internal address, with `CF-Connecting-IP` or `CF-Ray` | refused: the tunnel rewrites Host, or the Hub address itself is on Cloudflare |
| One unlisted name that is itself a private IPv4 or loopback address, from a private or loopback connection, no forwarding or Cloudflare header | no gate |
| Any other unlisted name, no name, or names that differ | refused |

- "Every name" is the absolute request target, `:authority` and every Host line. Node passes on both `:authority` and `Host` even when they differ. Names are compared without case and with the default port. A trailing dot is another name.
- Cloudflare doesn't promise its headers on every request, so they only refuse, warn and sort visitors for limits. They never let anyone in.
- An address without a gate that is reached from a public network address, directly or by a forwarding header, is let through and reported once per start in Needs you.
- Refusal pages name no address.
- An owner whose Hub address is their Cloudflare hostname has to change that first: an office name as the Hub address, the hostname as an external address. Settings and the guide say so.
- At a gated address, a request whose `Origin` header names another address is refused, upgrades included. A sign-in is bound to the address the gate read, never to `Origin` alone: anything but a browser writes that header itself.

Without a pass, a page visit gets the gate page (401) and everything else gets `401 {"code":"device-required"}`: assets, `/mcp`, organization join and email links included. An open Hub tab reloads when it sees that, at most once a minute.

## 4. The code

1. The answer goes out before anything is looked up, so neither it nor its timing depends on the account. It is the same for a known, unknown or disabled account and one without email, through all five tries.
2. In the background, the directory's service account looks the name up by the names sign-in accepts, and the Hub's SMTP settings mail the code. The email has no link.
3. The code works only in the browser that asked. A `__Host-`, HttpOnly, SameSite=Strict cookie ties them together.
4. The forms take posts from the same address only. The return path is a path: one leading slash, no `//`, no backslash.

| Limit | |
|---|---|
| Code | 10 minutes, one use, 5 tries |
| Per typed name | 5 an hour from one network address, 20 a day |
| Per person | 20 a day, over all their names |
| Per network address | 20 an hour |
| Lookups | 2 at a time, 50 waiting |

A network address is an IPv4 address or an IPv6 /64, together with the one Cloudflare names.

Codes and counters are in memory with fixed sizes. With 2,000 codes waiting the answer is "try again later", so a flood of more than about three requests a second keeps new browsers out while it lasts. A full table of 20,000 counters forgets the one used longest ago, so a flood has no effect afterwards. What a person gets by email is still limited by their own counter. The administrator sees when a limit was last full. Someone can use up another person's 20 codes for a day. That blocks registering a new browser, not the registered ones.

The gate's pages have no script and load nothing. Their Referrer-Policy is `same-origin`, not `no-referrer`: with `no-referrer` a browser posts the forms with `Origin: null`, and the same-address check would refuse every person.

## 5. The pass

- `hub_devices` keeps the SHA-256 of a 256-bit random value, the person's directory id, account name, address, a browser name from a fixed list, and times. No fingerprint and no network address. `hub_session_devices` ties a sign-in to its pass.
- **It belongs to one account.** Another account is refused by directory identity before the password goes to the directory, and that counts against the pass (five in five minutes), never against that account.
- It ends after 90 days without use, when it is removed, or when its address leaves the list. The sign-ins made with it end too, open event streams included: they close at the moment of removal. A page left open then finds its next connection refused, asks why, and loads the gate's page, so nothing stays on a screen nobody touches.
- A sign-in at a gated address without a live pass is not valid. That is why turning a switch on makes people sign in again.
- A session made at another of the Hub's addresses works at a gated address beside a live pass, also when it is another account's. Only something other than a browser can bring one there, because cookies belong to one host name. It was made with that account's password at an address the person could already reach.
- The cookie is `__Host-`, HttpOnly and SameSite=Lax. With Strict, following a link from another site would show the gate to a registered browser. The pass signs nobody in, and the session cookie stays Strict.

## 6. Who sees what

- **Each person:** the Hub's Settings → Registered browsers.
- **Hub administrator:** Administration → This Hub has everyone's, with search, and the codes that weren't sent with the reason. A typed name that matches no account is only counted, because people type passwords into the wrong box.
- **Dashboard administrators of the Hub's computer:** Needs you has one item for each external address nobody chose for, and one for an address without a gate that was opened from outside.

## 7. Not covered

- The Fleet connection port and the HTML preview port, which have their own listeners.
- AD sign-in itself: 5 wrong passwords in 5 minutes per account, as before.
- A stolen browser profile. It passes the gate, and the directory still asks for the password.
- A separate local port for external addresses, always gated. It would remove the dependence on names, but every tunnel would have to point at it.
