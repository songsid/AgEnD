---
name: hub-admin
description: Set up and run an AgEnD Hub — first setup, changing its addresses, letting members connect Fleets, join codes, group permissions, roles, the room assistant, connected Fleets and their versions, config keys. Use it to answer a Hub administrator's questions. To ask agents or use rooms, load hub; to share an agent, load hub-share-agents.
roles: [general, worker, classic]
---

## How to use this skill

Look the question up in the index, then relay the short answer in the user's words. The labels below are the English
UI labels, with the 中文 label where people usually quote it. The Hub is **a preview and off by default**: nothing
here applies until someone has set up a Hub. Never invent a control that is not listed here, and never state a
organization's own Hub address, directory server, group or account: ask the user or their Hub administrator for those.
What is not built yet is listed in the `hub` skill under **Not available yet**; say so instead of guessing.

For signing in to a person's *own* dashboard (`/web`, codes, the authenticator app), load `web-dashboard`.

The Hub is covered by three skills. This one is `hub-admin`; load another when the question is about its part:

| Skill | Covers |
|---|---|
| `hub` | Using a Hub: signing in, asking agents, rooms, teams, your own AI app |
| `hub-share-agents` | Connecting a Fleet, sharing its agents, who may ask them |

## Index

| The user asks about… | Section |
|---|---|
| `agend hub init`, Set up a Hub, first administrator | [Setting up a Hub](#setting-up-a-hub) |
| move the Hub to another address or port, Hub address (Hub 位址) on the Hub's computer | [Changing the Hub's address](#changing-the-hubs-address) |
| internal or external addresses, opening the Hub from outside, Cloudflare, email verification, device pass (裝置通行證), Registered browsers, no code arrives | [Other addresses, and opening the Hub from outside](#other-addresses-and-opening-the-hub-from-outside) |
| Fleet connection address (Fleet 連接位址), the address Fleets connect to, Fleets that move | [Changing the Fleet connection address](#changing-the-fleet-connection-address) |
| Let members connect Fleets, 讓成員連接 Fleet, which groups, the sentence to send | [Letting members join](#letting-members-join) |
| join codes, 加入碼, create, end, used up, limits | [Join codes](#join-codes) |
| Chat with agents / Share agents / Connect a Fleet by AD group / team / person, Paused | [Group permissions](#group-permissions) |
| Room assistant, backend/account, cap, idle stop, answer counts | [Room assistant administration](#room-assistant-administration) |
| Connected Fleets, Revoke, Individual invitations, pairing code, Notices | [Administration](#administration) |
| AgEnD version of a Fleet, Needs update (需要更新), Too old for rooms, Version unknown, "Your Fleet runs an older AgEnD" | [Fleet versions](#fleet-versions) |
| `hub`, `hub_member` in fleet.yaml | [Config keys](#config-keys) |
| Roles, second administrator, assignments, audit, migration, roles off | [Roles and permissions](#roles-and-permissions) |
| recommended version, version reports from Fleets | [Fleet version reports](#fleet-version-reports) |
| how many, how long | [Limits](#limits) |
| no Set up button, Hub restored from a backup, "Only Hub administrators can see this" | [Troubleshooting](#troubleshooting) |

## Setting up a Hub

Two front ends for the same setup; use either. Both need a directory reachable over **LDAPS** and a read-only service
account.

- **Terminal:** `agend hub init` on the computer that will run the Hub (it needs an interactive terminal). It asks for
  the Hub name, the address members will open, the directory, and the first administrator's directory sign-in name,
  then for the word `initialize` to write the settings. `agend hub handoff` prints the hand-off notes again.
- **Browser:** on that computer's own dashboard, or over the fixed public link, **Settings → Hub**, card **Set up a Hub** → **Set up on this
  computer**. Step 1 asks **Where will people open the Hub?** (大家要用哪個位址開啟 Hub？): a name such as
  `hub.example.com` is enough. The Hub then uses port 19443 for browsers and 19444 for Fleets; another port can be added
  to the name. The page says so if the name doesn't lead to this computer yet, and setup can still go on. Every address
  and port is under **Addresses and ports in detail** (位址與連接埠細節), for example behind a reverse proxy. Fill in
  the other steps, **Test connection and review**, then **Create Hub**. The page then checks startup by
  itself ("Checking whether the Hub is ready…") and offers **Open Hub sign-in** once "The Hub is ready. You can open
  sign-in."
  - Who gets the button: the sign-in from `agend web` on the AgEnD computer, a verified admin signed in on that computer
    with their chat account, or a verified admin over the fixed public link. Over that link, an admin who isn't verified
    sees why, with **Authorize this browser**. Never over the temporary link.
- **First administrator:** no personal password is asked during setup. The named person becomes administrator the
  first time they sign in to the Hub in a browser.
- The Hub and a Fleet's dashboard must have **different host names**; a different port is not enough.
- A generated browser certificate causes a browser warning until people trust it; its fingerprint is shown before the
  Hub is created.

## Changing the Hub's address

On the dashboard of the computer that runs the Hub: **Settings → Hub**, card **Hub address** (Hub 位址), below **Run
this Hub**. The same people see it as **Set up a Hub**.

- It shows the address, where the Hub listens and its certificate's fingerprint. **Change address** (變更位址) → **New
  address** (`hub.example.com` is enough, without `https://`; a name without a port keeps the port the Hub uses now, and
  `:443` or another port moves it) → **Check** (檢查) → "Change the Hub's
  address?" → **Confirm change** (確認變更). **Back** changes nothing.
- The Hub listens on the address's own port. The current certificate is kept when the host name stays the same;
  another host name gets a new self-signed one (browsers warn until it's trusted; compare the fingerprint shown).
  **Advanced** (進階) sets the listening interface and port (for a router or reverse proxy that forwards another port), or **Use
  my own certificate** (paste the certificate and private key as PEM).
- After the change everyone, the administrator too, signs in to the Hub's pages again, and the old address stops
  working. Connected Fleets stay connected. Tell members the new address: it's the one they type in Settings → Hub,
  and **Tell members how to connect** shows it.
- Messages: "Another program on this computer is using that port." → another port under **Advanced**; "That address or
  port is the one Fleets connect to." → another port; "Another settings change is still in progress." → try again in a
  moment; "Saved, but the Hub doesn't answer at the new address yet…" → free that port, then
  turn **Run this Hub** off and on.
- If a member's Fleet is joining, either address card shows when to retry in your local time. A recent join can hold
  the change for up to ten minutes after it began, even if its Fleet already looks connected. Wait until the displayed
  time, then **Check** again; the form keeps the address you typed. With no time shown, try again in a few minutes.
- The address Fleets connect to (the member address) is separate and isn't changed here.

## Other addresses, and opening the Hub from outside

On the Hub's computer, **Settings → Hub**, two cards near **Hub address**. Only that computer's owner changes them. Up to 4
addresses in each list, and links the Hub makes keep using the Hub address.

- **Internal addresses** (內部位址): other names people use inside the organization, such as an office proxy. The Hub never asks
  for an email code there, so don't list an address that can be reached from the internet.
- **External addresses** (外部位址): addresses reachable from the internet, such as a Cloudflare hostname that serves only
  this Hub. Each has a switch, **Require email verification** (需要電子郵件驗證). While it's on, a new
  browser first enters the account name and a 6-digit code sent to that account's organization email. The normal sign-in
  comes after that. The browser is then remembered until it goes 90 days unused.
- **Preview address (optional)** (預覽位址（選填）): for HTML previews through a tunnel, enable the Hub preview port
  and route a dedicated HTTPS hostname to that port, keeping Host unchanged. Save that address on the corresponding
  external row. Use only a hostname you control. It receives the preview files.
  The operator of the preview hostname or tunnel can read previews opened there.
  Each needs a different hostname from all web, Fleet and other preview addresses. Blank turns previews
  off there. Reload open tabs after changing it. Shared page links still use the original preview address.
  Clear these addresses before returning to an older version that does not understand them.
- **The switch needs Hub email:** Administration → This Hub → Email. Without it, an address can only be added with
  **Add without email verification** (新增，暫不要求電子郵件驗證), and Needs you keeps a reminder until someone chooses.
- Extra addresses from before this feature are external with the switch off. Nothing changes until you turn it on.
- Turning a switch on makes everyone who uses that address get a code and sign in again.
- **In the tunnel or proxy, never change the Host header** (`httpHostHeader` in cloudflared). If it names the Hub address,
  the Hub can't tell that a visitor comes from outside.
- **The Hub address itself must not be the Cloudflare hostname.** While any switch is on, people who open the Hub address
  through Cloudflare are refused. If the Hub address is that hostname today, do this before turning a switch on: make an
  office name the Hub address ([Changing the Hub's address](#changing-the-hubs-address)), then list the Cloudflare hostname
  under External addresses.
- **Use a tunnel or a web proxy, never a router port forwarded straight to the Hub.** Raw forwarding bypasses the email
  verification.
- While any switch is on, an address in neither list is refused. The Hub's own private IP address still works from the
  same network.
- Connect Fleets and AI apps with the Hub address. They have no browser to enter a code in, so an external address with
  the switch on refuses them.

**Registered browsers** (已登記的瀏覽器): each person sees and removes their own under the Hub's **Settings → Registered
browsers**. An administrator sees everyone's under **Administration → This Hub**, with search, and also the codes that
couldn't be sent and why. Removing a browser signs it out, and it needs a new code to come back. Each time a new
browser is registered, the Hub also emails that account's organization email so the owner knows right away.

**External address activity & limits** (外部位址使用狀況與上限): under **Administration → This Hub → External address activity**, an
administrator sees rolling 1-hour and 24-hour counts for each external address (codes sent, verified, failed, unknown
names, rate-limited, new browsers, sign-ins) and the top source networks masked to `/24` or `/64` (kept for 24 hours;
full IPv4 addresses are never stored). A Hub-wide hourly cap (default **60/hour**, configurable from 5 to 1000) pauses
only external verification-code emails while leaving normal Hub emails and registered browsers running. Spikes and cap
pauses raise an alert in the Hub host's **Needs you** and on the card; agents on the Hub's own computer can read the
same aggregate counts through `get_fleet_status` (the counts are on the Hub's computer, not on member Fleets).

- "No code arrives" → check junk mail, then **Administration → This Hub → Registered browsers → Codes that weren't sent**:
  no organization email on the account, 20 codes in a day reached, the directory didn't answer, or the email couldn't be sent.
- "This address can't be used" → the visitor's address is in neither list, the tunnel changes the Host header, or
  they opened the Hub address itself through Cloudflare (see above).

## Changing the Fleet connection address

Rarely needed. On the Hub's computer: **Settings → Hub**, the folded card **Fleet connection address** (Fleet 連接位址), below
**Hub address**. It's where connected Fleets reach the Hub; the Hub address members use doesn't change.

- **Change connection address** (變更連接位址) → **New connection address** → **Check** (檢查) → "Change the Fleet
  connection address?" lists **Fleets that move (*n*)** → **Confirm change** (確認變更). **Advanced** sets where it listens.
- Fleets **online** at that moment follow on their own (the Hub sends them the new address, signed with its key). Fleets
  offline lose their connection; tell their owners, who press **Reconnect** (重新連接) on their own Settings → Hub,
  which signs in again with the organization account. The card then says, for example, "Done. 3 of 4 Fleets followed. These must
  reconnect from their own Settings → Hub: *name*."
- On a Fleet whose connection the Hub ended, Settings → Hub shows **Reconnect** with "The Hub ended this Fleet's
  connection, for example after it moved the address Fleets connect to."
- The same recent-join wait and local retry time described under [Changing the Hub's address](#changing-the-hubs-address)
  apply here.

## Letting members join

For the Hub administrator. **Administration** opens with the **Let members connect Fleets** card (讓成員連接 Fleet); while no Fleet is
connected, the same card is also on the administrator's welcome page. Three steps; steps 1 and 2 show **Done** from
what the Hub has saved.

1. **Let members connect Fleets with their organization account** — turn on **Allow organization-account Fleet connections**.
   Turning it off asks first: connection requests still in progress end, and join codes stop working until it is back
   on (**Turn off** / **Keep on**). After the save the card says "Saved: turned off." or "Saved: members can connect
   Fleets." While it is off, steps 2 and 3 say "Paused while step 1 is off: no one can connect a Fleet with an
   organization account, and join codes don't work." A live code does not complete step 2 then. **Advanced: connect
   with a pairing code** still works.
2. **Who can connect a Fleet** — the allowed list and roles decide it. The step counts the allowed-list entries that let
   people connect a Fleet ("1 of 3 allowed-list entries lets people connect a Fleet.", 「允許清單有 3 個項目，其中 1 個可以連接
   Fleet。」) and shows **Edit the allowed list**, which opens Permissions → **Allowed list** (the one
   editor, see [Group permissions](#group-permissions)). Under it are the join codes (**Create join code** and the
   list): "Use the allowed list or a join code; either is enough." (「用允許清單或加入碼，兩種都可以。」) A live join code
   also completes this step.
   - Group search needs Active Directory over LDAPS. If the directory cannot list groups the card says so: check it
     with **Edit AD connection** on the Administration page, or use individual invitations or a join code.
   - When the allowed list isn't available on this page, step 2 says "Create a join code below; a live code
     completes this step." (「在下方建立加入碼；有一組有效的加入碼，這一步就算完成。」)
   - Someone whose role has **Manage joining** sees "Hub administrators set who can connect a Fleet." and can still
     create join codes in this step, for anyone in the organization directory.
3. **Tell members how to connect** — once 1 and 2 are done the card shows one sentence with the Hub's address ("In
   AgEnD, open Settings → Hub, enter *hub.example.com*, then sign in with the organization account.") and **Copy these
   instructions**. Before that the button is off and says what is missing ("Finish step 2 first.", or the paused line
   while step 1 is off). This step holds only the instructions. When a join code completes step 2, a line says members
   who join with a join code need the code itself: send its own instructions (its **Copy** in step 2).

Under the card: **Individual invitations** (see [Administration](#administration)) and **Link with key fingerprint
(Advanced)**, a long link that also carries the Hub's identity, for a member who must check the fingerprint by
hand. Step 2's **Edit the allowed list** opens the allowed list, described under [Group permissions](#group-permissions).

## Join codes

A join code (加入碼) lets many people connect at once without adding a group first, for example everyone at a workshop.
The Hub administrator and anyone whose role has **Manage joining** (「管理加入方式」) can manage them. A **Manage
joining** holder makes codes for anyone in the organization directory; only the administrator can limit a code to one AD
group.

**Create.** In step 2 of the card, under the allowed list, **Create join code**:
- **Valid until:** In 1 hour, End of today (the default), or In 7 days. A code cannot be extended.
- **Maximum Fleets:** 1–200, 30 by default. It is how many Fleets in total can connect with this code.
- **Who can use it:** Anyone in the organization directory, or One AD group (search, or **Use the group's
  distinguished name** → **Find group**). Search finds security groups by the start of their name inside the
  directory's search base; when it finds nothing it says so and points to the distinguished name (on the allowed list, **Add by distinguished name**). A directory that
  cannot list groups disables **One AD group** and says why.
- Under **More**, **Fleets per person:** 1–8, 1 by default.

The card then shows the code (8 characters, `XXXX-XXXX`) and "In AgEnD Settings → Hub, enter *hub.example.com* and this
code." **Copy** copies that sentence with the code on the next line.

**While it is live** the row shows **Active**, **Connected** *n* / *max*, how many connections are in progress, and
**Recent connections** (Fleet, owner, time). If the Hub has fewer free places than the code allows: "Only *n* Fleet
spaces remain on this Hub. This code allows up to *m* connections; extra connections will be refused."

**End.** **End this code now** asks first, **End this join code?**: "This code cannot be used again.", the Fleet
connections still in progress with it stop (it names them), and "Fleets already connected are unchanged." A code also
ends by itself as **Expired** or **Used up**; ended codes stay listed for 7 days, under a collapsed **Ended codes (*n*)**
(「已結束的加入碼（*n*）」) below the live ones. Each shows its state, **Connected** *n* / *max*, who could use it, and
"Created *time* · Ended *time*". The code itself isn't shown: the Hub deletes an ended code's text.

**Limits.** "At most 8 join codes can be live. End one before creating another." and "At most 10 join codes can be
created in one hour. Try again later."

**What a code is.** It stands in for the administrator's approval of the connection only: "An organization account is still
required. This code allows a Fleet connection; it does not allow asking or sharing Agents." Treat a live code like a
key: anyone in its scope who gets it can connect a Fleet under their own name until it ends.

**After joining by code.** The code adds nothing beyond the connection, and takes nothing away. What the person can do
next is what they could do without it:
- **Asking, group permissions never turned on:** they can ask an agent as soon as its owner allows them, like anyone
  who signs in. Do not tell them to have group permissions turned on for this: that switch changes access for everyone.
- **Asking, group permissions on:** they need **Chat with agents** from an allowed AD group, team, or personal row *and* the owner's
  allowance. With no applicable allowance, they cannot chat until the allowed list permits it.
- **Sharing** is never given by a code. The Hub has to allow that person to share; until it does, the row reads "Not
  shared: your Hub administrator hasn't allowed you to share agents."
- Either way the owner still allows each asker (**Who may ask** in the `hub-share-agents` skill); no code or group replaces that.

## Group permissions

Optional, for the Hub administrator; needs Active Directory over LDAPS (port 636). The allowed list has one editor,
**Administration → Permissions → Allowed list** (管理 → 權限 → 允許清單); step 2 of **Let members connect Fleets** has
**Edit the allowed list** (編輯允許清單), which opens it;
from the dashboard of the Fleet that hosts the Hub, **Settings → Hub**, card **Group permissions** → **Open on the Hub**;
or, signed in as the administrator, the address `https://<hub address>/ui/hub/admin?view=groups`. Until group permissions
are turned on there are no limits: everyone who can sign in can chat with agents whose owners allowed them and share
agents from their own Fleet; connecting a Fleet still needs a join code, an invitation or a Hub administrator's approval.
Adding the first entry turns the list on when you save ("Turns on when you save.").

- For each selected AD group, **Include nested groups** (包含子群組) is off by default. Changing it previews who gains or loses access. If the directory cannot complete the preview, use **Check again** before saving.
- The allowed list accepts **AD group · Team · Person** (AD 群組 · 團隊 · 人員), using the same picker as agent grants.
  Each row allows **Chat with agents**, **Share agents**, and **Connect a Fleet** with **Fleets** (0–8). A new row starts
  with chat and connect, one Fleet; change either before **Save**. AD group members are managed in the organization's directory.
  A person gets the union of applicable rows and the highest Fleet limit, not their sum. **People excluded** win over all rows.
  Sign-in remains governed by AD eligibility; an allowed team never grants sign-in or replaces the owner's ask grant.
- Team rows show the current member count and leads: their leads decide who belongs. The preview includes the distinct
  local team members checked, including people who have not signed in. A changed roster invalidates the preview; check again.
  Team membership is read locally; an ordinary action still checks current directory eligibility. Removing someone changes
  their next action; this T1 feature does not add background disconnection or team-scoped join codes.
- The editor shows **What this change does** before **Save** (**Turn on and save** the first time).
- **Turn off** pauses what depends on groups (chatting, sharing, self-service connecting), for the administrator too.
  Turning it on again restores what each person had. **Paused** lists items paused for a reason of their own (a lost
  group, a person exclusion): **Resume** each one you still want.
- What a member sees on the Hub welcome page: the agents they can chat with, or a card, "You can't chat with agents on this
  Hub right now", that says why (for example "Your account can sign in, but no actions are allowed yet."), with the chats
  and rooms they still have under it. There are no separate cards for chatting
  or connecting a Fleet.

## Roles and permissions

On a Hub that offers roles, open **Administration → Permissions** (管理 → 權限). Hub administrators see **Who can do what**
(誰可以做什麼) first: a read-only table of each ability (chat, share, connect a Fleet, create rooms, AI apps)
and every source that grants it (roles, allowed list entries, people excluded, live join codes, room creators, Hub
administrators), each a link to where it is edited; any one source is enough. Under it, the **Roles and assignments** and **Allowed list**
sub-tabs (角色與指派 / 允許清單). In **Roles and assignments**, use the **Roles / People / Audit log** tabs. Older servers and clients keep their existing interface. Roles never grant reading conversations or seeing spending.

- **Roles** lists built-in Administrator, Manager and Member (Fleet defaults 8, 2 and 1), role purposes and assigned counts. Open a role for its **People / Permissions** pages. Manager/Member names and purposes can be customized; the Administrator definition is fixed.
- **Create new role** has three steps: **Role info → Permissions → Review**. You can start from Member, Manager or an existing custom role. Nine permissions can be chosen. `hub.admin` is read-only on Administrator; the two approval permissions are not available. Team roster/usage choices are saved but take effect only when team views open.
- **Assign** opens one panel for several people or AD groups. A role with Hub-management permissions goes to people only. Team scope is shown only when it applies; starts, ends and a Fleet-limit override are under **More options**. Delegated assigners remain limited by their current permission, scope, quota and expiry.
- Every change ends in **Review**, with named known people losing permissions and the resources to pause. Unverified membership is shown separately. **Save changes** uses only the checked proposal; stale previews must be reviewed again. Another administrator must change your own assignments.
- Assign Administrator to another person's organization account for a second administrator. The first administrator stays configured on the host and cannot be removed here. Authority-reducing writes cannot leave the Hub without a currently verified administrator; check the first administrator's directory account if a roles-off change is refused.
- **Audit log** (稽核紀錄) shows permissions, settings, sign-ins, refused attempts, and what members do with agents and rooms, at most 31 days at a time. It never holds what anyone wrote. Everyone with **View audit log** sees all events; full IP addresses, if stored, only Hub administrators.
  - Events stay at least 90 days, even if the Hub is set to a shorter time. The first start also takes in older events that the Hub still has. On a busy Hub the record can grow to about 8 GB (`~/.agend/hub/audit`). An AgEnD update's backup leaves it out, and **Go back** keeps it as it is.
  - Going by the computer's clock: if somebody keeps moving that clock ahead for days, events can go earlier. The record is no proof against the person who runs the Hub's computer.
  - Turning it off: say this first: **the restart that turns it off deletes any full IP addresses stored in the log**. Then: `AGEND_HUB_AUDIT_RECORDER=0` in `~/.agend/.env` on the Hub's computer, and restart AgEnD. The recorded events stay and aren't deleted while it's off. Any other value leaves it on; unless it's `1`, the Fleet's log says so. The page then shows the Hub's own list: every action the Hub still keeps, including what members do, for as long as the Hub is set to keep them. Refused attempts by people who aren't signed in are not in it.
  - **Export audit log** (匯出稽核紀錄) is a separate permission that no role has at first. It also needs View audit log, and only Hub administrators can give it. The file has codes instead of names and is deleted after 15 minutes. Remove this permission from every role before going back to a version without it.
  - **Role changes in detail** (角色變更明細) has date, person and action filters, named old/new details, and CSV export of up to 5,000 filtered entries. Narrow filters for larger exports.
- Migration/administrator notices appear in **Notices** and are acknowledged there.
- **Roles settings** is under the top-right menu. It contains role mode, the first administrator and the allowed-list link. **Manage joining** covers Fleet invitations and join codes, not the allowed list; that and recommended versions require the Administrator's Hub-settings permission.
- Migration preserves existing access, limits, denies and paused resources. **Apply new defaults for myself** is a once-only checked notice for the first administrator. Until self-use is enabled in the allowed list, saved chat/share/Fleet permissions retain the previous behaviour.
- **Turn roles off** is a forward mode rollback on the current binary: current self-use rules, denies and paused resources remain; only the first administrator manages the Hub. It does not restore an old graph, downgrade a database or permit an older strict-schema binary to read newer role descriptions. Damaged/incomplete migration state stays held for repair.

## Room assistant administration

On a Hub that offers the room-assistant pilot, a Hub administrator opens **Administration → Features → Room assistant**
(管理 → 功能 → 房間助理). An older Hub or cached client without this capability leaves these cards out.

- **Enable the room assistant** (啟用房間助理), **Backend**, **Account**: the pilot offers only a qualified tools-off
  Claude backend and existing accounts on the Hub computer. Sign in there under AgEnD Settings first; a member
  connecting their own Fleet does not provide the assistant's login. It uses the selected account's quota.
- **At most this many at once** defaults to 3 (range 1–16); **Stop after this many idle minutes** defaults to 15
  (range 1–240). Extra asks queue in arrival order, with one answer at a time per room. The oldest idle room
  controller may be retired to free capacity. A fresh worker answers each ask and then closes.
- **Now** (現在) lists answering or idle room controllers and their last use. **Stop** stops that room's current
  assistant; a later ask can start it again. It does not remove the assistant from the room.
- **Room assistant usage** (房間助理用量) shows seven UTC calendar days of the room assistant's own answer counts and
  the selected account's coarse quota band. It never counts questions to shared agents: those are on **Overview**
  (總覽), so the two can differ and a Hub that does not use the room assistant shows 0 here. While the assistant is off
  and has not answered in those seven days, the card shows one note instead of the counts. It is not a per-person
  billing report. A counter-storage warning does not mean an answer was lost.
- **Save** applies changed settings after old workers stop; saving unchanged settings leaves current answers alone.
  A failed save leaves the form's edits in place for another try.

If an assistant turn is not answered, the Hub host's log records `Hub room assistant could not answer` with its
request/room IDs and processing phase (and a protocol code when available), without the room text or raw vendor
error. Previously failed turns are not replayed after an upgrade; send a new message to retry.

Each answer uses the latest 30 supplied room messages, plus a replied-to message when it is older. The assistant
keeps no earlier model conversation, sees no other room and has no tools. Room membership, mentions and delivery
are supplied by the rooms-server integration; these admin cards alone do not add a chat room or enable an account.

## Fleet version reports

Newer Fleets report their AgEnD version and whether they run as a service when connecting to a supporting Hub.
The Hub retains the last report and last connection time across disconnects and restarts. An older Fleet can remain
connected without reporting; its version is unknown. Room compatibility comes from the capabilities it actually
negotiated, including for an offline Fleet whose last connection is known. These reports are diagnostic only:
they do not install updates, require a version, disconnect an older Fleet, or grant the Hub permission to update it.
No version is recommended until an administrator saves **Recommended AgEnD version**. They can follow this Hub's
running version, choose one exact published AgEnD version, or turn the recommendation off. Preview shows how many
active Fleets are below it or have not reported a version; older Fleets may need to be contacted directly. npm must
confirm the version before a recommendation is saved. A changed setting is fenced against another administrator's save.

Supporting Fleets receive only a version, revision and setting time. Each Fleet independently compares with its
running version and checks AgEnD's package on npm. Failed checks retry with a growing delay (five minutes up to four
hours), preserved through reconnects and restarts; a changed recommendation starts a fresh check. Only a newer, locally verified version appears in its admin update
state. The Hub's **Owner notified** time means that Fleet acknowledged this verified offer; it does not prove the
person read it or installed anything. Advice remains available during a temporary network outage and is cleared when
the local Hub connection is disabled/replaced or the Hub withdraws it. Neither saving nor receiving advice launches
an update or grants remote update permission; local admin confirmation remains required. What the
owner sees, and updating a Fleet from the Hub with its owner's yes, are under [Fleet versions](#fleet-versions).

## Administration

- The administrator Overview reports people, shared-agent questions, answer times, failures, Fleets and rooms for today
  or seven calendar days in the viewer’s time zone. Each agent asked counts once (including each @All target). It shows
  counts only, never questions, answers, room names or per-person activity. Answer times need five measured answers;
  older answers with no recorded time are excluded. Hub-assistant activity stays in the room message split.
- **Connected Fleets** lists each Fleet by its name with its owner under it. A row's menu has **Revoke…**: "It
  disconnects and everything it shares is withdrawn." Revoked Fleets fold under **Revoked (*n*)**.
  For a Hub administrator the menu also has **Shared agents** (分享的 Agent): the agents that Fleet shares, each with
  **Stop sharing** (停止分享). To share one again, its owner shares it again from the Fleet and allows people again.
  A revoked Fleet's old publications stay hidden even if it reconnects as a new Fleet. Reconnecting does not restore those shares; other active agents and their chats remain available.
- **Individual invitations** (個別邀請): **Organization sign-in name** → **Create invitation** → **Copy invitation**. It lets
  one named, eligible person connect a Fleet without being in an allowed group. Issuing it is the administrator's
  approval; it is bound to that person and this Hub, works for 10 minutes, allows one Fleet connection, and gives no chat or share rights.
- **Advanced: connect with a pairing code** is the older three-step pairing (make a code, the owner checks the
  fingerprint, the administrator approves). A refusal there names the owner: "*name* can't connect a Fleet right now:
  they aren't in the allowed groups, or they've been blocked from connecting."
- **Notices** (in **Settings → Notifications**): "When a new fleet connects to this Hub, you're told here. If you don't recognize it, revoke it." A Fleet
  that joined by code reads "Approved with a join code." Directory connection changes are
  listed there too and need **Acknowledge**.
- **This Hub** shows the Hub's name (**Hub name**, up to 60 characters) and what identifies it; **Edit AD connection**
  opens the directory settings.
- **How long a sign-in lasts** (登入多久有效) sets it.
  - **Sign people out after** (登入多久後要重新登入): from 1 hour to 7 days, default 8 hours.
  - **Or after this long without using the Hub** (或多久沒使用 Hub 就登出): from 15 minutes to 24 hours, default 1 hour.
    It can't be longer than the first.
  - A longer sign-in time applies to new sign-ins only. A shorter one also signs out anyone already signed in longer
    than it, counted from when they signed in. The time without use applies to everyone at once.
  - An open Hub page counts as using it, so the second limit applies only when no Hub page is open.
  - Saving is recorded in the audit log.
- **Check a person with the directory** (向組織目錄確認人員, People and Fleets): for someone who left or was disabled in the
  directory today. Find them by name or account among the people who have used the Hub (including someone already
  disabled or removed), then **Check with directory now** (立即向組織目錄確認). The answer shows on the card: "*name* can
  still use the Hub." (「*name* 仍可使用 Hub。」) or "*name* can no longer use the Hub and has been signed out."
  (「*name* 已不能使用 Hub，已將其登出。」). Administrators only; each check is in the audit log.
  Picking a person also shows **What this person can do** (這個人可以做什麼), read only: each ability (chat with agents,
  share agents, connect a Fleet, create rooms, use their own AI app) is **Allowed**, **Not allowed** or
  **Can't tell** (可以／不可以／無法判斷); connecting a Fleet while the allowed list is never on or paused reads **With a code
  or approval** (需加入碼或核准). Each ability lists every source that grants it (a role, an allowed-list entry, a named list, the
  first administrator) linked to where it is edited. Exclusions are shown, not edited here. It uses the Hub's last directory
  answer for the person and never asks the directory or signs anyone out; with no recent answer it says "No recent directory
  answer for this person, so this can't be shown yet. It appears after they next sign in." Hub administrators only.
- **Tabs**: Administration opens on **Overview** (總覽) where the Hub serves it. The seven tabs are **Overview**,
  **People and Fleets** (成員與 Fleet: who can sign in, Let members connect Fleets with join codes and invitations, checking a
  person, People search, the recommended version, Connected Fleets and manual pairing), **Teams** (團隊), **Permissions**
  (權限: Who can do what, then Roles and assignments and Allowed list), **Features** (功能: Rooms, Room assistant, AI apps, Preview page sharing, Test newly shared agents), **Shared links** (分享連結: every live preview link, while preview sharing is offered) and **This Hub** (這個 Hub: its name, the AD connection, How long a sign-in lasts, Email); a tab with nothing
  to show isn't shown. Older addresses (`?view=manage`, `groups`, `roles`, `allowed-list`, `email`) open the tab that now
  holds that card. The page title is **Administration** (管理) on every tab. Overview has **Today** / **7 days**, refreshes every minute, and its line under the
  range says it shows counts only. On a Hub nobody has signed in to yet it shows **Let members connect Fleets** instead of numbers.
  **See Connected Fleets** opens People and Fleets at that card.
- **Test newly shared agents** (測試新分享的 Agent, under **Administration → Features**, on by default): **Ask a newly shared agent one test question** (向新分享的 Agent 提出一個測試問題). Off, the Hub asks no test question by itself; owners can still use **Test this agent** on their own agents.
- **Preview page sharing** (預覽頁面分享, under **Administration → Features**, off by default): toggle **Let people share preview pages** (允許成員分享預覽頁面) and choose **Everyone who can sign in** or **Only these groups, teams or people**. **Longest time a link can last** (連結最長可以維持多久) is 30 days until changed; longer choices aren't offered, and lowering it shortens current links that would last longer. Turning sharing off ends all current links; limiting who can share ends only the links of people who can no longer share. Members who may share see **Share page** (分享頁面) in a preview of an agent's answer to them (inline ` ```html ` block or attached `.html` file, in 1:1 chats or group rooms — not another person's answer or an uploaded file), choose from 15 minutes to 30 days, and copy the link shown once.
  - **Where the links are**: the sharer's own under **Shared links** (分享連結) in the menu, everyone's under **Administration → Shared links** (who shared it, the page, the room or chat, when it was made and expires). Both have **Stop sharing** (停止分享).
  - **How long it works**: until it expires or is stopped, also after a Hub restart or upgrade. The link keeps its own encrypted copy of the page, so it outlives the Hub's retention time for the reply. It ends at once when the reply or its question is deleted, the sharer's account is turned off, they lose access to the room, chat or agent, or they may no longer share. Pausing the agent or signing out doesn't end it. A 1:1 link never outlasts the sharer's access to the agent.
  - **"This shared page can't be opened right now"** (目前無法開啟這個分享的頁面): the Hub can't check the sharer at the moment, usually because the directory doesn't answer. The link stays; try again later. Refusals when sharing are explained in the dialog (limit reached, over 8 MB, no permission, Hub unreachable).

## Fleet versions

Newer Hub features (rooms, agent posts) need a Fleet that is new enough. The Hub shows who is behind, and can update
a Fleet whose owner allows it (**Updating a Fleet from the Hub**, below).

- **Administration → Connected Fleets** shows, per Fleet, its **AgEnD version** (AgEnD 版本; "Unknown" / 不明 for a
  Fleet too old to report it), **Last connected** (上次連接: "Now" / 目前已連接 with a green dot, a relative time, or
  "Never" / 從未連接) and one state tag. A line above the list counts them — "*n* of *m* Fleets need an update." — and
  the **Needs update** (需要更新) chip shows only those.
- The tags, in this order (the first that applies):

  | Tag | Means |
  |---|---|
  | **Too old for rooms** (版本太舊，無法使用房間) | "This Fleet's agents cannot answer in rooms until it is updated." The same condition as "Needs an AgEnD update" on an agent in a room. |
  | **Needs update** (需要更新) | "This Fleet runs *x*; the recommended version is *y*." |
  | **Version unknown** (版本不明) | "This Fleet is too old to report its version. Ask its owner to update it." Counted as needing an update. |
  | **Up to date** (已是建議版本) | On the recommended version or newer, or none is set and nothing is missing. |

  They are plain tags: no red badges or counts.
- **The owner is told on the Hub.** A person whose own Fleet is flagged sees, after signing in: "Your Fleet "*name*"
  runs an older AgEnD (*version*). Some features here will not work until you update it. Open your AgEnD dashboard and
  press Update." (With several: "*n* of your Fleets run an older AgEnD.") Close it and it stays away for that sign-in;
  it comes back next time while still true.
- **In a room**, an agent whose Fleet is too old reads "Needs an AgEnD update · ask *owner*" (「需要更新 AgEnD · 請通知
  *owner*」), so people know whom to tell.
- **Recommended AgEnD version** (建議的 AgEnD 版本), the card above Connected Fleets: **Same as this Hub** (it follows
  the Hub as the Hub is updated), **A specific version** (checked on npm first: "Version *x* was not found on npm."),
  or **No recommendation** (the state before anyone sets it). Before **Save** applies it, the card says what it does:
  "*n* Fleets will be asked to update." A Fleet that is behind is told; its row then reads "Owner notified · *when*",
  or "Not notified yet" (too old to be told, or not online since). Nothing is updated without the owner.
- **The fix is the owner's Update**: on their AgEnD dashboard, the update banner's **Update now**, or Settings →
  **Updates**; in chat, `/update`.
- **Updating a Fleet from the Hub** needs its owner's yes first: on the Fleet, Settings → Hub, under Shared agents,
  **Let this Hub's administrator update this Fleet** (允許這個 Hub 的管理員更新這個 Fleet). Off by default; turning it on
  asks once; it is greyed out on a Fleet started by hand ("a failed update could not be undone automatically"). Then
  a behind Fleet's row has **Update** (otherwise "Owner updates it"), and above the list **Update *n* Fleets that allow
  it**. Each asks first and always installs the recommended version — to move people elsewhere, change the
  recommendation. The Fleet waits until its agents are idle (up to 24 hours), tells its owner before and after, and
  goes back to the previous version if the update fails. The row then shows one line: Waiting for the Fleet to
  connect · Waiting for its agents to be idle (with **Cancel**) · Updating… · Updated to v*x* · Update failed; back on
  v*y* (**Try again**) · Did not start (busy 24 hours, or offline 7 days) · The owner cancelled this update.
  A request waits up to 7 days for an offline Fleet to connect. **Cancel** reads **Cancelling…** until the Fleet
  confirms it stopped; an update that has already started cannot be cancelled. Changing the recommendation later does
  not change a waiting request's version; the row then offers **Update to v*x* instead**, which cancels the waiting
  request first and sends the new one. The Fleet still makes its own checks (the owner's switch, a published
  version) and can refuse; the row then says why. Older Fleets are always updated by their owners.

## Config keys

The Hub and membership keys both default off. Prefer the pages above to editing `fleet.yaml`.

| Key | Meaning |
|---|---|
| `hub.enabled` | This installation runs a Hub. Set by `agend hub init` or **Set up a Hub**. The Hub's own settings are written by setup and changed on the pages, not by hand: its address in **Settings → Hub → Hub address** on the Hub's computer, its directory and name on the Hub's Administration page. |
| `hub_member.enabled` | This Fleet may connect to a Hub. Connecting with the Hub address box turns it on by itself; the switch is **Allow this fleet to connect to a Hub**. |
| `hub_member.room_history` | Agents on this Fleet may read earlier messages in Hub group rooms they belong to (default `true`; switch **Let agents read Hub room history** in **Settings → Hub**). |

## Limits

| What | Limit |
|---|---|
| Fleets connected to one Hub | 256 |
| Fleets per person | set per group or per join code, 0–8 |
| Join codes | 8 live at once, 10 created per hour; 1–200 Fleets each (30 by default); valid 1 hour, to the end of today, or 7 days |
| An individual invitation | valid 10 minutes |

## Troubleshooting

- **The Set up a Hub card has no button.** Run `agend web` on the AgEnD computer and use the page it opens, or
  authorize this browser as an admin there or over the fixed public link.
- **After the Hub was restored from a backup, Fleets show "Connection needs attention" / On hold.** The backup is
  older than what those Fleets already saw (an upgrade's own changes or a later permission change). From this version a
  Fleet and its Hub settle it themselves: the Fleet reconnects within about a minute with its shares and grants. With an
  older Hub or Fleet: the Hub administrator changes something under **Administration → Permissions → Allowed list** and saves,
  then changes it back and saves again; the Fleets then reconnect by themselves. **Reconnect** or **Remove this
  connection** on the Fleet also works, but the Fleet joins as a new one and every shared agent must be shared again.
- **"Only Hub administrators can see this"** on Administration: you are signed in, but not as a Hub administrator.
- **After the Hub computer's clock moves back:** sign-ins and role checks are refused until the clock reaches the latest time the Hub had seen, then they work again by themselves. The Hub's log says until when. If the clock was wrong before and is right now, restarting the Hub usually ends the wait sooner.
