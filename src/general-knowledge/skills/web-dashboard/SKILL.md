---
name: web-dashboard
description: Where things are on the AgEnD web dashboard and what they do — signing in, the chat, Needs you, Fleet (org chart, live traffic), usage and the cache report, the Log, schedules, every Settings tab and control with its config key, and troubleshooting. Use it to answer "where is X / what does Y do / how do I Z" about the web.
roles: [general, worker, classic]
---

## How to use this skill

Look the question up in the index, then relay the short answer in the user's words. The labels below are the
English UI labels (the page also has 中文). Before you state a value the user configured (a limit, a switch), read
it: `get_fleet_config` shows fleet.yaml; this skill gives defaults. Never invent a control that is not listed here.
Never tell anyone to kill `wslrelay` or run `wsl --shutdown` (see Troubleshooting).

**Installed app:** Chrome or Edge’s “Install app” opens AgEnD in its own window. Its title bar follows the current page’s light, dark or custom theme, including Hub pages, and changes with the page’s appearance.

For how *you* look on the dashboard (theme, identity card, colour, widgets and ambient effects), load `web-appearance`.

## Index

| The user asks about… | Section |
|---|---|
| getting in, `/web`, codes, "Send me a new code", the public link, sessions, signing out, `/view`, guests | [Sign-in and access](#sign-in-and-access) |
| sending, files, buttons, polls, HTML/Markdown previews, sharing a page, 「引用」 quote, Subagents, activity steps, 「標註」, Files & changes, slash commands, `/status` sort and filter, Stop, history, copies in Discord/Telegram | [Chat](#chat) |
| two agents side by side, dock / float / pop out a pane, "quote into the other pane" | [Split chat](#split-chat) |
| the red badge, prompts, failed deliveries, desktop notifications | [Needs you](#needs-you) |
| "which agent did I ask about X", Ctrl+K, Ctrl+F in a chat, search results, filters | [Search](#search) |
| Ctrl+Z / undo / redo in a text box, "undo did nothing", "undo changed another box" | [Undo and redo](#undo-and-redo) |
| tasks, schedules, teams, org chart, live traffic lines, cache, Config tab | [Fleet](#fleet) |
| the sidebar list, filters, favorites, the row ⋯ menu, Chat / View / Log / Settings, an agent's Settings page, "back to chat" | [Finding an instance](#finding-an-instance) |
| subscription meters, plan badges, profiles, keep-warm, prompt cache, output speed | [Usage and the cache report](#usage-and-the-cache-report) |
| what an agent did step by step | [The Log tab](#the-log-tab) |
| any Settings control, AI accounts (connect, add, remove, keep alive, install / update a CLI), quota notices, Windows computers (Runtime) | [Settings](#settings) |
| "update AgEnD", the update card (「AgEnD X 可以更新了。」, Update when idle, Pick a time, Not now), `/update` in a chat, "can't update here", Fix it for me, pause windows and pin, update failed | [Updating AgEnD](#updating-agend) |
| AgEnD Hub (connecting a Fleet, join codes, the Hub's own pages) | load the `hub` skill |
| themes, cards, widgets, ambient effects (petals, click stars) | [Look](#look) |
| blank page, preview refused, link fails, signed out, "live" missing | [Troubleshooting](#troubleshooting) |

Addresses: the dashboard is served on the host at `http://localhost:<health_port>` (default 19280), on 127.0.0.1
only. Pages: `/ui` chat, `/ui/fleet`, `/ui/needs`, `/view`, `/settings`.

## Sign-in and access

**Getting a code (`/web`).** Only a fleet admin can — someone in the bot connection's `access.allowed_users`.
- Discord: send `/web` in the General channel (`/dashboard` still answers but is deprecated: it says so, then opens `/web`). A menu offers **💻 AgEnD computer: get a
  code** and, when `web.public_link.allow_public` is not `false`, **🌐 Other device (temporary public)**. Sent
  anywhere else, `/web` answers privately (DM, else an ephemeral reply) with the local link and a code only.
- Telegram: `/web` works only in the General topic ("/web works in the General topic — please use it there"). In a
  DM with the bot, `/start web` opens the same menu when one General is configured.
- On the host: `agend web` opens this computer's browser already signed in (#3270; on WSL it opens the sign-in page and you type the code it prints); `agend web --code` only prints a code.
- If the bot has no admins: "⛔ /web disabled — this bot has no fleet admins: … is empty."

**The code.** 8 characters shown as `ABCD-EFGH` (case and the dash don't matter), valid 5 minutes, single use; asking
again replaces it. 5 wrong tries use it up; 20 failures in 15 minutes pause sign-in for 5 minutes ("Too many wrong
codes — sign-in is paused for a few minutes."). The sign-in page is **Sign in to AgEnD** (登入 AgEnD): one field, **Authenticator or device sign-in code** (驗證碼或裝置登入碼) — the 6-digit code of an admin's own authenticator app, or an 8-character device sign-in code (in zh-TW the dashboard's code is always 裝置登入碼) — button **Sign in**. Its hint (S-117): opened on the AgEnD computer itself
(localhost), it says how to sign in again there — the desktop shortcut **AgEnD 儀表板** on Windows, `agend web` in a
terminal otherwise; from another device it says `/web` only while a chat is connected (a fleet whose chat is not
connected yet, or a web-only one, points at `agend web --code` on the AgEnD computer).
Under the box, **How do I open AgEnD on my phone?** (如何在手機開啟 AgEnD？, M-3251) lists the ways in, easiest first:
the temporary link (`/web` → **🌐 Other device**), a fixed link (a fixed public hostname in Settings → Access & security:
`/web` then opens the same address), then a private network such as Tailscale with a code from `/web`. A fleet with no
chat: **Allow connections from outside** (Owner verification, the authenticator app), the fixed link, then a private
network with `agend web --code`. Never "the computer's LAN address": the dashboard answers on 127.0.0.1 only, so a phone
on the same Wi-Fi needs one of those ways in too.

**Send me a new code.** On the sign-in page, for a browser that signed in before with a `/web` code or with a chat
admin's own authenticator code (remembered 90 days). The code arrives by DM. Not on a web-only fleet (no chat to send it to). Limits: one a minute and five an hour per browser; fleet-wide one per 20 s, 20 an hour.

**Local vs public link.** Local: the dashboard on the host itself (127.0.0.1; the address cannot be changed, only
`health_port`). Public: **🌐 Other device (temporary public)** starts a Cloudflare quick tunnel (an address under
`trycloudflare.com`), default 120 minutes (`web.public_link.ttl_minutes`, at most 480; `protocol` http2/quic/auto). With a fixed
hostname (named tunnel, `web.public_link.hostname`) the minutes go up to 10080, or `0` = no expiry, and
`web.public_link.auto_open` reopens the link after AgEnD starts for the admin who last opened it (nothing posted; sign-in
still needs a code).
Close it with **Close public link** → **Close link (signs public browsers out)**, `/web revoke`, or let it expire.
Over a public link (temporary or fixed) a fleet admin has the dashboard as reached directly (M-3278, the user's decision):
schedules, teams, the task board, the Office editor, preferences and pins, Settings → Access & security (Guests, Web
authority, sessions, the link itself), **Retry now** and **Close public link** — including confirming a change that opens
a link, as the settings role allows — and also secrets and tokens, Settings → Hub (setting up a Hub, its directory and
addresses stay on the AgEnD computer itself), Runtime and Windows CLIs (downloading the Windows Runtime package and
copying its install command stay on the AgEnD computer: a Runtime connects to it, never through the link), connecting AI accounts, installing and updating CLIs,
updating AgEnD, an agent's Files & changes, custom CSS, the app icon, mods, `/raw` and `/save`. An admin there also has
**Open beside** (split chat; its layout is kept as on the dashboard reached directly), the **Subagents** row and the chat's
activity steps (and **Show thinking** when it is on). Two technical limits stay: no live stream on a temporary link (the
page polls; the fixed address streams for an admin session, at most 8 at once) and 95 MB a file. Guests and read-only sessions are unchanged. HTML previews work over it through a second tunnel
of their own (`web.preview_on_public_link`, default on). With a fixed hostname, **Preview address**
(`web.public_link.preview_hostname`, M-3814) puts them on a second route of the same tunnel instead: Cloudflare → the
tunnel's Routes → Add route → Published application, that name → `http://127.0.0.1:<preview port>` (web port + 1). It
must differ from the dashboard's name. **Check preview address** proves it while the link is open. Then no temporary
preview address is opened, so Cloudflare's 429 limit no longer applies to previews.
HTML previews cannot load from the network; Settings → Web dashboard → **HTML previews may load libraries from cdnjs /
jsDelivr** (`web.preview_cdn`, default off) allows scripts, styles and fonts from cdnjs `/ajax/libs/` and jsDelivr `/npm/`
only — those requests leave the machine. The preview panel steps between a page's versions (‹ v2/3 ›, **Changes**),
lists every page (**Pages (N)**), shows a page at phone or tablet width, and goes full screen.

**Sessions.**
- Local: 48 h from sign-in and 48 h unused (`web.session.local.absolute_hours` / `idle_hours`, 1–720). Background
  polling and the live stream don't count as use. Sessions survive a fleet restart.
- Public link: as long as the link, at most 8 h (never longer than the account's own limit: `web.session.local` for
  an admin, `web.guests.session` for a guest), 30 min unused, and they end when the link closes.
- At most 8 sessions; the least recently used is dropped.
- The session menu (sidebar): "Signed in · …", "Ends by <time> at the latest, or after <span> unused", your role
  (Owner ✓ / Admin · not verified / Guest / Read-only) and, for an admin, **Manage devices** → Settings → Access & security →
  Devices & sign-in, which lists every signed-in device with **Sign out** and has **Sign out everywhere**. On a chat fleet an
  admin signs out their own devices and any guest's or read-only one, not another admin's.
- `/web revoke` (in chat) signs every browser out, withdraws an unused code and closes the public link.

**`/view` without signing in.** `web.view_access`: `open` (default) or `session`. With `open`, anyone who can reach
the local address sees every instance's live terminal (for Claude Code with its earlier conversation, as below) and the roster (status, context %, model, effort, backend,
tags, name, description, avatars, cards) and the usage meters — read only; editing says "Sign in to edit". Over a
public link `/view` always needs sign-in.

**Guests (#1920, #2348).** Off by default: `web.guests.enabled` (or Settings → Access & security → Guests). Then someone
who is not a fleet admin gets a code privately, by sending `/web` or from an admin's **Send sign-in code**, and signs in
as their own Discord or Telegram account. What a guest sees:
- **With explicit grants** (`web.guests.grants`, set in Settings → Access & security → Guests): exactly the agents an
  admin granted that person, nothing else (default deny once the key exists). The admin picks the person from people
  AgEnD has seen writing to an agent, ticks their agents (or ClassicBot rooms, #2667), saves (giving access or more agents waits for a fleet admin in
  General; taking away applies at once and ends their sessions), then presses **Send sign-in code**, a DM, never a post.
  Each code sent and each change to someone's access is in the event log (`guest_code_sent`, `guest_grant_changed`),
  shown to admins under **Recent changes** in that section (no agent's Log tab shows them).
- **Without grants** (before an admin saves the first one): the agents they can already use in chat: their connection's
  fleet topics and General (an `open` connection: only `web.guests.open_instances`), their own Telegram private
  ClassicBot room, and ClassicBot group rooms while their membership is verified, minus any `web.guests.narrow`.
  **Start from today's guests** turns that into grants.

**Who can use, on an agent's page (M-3734, #4459).** Each agent's page (and a ClassicBot room's) has a **Who can use**
category (「誰能用」), before Permissions. It lists and edits the same two records, with no permissions of its own:
- **Web guests:** everyone whose grant names this agent, each with their level, **Add a person**, **Chat | Trusted** and
  **Remove**. Each change writes that person's grant in `web.guests.grants`, the same data as Settings → Guests, under the
  same confirmations. Before any grant is saved, the list is read-only and offers **Start from today's guests**.
- **Hub:** whether the agent is shared on the Hub and, when it is, **Choose who may ask on the Hub**. That button opens the
  Hub's own page (people or AD groups, each until a chosen date), which only opens where the Hub can be reached (today, the
  internal network). The Fleet itself never reads or changes who may ask.

Fleet admins can always use every agent. Who can talk to the bot in Discord or Telegram (`allowed_users`) is unchanged.

Guests can filter their granted agents and rooms, change sorting, and use **Custom** (「自訂」) for detailed or compact
rows and a compact row's display name or instance name. Choices belong to that guest's account, including over the
public link; they never change the host's preferences. Desktop and phone keep separate density choices and share the
compact-name choice. The phone drawer puts Filter and Custom together at the top, as the admin's does.

Discord mentions in shared-channel messages they may read use that channel's cached names. Guests' own messages and
private-room replies do not look up names; other servers and unreadable channels stay private. An unknown name still
shows as `@user`, `@role` or `#channel`.

They can chat there unless `web.guests.chat` is false, run only the commands the command table lets anyone run in that
agent's channel (on the web: `/ctx`, `/steer`, `/btw`, `/cancel`; anything else is refused), open the usage panel, and the
agent sees them as `@web:g`. A guest's app has no Fleet, Settings or Needs you. Each person is **Chat** (the
default) or **Trusted** (#2855, `level: trusted` on the grant; Chat → Trusted waits for a fleet admin): a Trusted guest
also gets a read-only **View** of those agents (no typing; 2 reads a second, 2 agents at once; for Claude Code with its earlier conversation) and **search** of the chat
messages it can already see (6 a minute, 20 results; no messages between agents, tasks or settings). To invite someone: turn it
on, grant them their agents in Settings → Access & security → Guests, and press **Send sign-in code** (or tell them to
send `/web`). An admin has the Guests section over the public link too (M-3278). **Guest sign-in length** there (M-3276,
`web.guests.session`): signed in at most 1–720 h (default 12) and signed out after 15–43200 minutes unused (default 120),
the same bounds as an admin's own sign-in and never longer than it on this computer (over a link, the link's limits too);
longer waits for a fleet admin, shorter applies at once.

**Web authority (#1939).** A signed-in fleet admin's browser can speak as their own Discord or Telegram
account.
- **Signed in with a private /web code (M-3277).** A code sent to the admin privately (a DM, Discord's private reply when
  DMs are closed, or Telegram's `/start web` DM) makes the browser **Verified** at once, with no card. The same DM gets
  "*browser* signed in with the code sent to you, and is verified until …" with **Not me**, which signs that browser
  out. With no DM, General gets one line with no details: `/web revoke` if it wasn't you.
- **A guest's private /web code (M-3651)** makes the guest's browser verified as that account, for identity only. The
  same DM gets "*browser* signed in as a guest … verified as you until …" with **Not me**, and the session menu says
  **Guest · Verified until …**. Agents still see `@web:g`; the receipt says `authority.kind: web-guest` naming the
  account, which is who it is and never a go-ahead or an admin's authority. A guest never gets a card: once it runs out,
  send `/web` again. The switch, **Only this computer**, the link options and **Revoke web authority** end it as they
  end an admin's.
- **Codes that don't verify:** `agend web --code` on a fleet with a chat connection.
- **Otherwise** (and to re-verify once the authorization runs out) the one row under the composer (bottom left, before the Enter hint) says **Not verified · Authorize**; the
session menu says **Not verified · Authorize this browser**. Pressing it
sends a card to that account's DM, saying which browser (device, on this computer or the network, when, until when), with
**Confirm** and **Not me**. A card left for 5 minutes is marked expired on the card, and the line offers Authorize
again. Confirm within 5 minutes and the session menu says **Verified · speaks as you until …**; the composer's row says
just **✓ Verified**, with the until-when in its tooltip, its accessible name and a tap. That
browser's messages then carry the account's authority in their delivery receipt for `max_session_hours` (default 48).
Not me signs that browser out, also after Confirm, from the same card. The card, and its expired and ended texts, also
offer the other way: sign in again with `/web` (a private code verifies at once). At most one card waits per browser, and 3 an hour
per account. Never for a guest. Over the admin's own named link (#2453) only with **Also over my named link**
(`named_link`, on by default since M-3277; `named_link: false` turns it off); over the temporary public link `/web` opens while **Also over the temporary public
link** is on (`quick_link`, on by default since #2819, §0.3; `quick_link: false` turns it off). That authority ends with the link, and the card says "over your named link"
or "over the temporary public link". When a browser can't be authorized, the line says why (with a link to Settings when the switch, "Only
this computer" or the named-link option is the reason). Settings → Access & security → **Web authority** (`web.verified_authority`, on
by default) has the switch, **Only this computer can authorize** (`loopback_only`), **Also over my named link** (shown
with a fixed hostname), **Also over the temporary public link**, the hours, the authorized sessions, and **Revoke web authority** (or `/web revoke`). Every change
there applies at once, except turning a link's option on: a General or the host confirms that, never the browser asking.
Agents then see that browser's messages as `@web:v` and check their receipt like a Discord or Telegram message.

## Chat

A message to a paused agent wakes it through the same delivery path as Discord/Telegram, including ClassicBot. The composer shows **Waking…**; a refused wake explains why, keeps the draft/files and offers **Retry send**. No automatic resend. Stopped agents still require Start. Upload/history/Cancel do not wake agents. Existing guest/public-link send permissions are unchanged.

**Scrolling back (M-3272).** A chat opens with its newest messages. Scroll to the very top and the 100 before
them load; nothing loads before you get there. Past each agent's newest 500, they come from the host's archive
(`workspaces/<agent>/web-chat-archive/`, kept per `web.chat_archive.retention_days`; unset: kept forever).
- **Archived messages:** text, author, time and their files and pictures (M-3281: kept in the archive's `files/`; every
  agent's together within **Settings → Web dashboard → Archived chat files**, 5 GB by default, `web.chat_archive.files_max_gb`;
  past it the oldest go first and the message shows the file as "no longer kept"; lowering the limit asks first, naming
  about how much goes); a reply's buttons and poll are shown but read-only.
- **At most about 1,000 messages are on screen.** Scrolled far back, the newest end is set aside, and it comes back as you
  scroll down. **Jump to latest** (↓) returns to the live chat at once; sending a message does too.
- **Search hits and pins** open the page around the message, however far back it is.
- **Admins only** (over the public link too); a guest sees only the chat's newest messages, as before.

A web message the server accepted but could not deliver shows **Resend** on its failed bubble. Its sender can send it again there: the same bubble keeps its quote and attached files. If a quoted message or file is no longer available, it stays failed and explains how to write a new message. Needs you keeps the failed delivery while it is being resent and clears it when delivery is confirmed.

**Sending.** Type and press Enter. A message sent while the agent works waits its turn; `/steer <text>` goes into
the current turn, `/btw <question>` asks a side question. **Stop reply** (or Esc) interrupts the reply and drops
queued messages. While the agent works, "*name* is working…" and **Stop reply** sit in a bar above the message box; the
bar and the box keep one size as the agent starts and stops, so the conversation does not jump (#3651, #3724). Text is capped at 16,384 characters; a paste over 4,000 characters becomes a `pasted-….txt`
attachment (its chip has **As text** to undo that).

**Ticks** under your message: ◷ waiting behind another message · ✓ handed to the agent · ✓✓ the agent has it ·
! not delivered · ⊘ dropped by Stop. There is no "read" tick. **Reactions** (#2305): an agent may answer a message that
only acknowledges ("OK", "thanks") with an emoji under the person's bubble instead of a reply — live, kept after a
reload, also on the message's Discord/Telegram copy when the fleet posted one; it counts as the turn's answer.

**Files.** 📎, drag and drop ("Drop files to attach them") or paste. Up to 5 files, 50 MB each, 100 MB per message
(`web.upload_max_file_mb` / `web.upload_max_total_mb`, 1–500; over a public link at most 95 MB per file). The type is
read from the bytes: PNG/JPEG/GIF/WebP are photos, PDF a document, UTF-8 a text file; anything else (archives,
binaries, `.html`/`.svg` and other markup) is stored as **download-only**. The agent receives the path in its
workspace `inbox/`; an unused upload is deleted after 30 minutes.

**Previewing a file from a reply.** After editing code, use `reply` with `previews: [{path: "src/app.ts", line: 1000, endLine: 1002}]` and explain the change in `text`. A web administrator gets a Preview button that opens the current file with those lines highlighted; images use the image viewer, Markdown and PDF use the preview panel. Paths are relative to your own working folder, with no `..` or symlinks. Guests cannot use it, and General/coordinator working folders are unavailable. Discord and Telegram get plain `path:line` references. Local CLI callers use `agend-agent reply "Changed." --previews '[{"path":"src/app.ts","line":1000}]'`. Previews of files on a paired Windows computer aren't available yet. Nothing runs or changes a file when previewed.

**Replying to a message (#2272).**
- **How:** the ↩ on hover, a right-click (Reply / Pin / Copy text / Copy link), a swipe left (as in Telegram; a swipe right still opens the drawer) or long-press on a phone, or R on a focused message. A bar above the composer shows what is answered; ✕ or Esc cancels.
- **The sent bubble** shows the quote, and clicking it jumps to the original.
- **The agent** gets `(reply_to: "…")`, exactly as from a Discord or Telegram reply, read by the server from the quoted message (one line, at most 500 characters). Nothing new for guests: they reply only to what they can see.
- **The channel echo** quotes only a message that was already in that channel.

**Pinning a message (「釘選」, M-3271).** Right-click a message (long-press on a phone) → **Pin** (「釘選」); again →
**Unpin**. The chat's header then shows **📌 N**; on a phone it is the **Pinned messages · N** tile in the ⋯ sheet. It
opens the list, newest first: click a row to jump to the message (flashed), × to unpin. Pins are kept on the host per
agent (`web-pins.json`), at most 50 per agent, and sync to every admin device. Each pin keeps a copy of the message
(text, author, time, file names), so a message that has left the chat's 500-message window opens as that copy. Admins
only: guests see no pins; an admin over the public link has them too (M-3278). Removing an agent removes its pins.

**Quote a passage (「引用」, M-2789).** Select text inside one message: a **Quote** button (「引用」; on a phone **Quote
selection** / 「引用選取的文字」) appears below the selection. It puts the passage in the message box as `> ` lines with
the caret on the next line for your answer; repeat for more passages. Nothing is sent until you send.

**Images.** Click one to open it full size (zoom, drag, previous / next). In a fleet chat the viewer has **Annotate**
(「標註」, #3727, alpha): pen, box, arrow and text (keys P / B / A / T), four colours (1–4), **Undo** / **Redo** / **Clear**,
mouse, pen or finger; **Quote to agent** (「引用給 Agent」) puts the marked-up picture in the message box as a new PNG
(`<name>-annotated.png`) and starts a reply to the message it came from. The original file is never changed; it is drawn
in the browser only. ✕ or Esc closes without sending.

**In replies.** Images inline; video and audio play inline; Markdown, CSV, JSON, code and text files get a **Show**
card (200 lines, then "Show all … lines"); other files download. Code blocks have a language tag, **Wrap** and
**Copy**, and fold after 30 lines. Each reply has **Copy this reply**. Markdown: headings, lists, quotes, bold/italic/
strike, links, and tables (header row plus separator, alignment, up to 20 columns). Discord mentions show as names;
a Discord server emoji (`<:name:id>`) of the fleet's servers shows as its picture, and any other (or one whose picture
can't load) as `:name:`. Unicode emoji are drawn by the system's colour emoji font under every theme font (boxes on
Linux mean no colour emoji font is installed). A bare URL is a link, also right after CJK text or
full-width punctuation (it ends at the first one, #3716). There is no @-autocomplete in the composer.

**Subagents (#3516).** When Claude Code runs child agents, a read-only **Subagents** (「子 Agent」) row in the chat lists
them: "N running", "N finished", "Main Agent task: …" (up to 16 recent). A fleet admin sees it over the public link too
(M-3278); guests never.

**Activity steps (#3709, #3738, alpha).** For a fleet admin, an agent's work shows in the chat: while it works, one live
line above where its reply will come (the current step · N tools · elapsed; grok says **Reasoning…**, **Running a
tool…** and so on); opened, the steps, newest in bold; once it replied, one line **Tool history · used N tools** above
the reply. **⋯ → Show activity** turns it on or off for you; **Show thinking** is off by default. It follows the agent's
**Tool progress** (Off shows no block). An agent whose steps aren't readable here (muse, opencode, kiro) gets only the line
"This agent's steps are not shown in the chat; this line only says it is working." Codex has the block: its steps come from its
rollout file, one step per action; its own reasoning is encrypted and never shown, so **Show thinking** has something only when the
model wrote a summary.

**Files & changes (#3153, #3160, alpha).** An agent's **⋯ → Files & changes** opens the folder it works in, read-only
(secret-looking files such as `.env` and keys are hidden): tabs **Changes** and **Files**, **Refresh**. **Follow
agent** shows the file a local Claude Code or Codex agent is reading, editing or searching as it works; scrolling or
choosing a file pauses it (**Paused · Resume**). **Files** leaves out what git ignores, except the agent's `soul.md` at the
folder's top (marked "ignored by git"). **Show git-ignored files** lists the rest too (`node_modules`, build output…), each
marked; secret-looking files stay hidden.

**Buttons and polls.** An agent's reply can carry up to 10 buttons ("Choices"); a click shows as a 🔘 chip and the
agent receives `[button] <label>` (with `(value: …)` when it differs). Buttons expire after 24 h ("Expired — reply in
text"). Polls show "Poll", "Time left", "🗳 N answered"; voter names only when it closes.

**HTML and Markdown previews.** A Markdown file opens in the side panel as **Markdown preview** (#3155). An agent's ` ```html ` block or `.html` file gets a card: **Preview**, **Stop**, **Download**,
**Open in panel** (side panel: **Page** / **Code** / **Reload** / **Close**). Previews need a one-time opt-in, **Allow
HTML previews** (also in Settings → Preferences); it is a host-wide preference, and you still press Preview each time.
The page runs in a sandboxed frame on a second port (`health_port + 1`, default 19281). "Never preview HTML on this
device" turns it off for this browser session. Cards are at most 1 MiB; a cut-off block says "Truncated — ask the
agent to send it as a .html file." **Share page** (in the panel, #2911) makes a time-limited link to that one
page for someone without a sign-in — 15 minutes, 1 hour, 8 hours or 24 hours; **Stop sharing** ends it, and Settings →
Access & security → **Shared pages** lists the live ones.

**Slash commands** (the **Commands** palette): `/ctx`, `/compact [instructions]`, `/clear` (asks first), `/model
[name]`, `/backend [backend] [model] [effort]` (asks first), `/effort [level]`, `/cancel`, `/btw`, `/steer`, `/pause`,
`/wake`, `/save <file>` (not for a guest on a public link; an admin session there may, M-3278). Anything else: "Not a command here — Enter sends it as a message."
`/backend` also works in a ClassicBot room, on web, Discord and Telegram, for an admin of that room. Choose the backend,
then its model and effort, and confirm. Nothing changes before confirmation. Each backend's saved account settings
are kept; a stopped room stays stopped. For a restricted room, the confirmation explains guard coverage: an uncovered
backend or version runs with its normal permissions; contact approval still applies.
At 70% context, quick actions **Compact** and **Clear…** appear. `/raw <text>` (an admin session, the public link's too since M-3278; never a guest there) passes text to the CLI
unwrapped.

**The `/status` report (M-3943).** An admin's `/status` in the web chat is a table: Instance, Backend, Profile (the
credential profile: its name, `default` for the shared login, `invalid`, or `-` without profiles), Model, Ctx, Effort,
State. Every column header opens a menu: **Sort A to Z** / **Sort Z to A** (click again to unsort; numbers by value,
blanks last, Latin before CJK in both languages), **Filter by value** with **Select all** and a box per value, and **Clear
filter**. Filters on several columns combine; a sorted column shows an arrow, a filtered one a sliders mark. The count
reads "Showing N of M", and **Clear sort and filters** resets everything. The choice is saved in this browser
(`agend.reportColumns.status`), so it survives a reload and the next `/status`; if the columns change, it starts clean.
On a phone the header is hidden, so the same menus open from a row of column buttons above the cards.

**On a phone (M-3115).** Inside an agent's pages (chat, View, Log, Settings) there are no bottom tabs. **‹** at the top
left goes back to the agents and shows the **Needs you** count, and **⋯** starts with **Go to: Needs you · N / Fleet /
Settings**, then this chat's items, and ends with **✓ Verified** when this browser is verified (the line under the box no
longer says only that). A new Needs-you item for another agent shows a short toast. The composer is one row: **＋**, the
box, a context ring (from 50%, amber from 70%; tap it for `/ctx`), one **model · effort** picker (opens `/model`; the
backend stays in the agent's Settings), and Send. While the agent works and nothing is typed, Send is **Stop**; typing
turns it back into Send and moves **Stop reply** into the thin status line above the box. Past 70% context that line
shows **Context N% used · Compact · Clear…** with **✕** to hide it for this tab. **Latest** is a small round button at the
bottom right with a count badge. A desk is unchanged.

**History.** The server keeps the last 500 messages (about 1M characters) per instance in its workspace
`web-chat.json`; the page loads the last 200. There is no "load older". After a restart, buttons and ticks are not
restored; files that can't be served again show as unavailable.

**Copies in Discord/Telegram (web echo).** For a fleet topic instance, each web message is also posted to its topic as
`🌐 web · <name>: …` (the first 500 characters plus attachment names; longer text says "(full text in web chat)").
Turn it off with Settings → Chat & connections → **Web echo** (`web.echo_to_channel`). ClassicBot rooms: per room,
`classicBot.yaml` `channels.<key>.web_echo` (Settings → Chat & connections → ClassicBot → the room → **Web echo**). Since 2.2.5
(#2054) a room echoes by default: an unset room follows `web.echo_to_channel`, `web_echo: false` keeps it off and
`web_echo: true` keeps it on. Before 2.2.5, a room echoed only with `web_echo: true`.

## Split chat

Alpha (#3637, #3689, #3702, #3707). On a computer whose window is at least 1200 px wide, two agents side by side:
- **Open it:** the chat's **⋯ → Split chat** (「分割對話」), the **⋯** beside another agent in the sidebar → **Open
  beside** (「在旁邊開啟」; **Replace: *name*** when two are open), dragging an agent from the sidebar onto a pane (drop on
  an edge: **Dock left / right / above / below**; in the middle: **Replace this pane**), or Ctrl+\ (⌘\ on a Mac).
- Each pane is a whole chat with its own box and **Chat / View / Log / Settings**; the one you work in says **Active**
  (「目前」) and gets the sidebar, text size and usage. Ctrl+Alt+\ (Ctrl+⌘\) moves between panes.
- **The divider** drags (or takes the arrow keys) to resize (**Resize chat panes**); a double-click on it, or the pane
  menu's **Reset to equal halves**, makes the panes equal again.
- A pane's **⋯** menu, grouped Pane / Agent / Appearance / Delete: **Side by side** or **Top and bottom**, **Free floating
  pane** (「自訂移動」: a window you move and resize, also from the keyboard: arrows, Shift for bigger steps, Enter, Esc),
  **Swap positions**, **Focus the other pane**, **Split chat**, **Pop out into a separate window** (「彈出成獨立視窗」:
  the draft goes with it; a blocked pop-up leaves the pane and draft as they were), **Model and effort…**, **Close this
  pane**.
- **Quote into the other pane (*B*)** (「引用到另一格（*B*）」) appears next to **Quote**: the passage goes into the
  other agent's box. From the image editor, **Quote to *B*** puts the PNG there too.
- A narrower window shows one pane with a tab per agent; phones keep the single chat. Guests have no split chat; an admin
  over the public link has it too (M-3278).

## Claude model switch observations

The instance card and Details → Runtime show a localized original → fallback line with turn/session scope. Details keeps the configured model, current session selection and last served model separate. The Log has a typed switch step, and assistant steps can show their served model. These are metadata observations, not final-answer or policy guarantees.

Needs you gets one item per new confirmed main-thread switch. Repeated blocks and resumed history do not announce it again; a fresh response returning to the configured/original model removes it. AgEnD does not switch models, restart the agent or change safeguards automatically. Intentional `/model` and next-spawn failover are separate; unresolved default/plan aliases are not guessed. No prompt, answer or refusal explanation is copied into the observation.

A signed-in web account is identifiable for contact permissions even before the browser is verified.
A host code on a chat-connected Fleet does not name a chat account. An approved device without a
bound account also does not inherit the approving browser’s identity; use the account sign-in or the
supported host sign-in path, rather than treating dashboard access as account recognition.
**Revoke web authority** stops that browser from giving go-aheads, but leaves it signed in: its
messages still identify the account for contact permissions. For a lost device, use that device’s
**Sign out** or **Sign out everywhere** to end account recognition as well.
Its messages and reply-button choices still carry no go-ahead authority until verification; a known
account is not a verified approval. Unidentified sources remain unknown. Older retained unknown origins
cannot be inferred from today's session: on today's flow, a verified managing administrator can use the sending
Agent's **Permissions → Clear retained origin**, accepting the current conversation as their own work. This is
an explicit audited reset, not an automatic repair; existing contact applications are not replayed.
Needs you's contact card and the refused contact response name this recovery path. Once the same-card flow is on, each
request is decided on its own card instead: Clear retained origin is gone, and that section reads **Retained origin
(history)**, with its earlier clears kept in History.

## Needs you

`/ui/needs`, the sidebar row **Needs you** with a count, the phone tab of the same name, and "(N)" in the browser
tab title. Items, grouped by instance, oldest first:
- the CLI waiting: "Permission needed", "Dangerous command waiting", "Waiting to connect its AI account", "Waiting at a dialog", "May be
  waiting for input", "Waiting at its terminal", "Not responding", "Exited";
- the instance: "Paused: AI account not connected", "Crashed", and a confirmed Claude model switch (safeguards, availability, or a different served model with cause unknown);
- deliveries from the last 24 h: "Could not confirm delivery", "Delivery failed" (source → target · kind). Only messages someone must act on: AgEnD's own notices and broadcasts are left out, and a row whose later proof arrives (the CLI's own record shows the message taken) clears itself.

"Asking you a question" is a kiro V3 question card, posted to the instance's chat with a button per answer and a box
for answering in words (on Discord/Telegram: reply to the post); an MCP input request offers Decline / Cancel and is
filled in at the terminal (View).
Claude Code's usage-credits prompt ("Fable 5.2 now uses usage credits", before a turn on a model the plan bills to
usage credits) is "Waiting at a dialog": AgEnD never answers it (its default, and Esc, switch the model), and a signed-in
administrator picks one of its own choices on the card; a choice that may spend credits asks to be confirmed first.
A prompt shows its own answer buttons (first answer wins); a delivery has **Acknowledge** (clears it everywhere);
A held contact request (an agent or ClassicBot room asking another agent, waiting for approval) is shown in one of two
ways, depending on whether this fleet has the same-card approval flow (M-3736; off until it is turned on):
- **Today's flow** (the same-card route answers 404): only a verified administrator sees the request, with **Approve
  once** / **Decline**. A browser not yet verified (Authorize this browser not done, or run out) sees one line instead
  — "N contact requests need a verified browser" with **Authorize this browser** (or why this browser can't be
  authorized here) — the count only, never who or what; once the account confirms in its DM, the requests replace the
  line.
- **The same card** (once turned on): every recognized administrator who manages the target sees the same card, before
  verifying too — "*Agent* wants to contact *Agent*", one line with the reason and its scope ("Continue = this request
  and its follow-up contacts only." for a new request, "Approve once = this one request only." for an older one), and
  **What it asks** folded (the message, who asked, where replies go, the times). Its buttons are **Continue (with
  follow-ups)** (or **Approve once** for an older request), **Set allowed contacts…** (it opens "Set allowed contacts for these
  people" — or "for this person"), **Decline**. After a
  decision the line says what happened ("Continued · Forwarded to *Agent*."). Not verified: the buttons are off, with "Authorize this
  browser to decide." and **Authorize this browser**; verifying decides nothing — the card is read again and then one
  click on a button decides. A request decided elsewhere, or a decision whose answer was lost, is read again and shown
  as it is now (never sent twice). Fleet → **Authorizations** lists the same cards. If the dashboard can't tell which flow
  is on (signed out, refused, the server unavailable), it says so with **Try again** instead of falling back.
The same on the public link.
"Paused: AI account not connected" and "AI account needs connecting" have **Connect account** when the dashboard can run that login (#2233), in the group **AI accounts**; every item has **Open chat**. **Notify me on this device** (Turn on / Turn off) gives desktop notifications while the
tab is hidden — per browser, not on phones or plain-HTTP addresses. Config: `needs_you.live_message` (default on),
`needs_you.dm` (default off), `needs_you.task_board` (default off: the task board's cards waiting
for you — set `true` to list them).

**Install as an app** (安裝成應用程式), under **This device** below the notification row: in Chrome or Edge on the
AgEnD computer (localhost) or an https address the browser trusts, **Install** opens the browser's own install dialog,
and AgEnD then opens in its own window from the Start menu, Dock or home screen. Safari on iPhone/iPad says "In Safari,
tap Share, then Add to Home Screen". A plain `http://` LAN address says to open it through localhost or `https://`.
Already running as the app, or a browser that offers no install: the row isn't shown. Nothing is stored for offline use
(the app's service worker caches nothing; signing out works as before).

Held Hub one-to-one questions offer **Close this question** (不處理這題), including an uncertain hold
without **Try again**. A verified administrator who manages that Agent confirms in the dashboard; the Hub then
marks it not answered for the asker and the item clears only after acknowledgement. An existing Hub answer is
preserved. Closing is final: the same message cannot be retried, but the asker may send a new question. Closing does not resend the question or stop work already running. Offline or unsupported Hubs leave
the item in place and explain what to do. **Try again** remains a separate action that can deliver the question.

**Notices** (#2910): on a fleet with no chat connection, what General would have posted (a version's new features, a
restart, a sign-in) is listed on the **Notices** page in the sidebar ("What General would have said"; **New**, **Open
chat**).

Hub-page sharing changes also appear here, even on a Fleet with a chat connection. An administrator can use
**Undo** on that notice for 24 hours, including after a restart. Undo reverses the unchanged rows of that one
request; rows changed since then are skipped. Turning off **Let me share agents from the Hub page** in
Settings → Hub stops new Hub-page changes and its agent list, while existing shares and notice Undo remain.

## Search

The sidebar row **Search** (under Needs you, with "Ctrl K" / "⌘K"), **Ctrl+K** / **⌘K** anywhere, the header's 🔍 when
the sidebar is hidden or on a phone; **Ctrl+F** in an agent's chat opens it narrowed to that agent (elsewhere Ctrl+F is
the browser's find). Not the sidebar's **Filter** box (that filters the agent list). It searches every agent's chat as
the fleet recorded it, messages between agents (send_to_instance, delegate_task, report_result, broadcast) and Task
Board tasks — never a CLI's own transcript (that is the Log). Results come as you type, grouped by agent, newest
first, badged Chat / Message / Task; 1–2 character words work (alone: the newest 5,000 entries, said in the dialog).
↑↓ / Enter / Esc / click outside; **Filters**: agent, team, time, kinds, **Only mine**; recent searches when empty.
A chat result opens the chat at the message (flashed); a message between agents, a task or a chat row the history no
longer keeps opens as the index's copy. Admins, over the temporary public link and on a phone too; a Trusted guest (#2855) searches only its own agents' chat messages it can see. Config: `web.search.enabled`
(default on, off everywhere), `web.search.public_link` (default on; false keeps it off the public link), `web.search.retention_days` (unset and 0 = no age limit; 1–3650 days; daily prune still caps at 300,000). Secrets are masked; a hidden `cross_instance_visibility`
agent's messages are not found. "Search is off or not available": `web.search.enabled: false`, or the index could not
open (the fleet log says why); "Still indexing": the first fill after an upgrade.

## Undo and redo

Every text box has its own undo history (#2342): **Ctrl+Z** undoes, **Ctrl+Shift+Z** or **Ctrl+Y** redoes (**⌘Z** / **⌘⇧Z** on a
Mac), only while typing in a box. Undo never changes another box (the browser's own stack is page-wide). Typing undoes a
word (or a pause) at a time; an IME composition is one step. Undoable too: a Tab-completed `/command`, Put back, As
text, a recent search picked, the filter's Esc/× clear, a status-emoji pick, a widget example, a restored CSS version
(a colour swatch is a choice, not text: it starts the hex box afresh). The browser's own Edit-menu Undo goes through the
same history; its Redo is offered only after its own undo (use the keys). Not undoable on purpose: a sent message (never back into the composer), text cleared after Add/Send,
values reloaded after Save. Password fields keep the browser's behaviour.

## Fleet

`/ui/fleet/<tab>`: **Tasks**, **Schedules**, **Teams**, **Org chart**, **Cache**, plus a **Docs** link
(`/ui/fleet/config` leads to Settings → Shared agent settings: each of its settings lives in Settings, #2347).
On a phone (#4453) Fleet's header is two rows: ☰ and the page's name, then every Fleet tab (Tasks, Schedules, Teams,
Org chart, Cache, Usage, Authorizations, Host health) as an icon across the width — tap one; its name is the icon's
label for a screen reader. On a very narrow phone (under 352 px) the icons are two rows of four. Nothing scrolls off.
The sidebar's **Fleet** (zh "Fleet 概覽", at the top) and the phone's Fleet tab open the Fleet tab this device used last
(`agend_last_fleet_tab`; the Org chart the first time). The sidebar has no separate Fleet (Details) or View row.
- **Tasks** — the task board: Home lists **projects** (with % done) and what waits for the person (**Confirm** /
  **Send back** finished work, **Answer** a blocked card — #2756: only the cards the person handed out, as Needs you;
  an agent's card in review says "Waiting for <agent>"); **No project** holds `task`-tool tasks. A project is a board
  of main tasks (M-n) by status — To do, In progress, Blocked, To confirm, Done — with drag to move and each main
  task's sub tasks (S-n). One toolbar row under the project's header: **Board | List**, **Search** (every word, in the
  number, title, fields, checklist or assignee), **Filter** (status, assignee or nobody, priority, size, **Needs you**;
  each chip **is** / **is not**; a main task stays when it or a sub task matches) and **Display** (the list grouped by
  status, assignee or priority, ordered by board order, priority, last change, newest, assignee or title;
  **Sub tasks as rows of their own**; finished cards shown or hidden). **Finished work (M-3668):** the Done column shows its
  newest 20 (**Show 20 more**) with "N this week" beside its title; a main task done or cancelled is **archived**
  `defaults.task_board.archive_after_days` after it finished (default 3; 0 = never: then "last 7 days / all" as before;
  Settings → Shared agent settings → Advanced → **Archive finished cards after**, in days). An archived main task's sub
  tasks go with it.
  Archived cards leave the columns and the project's numbers; the header's **Archived · N** opens the project's Archive
  (newest first, by assignee); search marks them **Archived**, their number still opens them, and moving one to To do
  reopens it. Nothing is deleted by it. The list shows every row's priority,
  sorts by its column headers (again: reversed) and folds its groups. The project and filters are in the address
  (`?tp=`, `?tf=`): a link opens that filtered board; the choices are remembered per device (`agend_tasks_display`,
  `agend_tasks_filters`, `agend_tasks_query`, `agend_tasks_collapsed`). **A card is a page** (`?card=`; Back returns to
  the board or list): its text on the left (goal, scope, definition of done, context — an empty one is a small "+ Add"
  button, opened in place; then the agent's block: state, result and activity, one line while there is nothing to show; then
  the sub tasks, a bordered list with done / total) and its activity — comments, progress log and history as one timeline,
  the comment box last, `@` completes instance names — and its properties on the right in three groups (status, assignee,
  priority, size / project, leader, dispatched by, watchers / a "needs my confirmation" switch, dependencies; "Mark blocked"
  is in the toolbar at the top; on a phone one column: title, spec, agent line, sub tasks, properties, activity). A property is a chip: pick from its menu and it is saved; text saves when
  you leave the box or press Ctrl+Enter (Esc drops it); after a conflict the edit stays open and asks before it
  overwrites. A comment wakes the card's assignee, and `@<instance name>` in it wakes that instance (not the
  writer; `defaults.task_board.comment_wakes: false` turns this off). **Main task** (new) needs only a title; project, assignee and priority are optional chips, the rest is
  under More options. On a phone the board shows one status at a time and each card has a ⋯ menu (Move to…). Only a signed-in person confirms the work they handed out
  (an instance's `done` on such a card is review); a card an agent handed out, that agent confirms (#2434). No
  delete: cancel. Alt+arrows on a card's title move it (no drag needed; the card's Status chip and Position row on a
  phone). A right click on a card (tile, list row, waiting row; or the menu key / Shift+F10; or its ⋯) opens its menu: Open, Confirm / Send
  back / Answer when it waits for the person, Move to, Assignee, Priority, Copy link / number, Cancel (Shift+right
  click keeps the browser's menu). An open card's arrows (or K / J) step to the previous / next card the page showed
  (a sub task: its siblings). A main
  task's tile shows the sub task at work and who is on it; a card in progress whose assignee is working says **Running**
  (tile, list row; a main task for a sub task of its own), and the card's page has an **Agent activity** block — who,
  their state, **Open conversation** (their chat) and, for an admin with the agent's `tool_progress` on, the live steps
  since the card was put in progress. That is an inference (card in progress + assignee working): with several cards in
  progress each says **Busy · N cards** instead. The timeline tags an agent's own entries **Agent**. A card waiting for review that is not wrapped up says
  **To fill in** and Confirm asks first. A card's **Dispatched by** row: who handed it out (a blocked question goes
  to them first). An agent with the task board off (Dashboard access) is greyed out as an assignee: the board hands
  it no cards. **Insights** (beside the project's numbers): its cards counted per assignee / status / priority / size,
  each row a bar split by status, priority or size, every card or main tasks only — what the board shows
  (`agend_tasks_insights` keeps the choices). Over the public link an admin changes it as itself (M-3278); a read-only session reads it.
  **When an assignee stops** (#3647; Settings → Shared agent settings → Advanced, `defaults.task_board.liveness`): the
  agent that handed out a card is told once when its assignee crashes and is not back, is paused, looks stuck, waits on
  a prompt (10 min) or stays quiet with the card (60 min), and again when it works; a person's own cards show in Needs
  you. Only a message: nothing is restarted or reassigned.
- **Schedules** — every schedule (silent ones included): when it runs in words, "next …", the target. **New
  schedule** (Repeat with a cron expression, or Once at a date and time; message, target, label, timezone),
  **Edit** (with an **Enabled** box — that is how you pause one), **Delete**. There is no "run now", and silent can't
  be set from the web. An admin edits them over the public link too (M-3278).
- **Teams** — **New team**, **Edit** (members, description; no rename), **Delete**. An admin over the public link too (M-3278).
- **Org chart** — see below.
- **Cache** — see [the cache report](#usage-and-the-cache-report).

**Org chart (#1918).** **Canvas** or **List** (remembered per device). The canvas: General at the top, then teams in
fleet.yaml order, then "Not in a team". Drag to pan, wheel or pinch to zoom (0.2–2.5), **Zoom in / Zoom out / Fit to
screen**, keys `+` `-` `0` and arrows, Enter opens a chat. **Overview** (bottom right, desktop) — click to move there.
Click a team header to fold it. **Find** dims everything that doesn't match. A card shows the state dot, name, state
and backend; clicking it opens the chat. List mode adds the description, model, a link to the Discord thread or
Telegram topic, and **Open chat**.

**The Office guide** (`docs/office.md` in the AgEnD repository; `docs/office.zh-TW.md` in Traditional Chinese) is the one page for people: setting up offices, the
skin-pack manifest format and its limits, Edit layout and seat reservations, bedtime, share links, agents' office and
pack tools, and rolling back. Point people there for more than the summary below; it lists the version each feature came in.

**Office** (the third view, remembered per device; M-3556: its bar is one row — Office, Show, People on the left; Edit
offices, Share… and **⚙ Display options** on the right, a dropdown holding Style, Hide paused and stopped, Drag and pat,
Bedtime, Lobby tile, Dialogue, Talk and Key; a phone's ⋯ sheet lists the same in that order — on a phone the bar is Find, the
Canvas / List / Office switch and ⋯ in one row, or on a narrow phone (under 370 px, #4454) Find on its own row with the switch
and ⋯ under it; a Hub room's gear opens the same dropdown) draws the same fleet as a pixel office: a room per team, a desk
per instance with a name tag, General and "Not in a team" in the **Lobby**. Each little person is its state: typing
with the lamp on (working), tea break (idle), asleep behind a **Closed** sign (paused/stopped), a hand up under a
blinking light (needs you, crashed, looks stuck). With **Live** on, each message, delegation and report is carried
desk to desk along the corridors in the Key's colours; a delegation in progress is a purple folder on the worker's
desk. Hover a desk for its name, state and backend; a click or tap (or Enter in the desk list) opens the
person's profile card (#2661: a 320 px popover beside them, following them; Esc, a press elsewhere or the same person
again closes it; on a phone a bottom sheet; #4256: a skin pack's optional `card` key can pick a preset — `default`, `rpg`, `compact`, `dossier` — plus WCAG-checked `#rrggbb` colours, `backgroundImage`, 9-slice `frame`, and section/row layout while keeping share-link field stripping intact): level and XP, office and area, model, backend, today, first seen, the
activity line, **Find in office** and **Chat** (#4504: in a skin pack's office, **Preview pose** plays a picked strip on that person in place, from its first frame, with **Replay**; viewer-only, and a caller is always drawn calling). A double-click opens the chat directly. Each name tag has a level badge
(lifetime work, docs/office.md § Levels; **Settings → Web dashboard → Office levels**, `web.office_levels`; #3679: the
fleet's own titles for every office in **Settings → Web dashboard → Level titles for every office**, a pack's `levels`
JSON shape, admin only, kept in `web-offices.json` — a pack's own titles still win in its offices, its pinned titles
name by name). **Find** dims
the rest. **Show** picks a team or the Lobby and **People** pins chosen instances (both kept per browser); the
**Office** switcher lists offices kept on the host (`web-offices.json`, `GET`/`PUT /ui/offices`). An admin session
(over the public link too, M-3278; never a read-only one or a guest) gets **Edit offices**: add, rename and delete offices, pick who is
in each (Everyone, Picked: whole teams or single instances, or #2752 Nobody: its style's NPCs only; none picked = everyone) and its style,
#4104 **Idle people stay in their own area** (per office, off by default: idle strolls stay in the seat's area, no visits),
#4119 **Drag and pat** in ⚙ Display options (per device, on by default, off with reduced motion — M-3547/M-3556: one line under it in Display options says why, with no override; never on a share link): drag
someone onto another valid seat in their area (#4266) to seat them there immediately (persisted per device/office/style, swapping cleanly and respecting reserved seats and `stayInArea`) or drop on empty floor to walk back; while held they play a `dragged` pose (#4267: optional `characters.<set>.dragged` / `default.dragged` strip or built-in lifted dangle, returning to their prior pose on drop); their card's Pat/Feed show hearts and words; nothing reaches the agent unless that card's
**Tell <agent> (with their next message)** is ticked (per agent, off) — then one `[Office] … patted your head ×N` line rides
its next real message's `[Recent reactions: …]` (never a wake; capped); a pack's `bubbles.<lang>.pat` / `.feed` give the words; (#4255) packs with optional `snacks` (1–12 items, `sprite`, optional `eat` overlay, `radius`) and `characters.<set>.eat` show a floating snack tray (bottom-left; above zone pills on phone) for drag-to-feed, tap-to-arm, and placed snacks (up to 6 on floor, 30 s TTL, up to 4 nearest idle racers honoring `stayInArea`, first eats and others scatter; packs without `snacks` stay unchanged), and upload or delete **skin packs** (an
artist's pictures: `manifest.json` plus PNG or WebP pictures, format v1, kept in `web-office-skins/` in the AgEnD home; the host
checks every rule — PNG or WebP as each name ends (5120 px a side, 16 Mpx), each strip sheet exactly frames·w × h (or, cut with `row`/`col`, at least (col+frames)·w × (row+1)·h), a 16:9 background (or the shape of the pack's own `canvas: [w, h]`, 640×360 to 5120×2880), 220 files, 42 MiB and 64 Mpx decoded-pixel caps — and never changes a
pack; a strip may give its displayed size, `dw`/`dh`, apart from its pictures' size, a character may walk four
ways with `walkDown`, `walkUp` and `walkSide` (the side one mirrored for left unless the set gives `walkLeft`), a set may give `pat` (played in full when patted) and `stand` (the card's still avatar), and (#4231) any strip may chain
multiple sheets (`src: [...]`, up to 32 sheets / 600 frames) or list individual frames with per-frame `ms`
(`frames: [{ src, ms? }]`) or `durations`, plus `once: true` or `loopFrom` (intro then loop), holding frame 0 under
reduced motion). #2692: an agent with **Office skin
packs** on (`office_pack_access`, Dashboard access) can check, upload, replace, delete and restore packs itself (one
previous version kept per pack); **Agents changing packs** under the packs names those agents, sets whether their changes
**Need my yes** (the default) or **Apply at once**, and approves or rejects the waiting ones (also from the notice's
buttons in General); every change is logged and told in General. **Style** (per office for a stored one; for the whole fleet, #2716, an admin's pick is kept on the host for every device and share link, anyone else's stays in their browser): **Desks**,
**Studio** (one scene — Work, Lounge, Help desk, Nap corner — where each instance walks to the area for its state; the Help
desk is for an agent that is calling: a Needs you item that names it, such as a held contact request to approve, a failed
delivery, a crash or a prompt waiting at its terminal. A ClassicBot room's low-key "can switch to restricted mode"
suggestion alone does not send it there, and the org chart doesn't mark it calling for it either, #4449),
**Cozy** (#2631: the same in a warm pixel-art office drawn as one picture; its notice board says a skin pack can
restyle it; the default for a browser that has not picked a style and for a new office — a saved office keeps its
own), **Guild** and **School** (#2947: two more pictures on the Cozy's arrangement — an adventurers' guild hall and a
classroom) or an uploaded pack; one the page cannot load is drawn as Desks with a note. On a stored office in Studio,
Cozy, Guild, School or a pack,
**Edit layout** (admin only) shows the pack's coordinate grid (1280×720, or its `canvas`) and lets you drag seats, furniture, the door, the mail drop
(an envelope: where letters from other offices land; dashed on a pack without a `mailDrop`, #2736) and
waypoints (or Tab to one and use the arrow keys, Shift for 10), add or remove waypoints and join or unjoin
corridors; an item that sleeps at bedtime (a pack's `night`) has a night handle too ("Item {id} (night)": its night
picture faint, a moon, a line to its day place; on the day place while it sleeps in place) — drag it to give the item
its own night place, **Back to the pack's night place** undoes it (#2665); a selected seat has **Reserved for** (the
office's members, several allowed) and **Lend when away** (#2691) — whoever it is for sits there first when they come
to its area, nobody else does unless it is lent while they are all away (a borrower moves off when one comes), and a
reserved seat's handle is ringed; a pack can reserve seats as well; **Save layout** keeps the moves as that
office's overrides (the pack stays as uploaded), **Reset** goes back to the pack's own. While it is open the office picker and Edit offices wait (**Cancel** closes it); if someone
saved the offices meanwhile, Save says so and keeps your layout — Save again puts it on the current list. A crowded area packs extra people into a tighter grid, then shows "+N" in its corner; there
only calls and work get bubbles (a few at most) and name tags show on hover or focus. **Hide paused and stopped**
(per browser, off by default) leaves the sleepers out. Now and then someone says a short line for their state in a
bubble (never message content): a pack's lines for that instance (`bubblesByInstance`), else its character set's
(`characters.<set>.bubbles`), else the pack's `bubbles`, else the page's own (#3681). Reduced motion: still poses,
nothing in the air, bubbles shown whole.
**All offices** (in the switcher once two or more offices are stored, kept per device) shows every stored office as
a tile on one canvas, each exactly as its own view (its style, members, seats, bubbles, walking), labelled with its
name and head count, each as large as its office's content, packed to fill the panel; **Lobby tile** (on by
default; disabled when everyone is in an office) adds the instances in no office. Below 75% name tags show on hover
only. Hover and click work across
tiles; it is where the Office opens until another office is picked in the switcher; a tile's label, or a click on the
tile (off its people), opens that office for this visit and **← All offices** goes back; traffic between offices flies
straight across. Edit offices and Edit layout wait for a single office.
**Talk** (in ⚙ Display options, per browser, dashboard only): what **Chat** does in the Office — **Pop-up window**
(default), **Side panel** (a bottom sheet on a phone), **Dialogue box** (a visual-novel box over the foot of the scene:
the reply typed two lines a page, click for the rest / next page / close, **History** for both sides) or **Over their
head** (the reply over the agent, styled by a pack's `dialogBox.bubble`); reading **Click** / **Auto** / **Fast**,
**Skip** closes every reply. Same conversation as the chat (`/ui/history`, `/ui/send`); never on a share link.
**Share…** (#2636; an admin session, on the dashboard reached directly or over the public link — never read-only or a guest; the URL shows only to its maker, in the dialog) makes an Office share
link: anyone who opens it watches **Whole fleet** (#2716, in the fleet's style), one office or **All offices** live, in the link's **Look** (#2715: Light, Dark or the viewer's device; default what the maker's dashboard shows now), read-only, with no sign-in — names, identity
colours and states, every 5 s; no chat, no settings (a click shows a card with name, title, state, office and level only); agents' `office_set` lines only when
**Include agents' own status lines** is ticked; hidden instances never. 1 h by default, 15 min to 24 h
(`web.office_share.max_hours`); at most 10 open. Its own quick tunnel (`https://<random>.trycloudflare.com/o/<token>`)
starts with the first link and stops with the last; the token is shown once. There is no chat command: the button only. Open links and **Revoke** are in **Settings → Access
& security → Office share links**; each made or revoked link is announced in General (never its URL). A Cloudflare 429
says to try again in a few minutes (no retry). `web.office_share.enabled: false` turns it off and ends open links.

The Office fills the Fleet panel and moves like the Canvas (#2540): drag to pan, the wheel or a pinch to zoom,
**+** / **−** / **Fit** / **Fill** at the top right (the zoom shown as a percentage above them; on a phone, outside
fullscreen, a row along the top of the scene) or the `+ - 0` keys (with the office focused), an overview at the bottom right to jump (not on a phone; hidden while a single office
is all in view, #2737). It takes the whole panel: the
Fleet area's full width, down to the window's foot. **Fit** shows the whole scene as large as the panel allows
(any scale, so it fills the panel's width or height); **Fill** (a toggle, kept per office) fills the panel instead,
cropping what overflows — drag to see it. **+** / **−** step in pixel levels (each logical unit a whole number of
screen pixels); drawing is always unsmoothed. A resize fits a fitted view again; the scene can never be dragged off
the panel. The zoom, centre and Fit/Fill are kept per device for each office and style. Around the 16:9 scene the
whole panel is a matte: a pack's own `matte` (`#rrggbb`), else its background's edge colour, else the skin's own
(Studio's hall floor; Desks: the dashboard's background). Hover, click, name tags and Edit layout all work at any zoom: a drag on a handle moves it,
anywhere else pans; zoom and pan are never animated.
**Fullscreen** (the button under **Fit**, or `f`; Esc leaves) shows the office alone: the dashboard's header, tabs
and bars go, and the zoom buttons, the overview (not on a phone), a small office switcher and Exit float over it. It
uses the browser's fullscreen; where a page cannot have it (an iPhone) or the browser refuses, the office covers the
window instead. Opening a chat leaves it, and it is never remembered.
A pack may add a `foreground` (a 16:9 PNG over the whole scene, zones packs only): drawn above the people, furniture
and items in the air, below name tags, bubbles and "+N" — door frames, pillars, table fronts that hide whoever walks
behind them. A furniture item's `depth` may be `"y"`: drawn among the people by base y (whoever stands lower is in
front). Numeric depths keep their meaning (under 1000 under the people, 1000 and up over them).
An item with `activeWhen` may wait for its person (#2698): `"activeOn": "seated"` turns it active only once one of its
`activeFor` people in that state has arrived at their seat, and back as they walk off (default `"state"`: as the state
changes); `"hides": true` (needs `activeFor`) stops drawing those people while it is active (walking, they are drawn),
puts their name tags (one row at the item's tag point) and bubbles on it, and makes hovering or clicking it hit them.
A pack may set `"straight": true` (#2634): each diagonal leg of a walk becomes an L (across, then up or down), so the
three walking strips always fit; lay its graph out with horizontal and vertical edges and the corners land on the aisles.
A pack may list `idleVisits` (#3685, with `stateZones`): `[{ "area", "weight" 1–100, "minSeconds" 5–600, "maxSeconds"
minSeconds–600 }]`, up to 8 — now and then an idle person walks to a free seat in one of those areas (not their own;
not one someone sits on, another visitor's, or reserved for someone else unless lent), stays minSeconds–maxSeconds and
walks back. At each turn they could stroll, the weights are weighed against 100 for the usual stroll (weight 20: 20 of
every 120 turns); no free seat: a stroll. Same switches as strolls (one office, no reduced motion, not in Edit layout).

**Live traffic** (**Live** switch, on by default; **Key** in the toolbar explains it, as a strip above the canvas): a line for each message between instances.
Colour by kind — task (delegate_task) purple, send/query/update teal, report pink, broadcast orange; between teams
(zoomed out) slate. Dotted = queued, dashed with a moving pulse = being delivered, grey fading for 12 s = delivered or
read. "×N" = several messages share a line; failed ones belong in Needs you. A `delegate_task` also draws the work: a
slow-moving purple line, delegator → worker, **in progress** until the worker's `report_result` with the same
correlation id comes back (then one pink line returns); none after 4 h fades as **no report yet**. Reloads and the
public link show the open ones. Every line ends on a card or a folded team's box. #2182: lines are routed card to card
by libavoid (libavoid-js 0.4.5, LGPL) in a worker — around cards, through gaps in team borders, never along a border or
across a team's name, lines sharing a stretch drawn apart; zoomed out, or where the router can't run (no WebAssembly,
an old browser), they follow the gaps between teams as before. The worker alone may run WebAssembly and reaches nothing
(its own CSP); the dashboard's CSP is unchanged. No message
text is ever shown; instances with `cross_instance_visibility: hidden` are left out. On a public link it refreshes
every 5 s.

## Finding an instance

Right-click an Agent row in the left sidebar to open that Agent's chat actions without first changing chats. On touch, hold the row; with the row focused, press Shift+F10 or the context-menu key. The same shared menu/sheet and applicable actions are used as the chat header's **⋯**, with a Favorite toggle using the sidebar's existing saved favorites and limit. Split chat opens the selected Agent beside the current chat wherever the workspace is available. Existing row favorite/split controls remain available. Its Card tile opens that selected Agent's card in a dialog without changing the current chat's card preference. Escape or an outside press closes it. Moving or scrolling cancels a touch hold. Guests and read-only viewers do not gain these chat controls; the row's existing favorites/workspace **⋯** remains separate.

**The sidebar list.** Grouped by team (an instance in `teams.<name>.members` under its first team, whatever its tags), else by
its first tag ("#" before the heading), ClassicBot rooms under Classic, the rest under Other; Settings → Agents the same (#2172).
Settings → Preferences → **Sidebar agent list** chooses **Detailed** or **Compact**, one for a phone's drawer and one for a
desktop's sidebar (M-3252; `nav.densityPhone` / `nav.density`, both synced; Save/Discard like the other preferences): the
one shown, there and in the list's **Custom** menu, is the screen's own. Defaults: desktop Compact, phone Detailed; a choice
made before the split stays the desktop's. Compact uses a status dot (working pulses), name and muted last-reply time,
without an avatar: 30 px on desktop, 40 px on phones. Hover shows the existing details tooltip. Filters, favorites,
groups, sorting and keyboard links are the same. **Compact row name** in **Custom** and Settings → **This device**
chooses one visible name: **Display name** (暱稱) or **Instance name** (實際名稱). This single synced choice applies to
both desktop and phone; density still belongs to each layout. Until a compact name is chosen, the existing leading-name
choice is kept (normally the display name, falling back to the instance name). The other name remains in the tooltip
and accessible name, and search matches both. Detailed keeps the current presentation.
Each detailed row (#2179): name and context % on the first line; at the end of the second (on a compact row, after the name)
one time, its most recent response (M-3707): its last reply to a person or the last turn another agent started for it
(send_to_instance, a task, a report, a broadcast), whichever is newer, unlabelled ("2 min ago"); the tooltip says which
kind it was. Only a reply to a person highlights the row (under 10 minutes old, fading by itself; nothing to mark read) or
moves it in Recent replies; an agent's turn updates the time silently. The sort button beside Edit: **Custom** (default; a reply never moves a row) or **Recent replies**
(the rest by last reply, no groups, no dragging; favorites pinned in their order, or **Sorted by last reply too**); synced
as `nav.sort`. Guests sort, star and filter as their own preferences (kept on the host under their account; reply times
count only replies their channel showed; no dragging); the anonymous View reader: no times, no sort (always Custom).
**Filter: name, model, backend** (Esc clears), facets **Status** and **CLI**, "N / M shown".
While a filter is on, the instance you have open stays on top under **Current**. **Favorites**: the star on a row;
**Edit** to reorder (at most 50; "Clear the filter to reorder favorites"). Drag to reorder the full list; groups fold.
Order, folding, filter and favorites follow you across devices. A row keeps you on the same kind of page (from a Log
to that instance's Log); choosing the agent that is already open (or Enter on it) goes back to its **Chat** (#3740,
alpha). Alpha (#3732): a row's **⋯** menu (**Open beside**, **Settings**) and the ★ favourite share the chat's menu style.

**Chat | View | Log | Settings** switch at the top of an instance (on alpha the last tab is **Settings** 「設定」 — the
agent's settings page, see [Settings → Agents](#settings); it has **Back to chat** 「回到聊天」, and a pane header's ✕ only
closes that pane).
- **View** — the live terminal (read only), the identity card, and **Edit profile** (or **Sign in to edit** when signed out).
  Scrolling up (or **Earlier output**) shows what scrolled off: tmux's scrollback; for Claude Code, its earlier
  conversation from its transcript, drawn in Claude's own terminal style above the live screen under **History above**
  (long output folded, click to expand; older pages near the top; the latest ~1000 steps), tool results included.
  Everyone who may open the View sees it — a signed-in admin, an anonymous reader under `view_access: open`, a Trusted
  guest for its agents (the user's decision on #3069); the Log tab's switch plays no part.
- **Log** — [the Log tab](#the-log-tab).
- **Settings** (was Details) — the agent's facts beside its settings: Configuration (display name, description, directory, bound to, tags), Runtime (backend, model, effort, cost, context, 5 h and 7 d rate), Recent
  activity, its identity card and widget. The ⋯ menu: Start / Restart / Stop instance, Pause / Wake, Colour…, **Page
  colours** (#2196: the agent's choice / on the whole page / only its chat — host prefs `theme.pageByInstance`), and
  the theme lock/reset.
- **Page colours (#2196):** an agent's theme with `page.on` (or a person's "on the whole page") colours the sidebar,
  the header and the usage rail (a phone: drawer, header, tabs) while that agent's Chat/View/Log/Settings is open —
  colours only; status colours (Needs you count, state dots, errors, focus ring) never change. The header follows the
  page, not the chat. Off with agents' themes off or `?safe=1`.

Phone layout: bottom tabs Chat, Needs you, Fleet, Settings. Settings opens on its list of sections (search on top);
each section opens on its own page with "‹ Settings", and dialogs and the setup wizard are full-screen sheets. Chat is current on any of an agent's pages and goes to its
chat; View, Log and Settings are the switch under the header.

## Usage and the cache report

**Usage.** The **Usage** header button: a right-hand rail at 1200 px or wider (shown/hidden per device; on Chat,
View, Log, Settings and Fleet), otherwise a dialog — **AI Subscription Usage**. One row per provider in use (Claude,
Codex, Muse, Grok, Kiro, Antigravity; every Claude login on the host, used or not — `Claude (default)` and each profile, #2236): Claude's **Session** (5-hour window) and **Weekly** (7-day), per-model weekly
rows, "binding" on the window that will stop you, **Extra usage** in dollars. "high" at 70%, "near limit" at 90%.
Refreshes every 60 s while open; **Refresh** forces it (at most once per 30 s); **Move up / Move down** reorders rows.
`web.usage_panel: false` hides the rail and dialog (the `/usage` chat command and `get_usage` still work).
**A failed read keeps the last numbers** (#2236 follow-up): an expired token, a rate limit, a network blip or any other
error shows the numbers from the last good read (up to a week old), greyed, with "expired · cached at 14:05" (or "not
updated" / "couldn't read") and what to do under it; a window that has reset since says "reset since …" with no number.
#4112: in the grouped view's one line per account the cached mark is a clock beside the name (the words in its tooltip).
`get_usage` rows carry `stale: true`, `cachedAt`, `staleCause` (expired / transient / error) and `resetPassed` on such
metrics; read them as old. A provider never read successfully still shows its error. A good read clears the mark.

**Profiles and plan badges.** Each Claude credential profile has its own row: the card says "Claude" with the
profile on its own line (the API and chat call it "Claude (<profile>)"); a shared row appears only while some
instance uses the default login. The badge is the account's plan — e.g. **Pro**, **Max ×20**, **Team ×6.25** (the
multiplier is its rate-limit multiple; full name on hover). A setup-token login has no badge. A signed-out profile
says "Not logged in — sign in with /login claude-code <profile> …". More: the `credential-profiles` skill.

**The cache report** (Fleet → **Cache**; the `get_cache_report` tool). How often each instance's prompt cache
expires between turns and what that costs, read from transcripts (Claude Code, Codex; kiro is credit-billed: "Not
available"). Windows **24 h / 7 days / 30 days**. Fleet row: **Expiry cost**, **Keep-warm would save**,
**Recommended**, and **Switch to 1-hour cache** when an instance needs it. Per instance: requests, gaps past the TTL,
expired (rewrote), tokens rewritten, expiry cost, keep-warm pings and their cost, net, cache writes 5 min / 1 h, and
**Behaves as** — whether a "5m" cache really expires after 5 minutes (measured over 5–60 minute gaps of the last 7
days). Money is list price (date shown); quota effects are estimates. `get_cache_report` gives the fleet to General,
coordinators and full-profile instances, and each other instance only its own row.

**The usage report** (the `get_usage_report` tool, and Fleet → **Usage**, `/ui/fleet/usage`, #2122; the ◔ dialog's
**By agent →** opens it). Per instance (or backend,
model, credential profile, team): input, output, reasoning, cache read and cache write tokens, requests, delivered messages,
and an amount, over today / 7d / month / all / custom days in the fleet's timezone. **Speed** (「速度」, #3066):
output tokens per second ("{N} tok/s"), and **Speed by model**; "no timing in its transcripts" where a backend has none. **Every amount is the
API-equivalent at list price — not money spent** (subscriptions aren't billed per token): say "API-equivalent", never
"spent". Measured for Claude Code, Codex, Grok, Muse, OpenCode and Antigravity; **estimated** for Kiro (it records no token counts). Marks to repeat in words:
- `cost_reported`: the model has no list price in AgEnD's table, so the amount is what the CLI (Grok, OpenCode's provider) reported.
- `estimated` (a row) / `includes_estimates` (the totals, with `amountEstimated`): Kiro's tokens are estimated from text
  size, not measured — say "estimated" and give the estimated part apart.
- `cache_write_not_reported`: Codex and Muse record no cache writes, so they are neither shown as 0 nor priced.
- `not_priced`: the tokens are shown, the amount isn't.
- `source_unknown`: read before #2122, when which backend and profile read it was not recorded (backend and profile
  "unknown" — never today's).

Each hour keeps the backend whose reader read it and the profile it was read under, so an instance that changes
backend or profile keeps its history as it was. `notMeasured` lists kiro and the other backends with their reason;
they are never a $0 row, and what such an instance measured before still shows. Messages are counted per instance, so
by backend they go under its backend now. Coverage only says "read" for a catch-up that listed and read every source
(an unreadable directory or transcript is not covered, never a 0). Scope as
`get_cache_report`. The dashboard reaches it over the public link too unless `web.usage_report_on_public_link: false`
(Settings → Web dashboard → **Usage report over the public link**, on by default since M-3278; when off the page says "Not
offered over the public link" and links to that switch); guests never. The page adds a daily trend (top 5 and
others), a heatmap that tells a day read with nothing used from a day not collected, and **Download CSV** (the shown
answer's daily rows, with the basis). Claude subagent (sidechain) turns aren't counted yet. A long range whose daily rows
are too many says from which date the charts and the CSV start (the totals stay whole); a day used only by an unpriced
model is "used, not priced"; after a timezone change each day keeps the zone it was made in, and the page says so.

**Keep-warm** means sending a small turn before the cache expires so the next real turn reads it instead of
rewriting it. **Today it is only a simulation and a recommendation** — AgEnD sends no keep-warm pings (#1469 is
still being designed). If the report says **Switch to 1-hour cache**, the remedy is
`backend_options.claude-code.prompt_cache_ttl: "1h"` on that instance (takes effect on the next start).

## The Log tab

What an agent was asked, its replies (never its thinking), each tool call (Read, Edit, Search, Run, Web, MCP,
Sub-agent…, with **Show output**), errors, turn ends, compactions and fleet events, on one timeline. Filters **All /
Tools / Errors**; **Live** while it updates. Opens with the newest 200 steps; **Load older steps** adds 100 at a time
(the page keeps 1000). Off by default: `web.log_tab` (Settings → Web dashboard → **Log tab: each agent's steps**; turning it on
from the tab itself needs a fleet admin's confirmation). Read from each CLI's own transcript: Claude Code (also after it
stopped), Codex while it runs, Antigravity and Grok from the records they keep for the agent's working directory (a
stopped agent's last work too, where it is still there; a ClassicBot room on them has no working directory of its own,
so nothing to read). kiro shows fleet events only; other backends, or an agent whose transcript can't be found, say there
is no readable transcript. (Codex's steps are in the chat's activity block too.) Secrets are masked.
A dialog or prompt the agent stopped at is a row with its text folded: **Show what was on screen** / **Hide what was on
screen** (「顯示當時的畫面」, #2966).

## Settings

**Chat & connections → Connect your app** copies a setup prompt for the person's Claude Code, Codex or another MCP app.
`agend connect` is a local stdio server with only list agents, send ordinary messages, read answers and read the task board.
It has no administrative or approval tools. Messages have the separate `@app` origin with an inline warning. Same-OS-user
processes, including Fleet agents, can send them; they supply no signed-in person, peer identity or approval and cannot
authorize bypassing sender/profile restrictions. Keep the Fleet running. For a Windows app with a WSL Fleet, the prompt uses
`wsl.exe -d <distribution> -- agend connect`; if the service cannot read the distribution name, the card asks for it explicitly.
The prompt contains command metadata only, no token. After sending, use the returned cursor to read answers; an uncertain
send is never retried automatically, and an operation ID no longer retained after a Fleet restart cannot resend old input.

**Chat & connections → Retry now** retries a disconnected connection without a fleet restart; a running login is reused. Startup retries continue with a five-minute cap. An admin's, over the public link too (M-3278). It changes no token or binding; refresh to read the later result.

Sections (`/settings/<section>`, #2347), in two groups. **You**: **Preferences**, **Look**. **Fleet**: **Agents**,
**Runtime** (Windows computers), **Shared agent settings**, **Notifications**, **Chat & connections**, **Web dashboard**,
**Access & security**, **Hub**, **Advanced**. Old addresses (`device`, `appearance`, `general`, `bots`, `classic`,
`web`, `windows-cli`) lead to the new sections. **Hub** is AgEnD Hub's own section: load the `hub` skill. **Search settings** (top of the sections, **/**;
also Ctrl K → Settings) finds a setting by name, `fleet.yaml` key or synonym in either language and goes to the field.
Header: version, **Setup wizard**, **Help**.

**How changes apply (#2347).** Every Fleet section's edits are unsaved until
**Save**: a field edit (Shared agent settings, Chat & connections, Web dashboard, Access & security) is unsaved at once (a straight bar on its left); a dialog's **Done**
adds its changes. The bar **N unsaved change(s)** shows the cost — **Immediately**, **Restart this Agent** or **Restart
AgEnD** — then **Save** or **Discard**; an invalid field keeps Save waiting (**Fix 1 field(s) to save**). Over a public
link an admin can change the fleet's settings too (not the dashboard's own web settings, Guests or Web authority).
Confirmations (e.g. opening access) are asked at Apply. A change that loosens access is confirmed by a signed-in fleet
admin's own Apply, from any device (AGEND-122): no DM step and no browser authorization ("Confirmed by your account —
applying."; every check runs again at execution). It waits ("Waiting for confirmation", **Withdraw**) only where that
admin turned on **Ask for my authenticator code to confirm changes from other devices** (Owner verification; the card
takes the 6-digit code) or **Only this computer can authorize** is on. Guests, read-only sessions and agents never
confirm. After a failure, unapplied changes are staged again
(secrets must be re-entered). **Restart AgEnD** restarts every agent
(never automatic); until then every page shows **N saved change(s) take effect after AgEnD restarts** · **Restart now** ·
**Later**. Preferences and Look save with the same bar (**Your preferences**; device-only switches count on their own; Restore defaults saves at once).

**Preferences** — follows you across devices unless marked:
| Control | What it does | Stored |
|---|---|---|
| Your name (**Save**, **Use web-user** / **Use <account>**) | the name agents see on your web messages | your profile |
| Theme: System / Light / Dark | page theme | host prefs `theme` |
| Language: English / 中文 | page language (not the bots' replies — that is Shared agent settings → Language). In 中文 every time on the dashboard is a 24-hour clock (00:19, 19:45; never 上午/下午) and durations say 小時/分鐘/秒; English keeps its own time format. Times keep their zone either way: chat lines in the fleet's zone, other times in the browser's | host prefs `lang` |
| Names: Nickname first / Real name first | sidebar names | host prefs `names.primary` |
| Allow HTML previews | the preview opt-in | host prefs `preview.optIn` |
| Chat tour (this device) | replays the chat tour | browser |

**Look** — see [Look](#look) for the cards and what they mean.

**Connecting an AI account (#2233; S-117 wording: 連接 AI 帳號 / 已連接 / 撤銷連接, never "sign in with a device
code")** — admin sessions only (never a guest; over the public link too since M-3278): Settings → **AI accounts & keys** → **Accounts** (one card per CLI: its default
connection and every named account, with which account it is, its state — **connected** / **not connected** / **needs
reconnecting** / **not installed** / **too old** —, who uses it and its weekly usage; **Connect** / **Reconnect**, or the
host command where the dashboard cannot), the web
`/backend` picker's **Connect your <backend> account** on a "not connected" choice, and Needs you's **Connect account**
(group **AI accounts**). The dialog: the pre-check's question (still connected? kiro disconnects first; **Use a
temporary public link** where allowed), titled **Connect an AI account: <CLI · account>**, then the provider's link and **authorization code** (授權碼) to finish on the
provider's official website, or **Open the authorization terminal** + its one-time access code (this browser only, no DM). While it runs every admin page shows
"Connecting your X account (started on <device>)" with **Open**; another browser sees no code and may **Cancel connecting**. Ends
when the browser session ends. A missing CLI is not installed here (the dialog says the install command). opencode:
no dashboard sign-in. Config: `web_terminal.*` (as `/login`). Default Kiro, Claude Code and Codex
accounts sign in with named browser controls instead (#2599): Kiro's account method, Start URL and region and Claude's
code are entered in the browser, Codex shows its link and device code. A **named** Claude Code account signs in the same
way as its default one (alpha); named Codex and Kiro accounts keep the dialog above (the terminal stays the fallback). A
backend skipped at first setup shows in Needs you even before an agent uses it.
On an account (Claude Code, Codex, Kiro; alpha, #3212): **+ Add account** (a named account, then its sign-in),
**Remove** (deletes its folder; refused while anything uses it), **Disconnect** (the CLI's own logout; conversations stay),
**Switch account**, **Move agents here** (agents and ClassicBot rooms), and the card's **Fleet default**. **Keep
connection alive** (Claude Code, Codex; off unless ticked, #3292): about once a day AgEnD renews an account no agent
uses, with the CLI's own status check, no model request (**Backup renewal** allows one tiny request); Needs you says
when it must be connected again. A CLI that is not installed has **Install** (its official installer on the AgEnD host);
an installed one older than the version AgEnD has checked has **Update to *version*** where the CLI can be updated
from here (#3521; Antigravity: **Update to latest (not audited by AgEnD)**; Muse updates itself and only shows the
installed and checked versions). A paired Windows computer's Claude Code accounts are listed under **On *computer***.
A Claude Code installed with npm (`npm install -g @anthropic-ai/claude-code`) has **Switch to native install** (M-3307,
#4146): it runs claude.ai/install.sh for the audited version in the install window. npm's own updates can be cut off by an
AgEnD restart and leave `claude` half-installed; the native install avoids that. Afterwards the card says where `claude`
runs now. If the npm copy is still there, **Remove the npm copy** is a separate step: it says which folder it removes and
runs `npm -g uninstall @anthropic-ai/claude-code` in that npm folder; the card offers it whenever Claude Code runs from the native
install and an npm copy is still on the computer (also after a restart). This offer is only on AI accounts, not in Needs you.

**Managed Claude credentials (M-3419)** — Accounts → Connect (also Needs you → Connect account) offers the existing subscription login, a token obtained with setup-token, or an Anthropic API key. Pasting, replacing and removing saved credentials requires the local dashboard and a current verified administrator, even though ordinary subscription login can run over a public link. Never put a key/token in chat, an agent tool call or a proposal. Values are encrypted; Save makes no model request and reports saved-unverified. Source-class checks are not provider validation. A fresh normal successful request bound to the current launch/profile/credential revision marks it Verified with a timestamp. A 401/403 shows Needs replacement; network/unconfirmed errors stay Unknown and do not mean the credential is invalid. No extra model request is sent. Replacing, removing or changing source clears the stamp. Managed profiles do not show an old subscription identity, meters or keep-alive. Used-profile changes list affected users, require idle local panes and positive old-pane retirement before commit; busy/paused/unknown consumers refuse, and failed restarts are listed. Removing the saved value leaves the profile disconnected; explicitly choosing Subscription switches back to its native login. Profile/conversation assignments stay. A managed secret must be removed before deleting its profile. Removing AgEnD's copy does not revoke it at Anthropic. The launcher clears ambient credentials and uses a private API-key helper or child-only setup-token environment. Organization-managed Claude settings are unsupported. Same-OS-user agents are not isolated from runtime secrets.

For the token method, **Get a token for me** opens a private browser sign-in on the local host. It uses the same verified-admin gate, a 10-minute Connect-account deadline and an owned cleanup; only safe sign-in controls reach the page, and the printed token goes directly to encrypted storage after cleanup. Paste remains available. Cancel or expiry never changes the selected source; if saving is uncertain, read account status before retrying. No model request is made by this flow.

**Antigravity (agy) in Accounts (#3771; AGEND-224)** — agy **can** be connected from the dashboard now (it could not
before), from Settings → AI accounts & keys → Accounts, admin sessions only (the public link's too, M-3278). What the Antigravity
card offers, and what it means:
- **Connect / Reconnect** on the **Default connection** and on each named account: the dashboard runs `agy acp --login`
  in its own login window (never in an agent's pane; needs agy 1.5.0 or newer, otherwise the card keeps the command to
  run on the host with a note to update). Where agy's version cannot be read (a host that cannot make a network
  namespace: Docker with the default seccomp profile, some WSL, macOS), Connect is offered when agy's own file holds the
  `acp --login` help line, read from the file without starting agy; an agy without it keeps the command to run on the
  host. The window shows Google's link and takes the **authorization code** you paste back. It
  counts as connected only when the command ended with exit 0 **and** `agy models` works; a failed or cancelled run is
  never "connected" because an older login is still there. Only a Google-account (subscription) connection.
- **Default connection vs named account.** The **default connection** is the computer's own agy login (on the AgEnD
  host: the login agy keeps for that user; on a paired Windows computer: **one per Windows user**, kept in the Credential
  Manager, shared by every folder). A **named account** (**+ Add account**) has its own folder and is told to use it
  (`agy --app_data_dir <folder>`, pinned so agy keeps that account's login in that folder's token file and not in the
  shared store). Before connecting a named account AgEnD asks agy about an empty scratch folder and refuses
  (`not_isolated`, nothing starts) unless it says "not connected"; afterwards the folder must hold a token file **written
  by that attempt** (an old file left there proves nothing). An agent can run on a named account (Account field in its
  dialog); an agent that names no account may inherit a named default set for the whole Fleet, so it is not necessarily the computer's own default login.
- **Disconnect** removes a named account's token file (or, on Windows, the default's Credential Manager entry) and then
  asks `agy models`. It reports **signed out only when agy said so** ("Please sign in"); offline, a timeout or any other
  failure is reported as **unverified / refused**, never as signed out. **Remove** deletes a named account's folder.
- **Windows (paired computer).** The same accounts, **Connect** and **Disconnect**, behind the owner's local `accounts`
  switch; account folders live under the Runtime's own `credential-profiles`, and a Runtime must be updated with the server
  (it reports `signin-antigravity` / `accounts-antigravity`). Connecting the default login **replaces** it, so the page
  asks first. The default's **Disconnect** is refused while a task or terminal is using that login and holds it against new
  ones until the check is done. A named account's folder must be on the same drive as the CLI's home. A computer's row
  shows no usage.
- **Keep connection alive** (per account, **off** until a person turns it on): runs `agy models` about once an hour when
  the token is about to lapse, never while an agent uses it; the setting says so, and it is the user's consent to that
  background activity — never turn it on for someone.
- **Limits today.** `/login agy` in chat is still **not** supported (it is declined; only the dashboard connects agy), and
  chat `/login <backend> <profile>` does not cover agy accounts. The first-install page is unchanged. The first start of
  an agent on a brand-new named account has not been verified with a real account yet. Usage is read from agy's own token
  file (every quota pool with every window); an individual quota cap is shown on the account whose agent hit it.

**Agents** — **New agent** (alpha: with an **Account** field); per agent **Settings**, **Pause / Wake**, **Start / Stop** (direct), ⋯ **Delete agent**
(staged; "Delete agent "*name*" and its chat topic (on Discord, its channel and history)?" — on Apply the agent is stopped
and removed with its topic, as `delete_instance` does, no restart). An agent's **Settings** page (alpha, #3624) has
categories **Overview**, **Basic info**, **Runtime & model**, **Workspace**, **Channels**, **Advanced**; changes are staged
and written on **Save**. Basic info holds **Agent instructions** (was System prompt) with **Export** (the agent's portable
settings as `<role>.agend-agent.yaml`; never accounts, folders, channel ids, keys or permissions) and **Load template**
(shows what it fills in and skips, then fills the form). Runtime & model has **Account** (a disconnected one can't be
chosen) and **Reasoning effort** under the model (「推理強度」; **Model default** = not set). It writes `instances.<name>.*` (an "Inherit" box removes the key, and the field then says what it inherits:
"Inherited: 30 min · change in Shared agent settings"; a value nobody set anywhere is marked "default"):
| Label | Key | Applies |
|---|---|---|
| Display name, Description | `display_name`, `description` | now |
| Backend, Model, Working directory | `backend`, `model`, `working_directory` | restarts the agent |
| Auto-pause after (minutes, 0 = off) | `auto_pause_after` | now |
| Channel binding | `channel_id` | restarts AgEnD |
| Stuck timeout (minutes) | `hang_detector.timeout_minutes` | agent |
| Agent mode, Tool set | `agent_mode`, `tool_set` | agent |
| Tool progress; Bot-to-bot messages in topics (full / summary / hidden); Log level | `tool_progress`, `cross_instance_visibility`, `log_level` | now |
| Require a delivered reply | `reply_completion_guard` | now |
| Daily tips (an on / off switch; always posted in General, never by DM) | `tips` | now |
| Lightweight mode, Fallback model | `lightweight`, `model_failover` | agent |
| Agent instructions (was System prompt) | `systemPrompt` | agent |
| Tags | `tags` | now |
| General topic (fleet dispatcher) | `general_topic` | AgEnD |
| Status emojis (Received, Queued, Processing, Delivered, Failed, …) | `status_emojis` | agent |

**Runtime** (alpha; Windows computers, #2936/#2953) — **Use this PC's Windows CLIs** (`runtimes.windows_cli`), **Allow
other Windows PCs to pair** (`runtimes.remote_runtime`), **Agents at once on each Windows PC** (1–16, default 4);
**Connect a computer** shows a one-time PowerShell install command (15 minutes, one use; treat it like a password) and,
under **Manual options**, a pairing code. Each computer: its CLIs (**Install a CLI**, **Update to *version***, only while
that PC's owner allowed it there), its accounts, and its update status. See docs/remote-runtime.md. **This PC → Detect again** needs AgEnD on Windows or WSL with interop; elsewhere it says why and what to do (pair a computer, turn interop on, mount `/mnt/c`).

**Notifications → Host monitoring** (「主機監測」): **Monitor this computer** and **Include agent footprint** are off by default; off is explicitly saved as false. On a supported computer, **View host health** opens Fleet → Host health. Sampling runs every 30–60 seconds; local history is capped at 64 MiB. It uses a background history worker; memory and write costs vary by computer. Agent footprint is a separate opt-in: one bounded process snapshot per minute. The administrator page shows CPU as a share of total computer capacity, descendant RSS estimates, known output-file sizes, and shared service overhead separately. Workspaces are not scanned. Turning monitoring off asks before deleting its history, then waits for physical close and cleanup; a failed cleanup is not a clean Off state. Off starts no monitoring collector, timer, worker or history file.

Under **Host alert settings → Resource → Memory**, **Alert only at critical** (「只在嚴重時警示」) defaults on for a new macOS memory rule and off on Linux/WSL. An explicitly saved choice wins; an older saved memory rule without this option keeps it off. Turn it on to suppress Elevated warnings; Critical still needs its usual one-minute hold and Normal still needs two minutes to recover. Applying it retires an existing Elevated warning and its queued notice without sending a recovery message; an existing Critical incident stays open until normal recovery. The choice is saved with that memory rule in the separate alert-settings sidecar, not fleet.yaml. It changes alerts, not memory collection or the computer's pressure state. Reading the page does not rewrite saved rules. Saved rules also apply next time monitoring starts.


**Fleet → Host health** (「主機狀態」, administrator only) shows current CPU, memory/pressure and relevant disks, with 1h / 24h / 7d / 30d recorded trends. Refresh reads caches/history; it does not start a new probe or turn monitoring on. Missing data stays unavailable, stale values keep their last-success time, and chart gaps are not zero. New history says **Collecting history…** until enough recorded buckets exist for a trend. WSL CPU/memory are WSL's figures; the Windows drive holding its virtual disk is separate. If that drive is unknown, choose it in Monitoring settings. The drive choice is kept in a private local sidecar, separate from fleet.yaml, so this choice does not prevent an older release from starting; missing or invalid sidecar data uses automatic detection. macOS APFS volumes can share free space: never add those values together; available memory is an estimate and unknown pressure is not Normal. Unsupported computers say so instead of offering a misleading enable link.

Host alerts use per-resource warning/urgent thresholds and recovery holds. Settings → Notifications → Host monitoring controls Needs you and General destinations and thresholds. General starts off to avoid duplicate notices from the existing disk-watch script; arrange that handoff separately. Acknowledgment leaves an issue visible; snooze is bounded to one day, and urgent escalation bypasses a warning snooze. Delivery failures retry with bounded backoff; only successful delivery advances reminder time. Host incidents and their actions are administrator-only. `/sysinfo` includes a cached monitoring summary and never starts monitoring probes. Turning monitoring off also fences queued alerts and removes their bounded local state.

History retains up to 24 hours of raw data and 30 days of five-minute rollups, subject to the shared cap. Below 2 GiB free on state storage or the verified WSL backing drive, history pauses and current samples remain in memory. Recovery needs both above 4 GiB for ten minutes. Agent raw samples retain up to six hours and rollups up to seven days within that same cap, possibly less at capacity. The independent existing disk watcher is unchanged.

**Notifications** — **Quota notices** (「用量提醒」, #3302): one reminder per account at the **Remaining percentages**
and **Periods** you choose, shared by its agents, **Send to** General.

**Chat & connections** — connections (the bots): ClassicBot rooms have an **Account** field in their **Runtime & model** (alpha, #3690); **New connection**: type, bot token (**Verify**), Discord server or Telegram group,
your user ID. It starts without a restart when AgEnD already runs another connection and nothing else at fleet level
changed; a fleet's first connection (or a change to an existing one) offers **Restart AgEnD**. Per bot: **Access mode** (locked / open / pairing) and **Allowed users** —
`channels[i].access.*`, staged, restarts AgEnD, asks before opening access; **Guild/Group id** and General channel /
forum topic with **Verify the new binding** (applies directly after a confirmation); **Status emojis**; Advanced →
**Replace** the token (saved to `~/.agend/.env`); **Delete this bot** (the token stays in `.env`). **Provider API keys**:
**Verify & apply**, used by new processes.

ClassicBot (in **Chat & connections**, `/settings/chat#classicbot`) — per room **Settings**, **Pause / Wake**. The room dialog writes `classicBot.yaml`
`channels.<key>.*`: Backend, Model, Auto-pause after, **Collaboration mode** (`collab`), **Web echo** (`web_echo`),
Advanced **Context lines** (these restart the room's agent); Tool progress and Require a delivered reply (now).

**Shared agent settings** (two cards: *Shared agent settings*, which an individual agent can override, each with "N/M in use" and the agents that set their own; and *System & channels*, one value for the whole fleet; a note about what saving costs appears under a field only once it is edited) — **Project folders** (`project_roots`: where New agent may put an agent; empty = anywhere;
changing it waits for a fleet admin's OK) and the fleet defaults (`defaults.*`): **Language (bot replies)** (`locale`: Auto / en / zh-TW), default
backend and model, auto-pause, tool progress, bot-to-bot visibility, reply guard, **Native replies trigger ClassicBot**
(`reply_triggers`: a native reply triggers a ClassicBot bot; off by default, #2576); Advanced: tool set, agent mode, log
level, **Hang detector** (on/off and its minutes) (`hang_detector.*`), **Startup concurrency** (1–20) and
**Stagger delay** (`startup.*`, restart AgEnD). ClassicBot defaults (in Chat & connections; `classicBot.yaml defaults.*`): default backend, tool
progress, reply guard, **Native replies trigger ClassicBot** (`reply_triggers`, also per room), **ClassicBot admins**,
**Allowed guilds**.

A shared **model** belongs only to the backend selected beside it. Its inheritance count includes agents on that backend,
not the whole fleet; agents with their own model keep it. ClassicBot follows room → matching ClassicBot defaults → matching
Fleet defaults → CLI default. Changing the shared backend clears its old model selection so it cannot carry another CLI's id.
Before saving a shared backend/model edit, **When to use the new backend or model** offers **Next restart · no restart now**
(the safe default, no process restart now) or **Restart running agents now** (confirmed before any writes).
The restart confirmation names and counts only the running agents it will restart; consent applies only to that named list and the exact saved write. A concurrent default save or runtime replacement leaves adoption deferred instead of inheriting an earlier restart choice. Stopped and paused agents stay stopped. **Saved · applies on next restart** is a pending adoption, not a successful model switch.
Later unrelated Settings applies/reloads do not restart an agent just for that deferred default; other cold settings keep their
normal rules, and an agent's explicit restart adopts the saved defaults. This shared-settings path does not send a CLI `/model`
command; an individual model switch keeps its existing backend-specific behavior.

**Access & security** (sessions, browser terminal, public link and fixed address, guests, web authority; web echo is in Chat & connections, the Log tab and usage over the link in **Web dashboard**) — all apply at once; loosening waits for an admin; disabled over a public link.
| Label | Key |
|---|---|
| Session length, hours (1–720) | `web.session.local.absolute_hours` |
| Sign out after unused for, hours (1–720) | `web.session.local.idle_hours` |
| Allow the browser terminal (the `/login` terminal) | `web_terminal.enabled` |
| Terminal session minutes (1–20) | `web_terminal.ttl_minutes` |
| Web echo | `web.echo_to_channel` |
| Log tab: each agent's steps | `web.log_tab` |
| Web sign-in notices (Topic / Off; never by DM, guest and public-link notices always post) | `web.notify_login` |
| Offer temporary public web links | `web.public_link.allow_public` |
| Public link minutes (1–480; with a fixed hostname 0–10080, 0 = no expiry) | `web.public_link.ttl_minutes` |
| Reopen the public link when AgEnD starts (fixed hostname only) | `web.public_link.auto_open` |
| Tunnel protocol (http2 / quic / auto) | `web.public_link.protocol` |
| Over the public link: Session length, hours (1–168); Sign out after unused for, minutes (5–1440) — longer than 8 h / 30 min only with a fixed hostname (alpha, #3711) | `web.session.public_link.absolute_hours`, `.idle_minutes` |
Alpha (#3570): the section opens on an **overview** — who is signed in (sign a device out), the ways in from outside
(**Close the public link now**), your **Owner verification**, and links to Hub, Windows computers and AI accounts.
**Shared pages** lists the pages shared from a preview (**Stop sharing**).
Shown read-only ("Set in fleet.yaml"): `web.allowed_hosts`, `view_access`, `preview`, `preview_port`,
`preview_origin`, `preview_on_public_link`, `usage_panel`, `search` (`retention_days`: unset and 0 = no age limit,
300,000-row cap), `provider_secrets`, `upload_max_file_mb`,
`upload_max_total_mb`, `web_terminal.bind`, `web_terminal.tunnel`.

**Advanced** — on top, **Version and update** (「版本與更新」): **Current version**, **Update line**, **Latest**,
**Last checked**, **Check for updates**, the update card with its buttons, **Updates on this machine**, **Don't update
during** and its own **Advanced** (pin, longest wait for idle) (see [Updating AgEnD](#updating-agend)). Below: fleet.yaml as **YAML / JSON**, **Edit / View**, **Copy**, **Download fleet.yaml**; **Apply**
(edit mode) adds the edit to the bar, and Save writes it. While it waits, Agents, Shared agent settings and the
connections are off (and the setup wizard); while those have unsaved changes, the editor only reads.

Routine automatic additions to fleet.yaml keep existing source lines, including comments and inline collections, rather
than reprinting the file. Normal setting edits keep flow collections and leave long lines unwrapped. Existing validation
and alias-isolation rules still apply.

**Setup wizard** — agent (backend, directory, name) → platform → token and server/group, your user ID → preview →
**Create and start**. The directory may be left empty: the agent gets its own folder, `~/.agend/workspaces/<name>`
(shown under the field); one that is entered must be absolute. On a Telegram or Discord connection the first agent
is named `general` by default and becomes the fleet's General, in the chat's General topic or channel, when its
directory is left empty; with a directory it is the worker `agent-1` and the fleet adds its General in its own folder.
Once a fleet has a connection or a General, a new agent can't be called `general`.

**First setup, before any fleet** (`agend setup`, the page the Windows installer opens): the same steps on its own
page, in English or 繁體中文 (the browser's language; the button at the top switches). The working directory may be
left empty: the agent then gets its own folder, `~/.agend/workspaces/<name>`, shown under the field and created
when the host confirms; a directory that is entered must be absolute.

## Updating AgEnD

**One update card per fleet** (M-3770). The same card shows in three places, and an answer in one shows in the others:
the web's top line, Settings → Advanced → **Version and update** (「版本與更新」), and a message in General's chat topic.
It is edited to the newest version on the install's own line, never one card per version. Only a fleet admin answers
it; guests and agents can't update.

- **The card:** **AgEnD *X* is ready.** (「AgEnD X 可以更新了。」) and one line that says only what is true here. On a
  service install it reads "Your work continues; if the new version won't start, AgEnD tries to roll back to *Y*."
  (「工作不會中斷；新版起不來時，AgEnD 會嘗試退回 Y。」). This is best effort: the package and its service unit are put
  back, not AgEnD's data. Where this setup can't restart AgEnD by itself, the line says to check on it afterwards.
- **Update when idle** (「閒置時更新」), the main button, waits until no agent is working, then updates. While it
  waits, the card names who it waits for ("Waiting for: A, B and 3 more" / 「正在等：A、B，另有 3 個」), with
  **Update now** (「立即更新」), **Pick a time** and **Cancel** (「取消」). Update now asks once, naming how many agents
  are working; they stop for a few minutes and pick up where they were. A wait longer than `updates.maxIdleWait`
  (24 h by default) gives up and the card asks again.
- **Pick a time** (「選個時間」): tonight (22:00), tomorrow morning (08:00), or another day and time within 7 days
  (24-hour). At that time it still waits for idle. While scheduled: **Update now**, **Cancel**. Only a machine where
  AgEnD can update itself takes a schedule (below); elsewhere the button isn't offered.
- **Not now** (「先不要」) is one choice for the whole fleet, kept on the server: the card comes back a week after the
  last answer, whatever versions arrive meanwhile. There is no "skip this version"; to stop offers, pin a version.
- **In General's chat** the card is a message with **Update when idle / Tonight / Not now** (「閒置時更新／今晚／先不要」).
  Each later state edits that same message ("Updating to *X* as soon as your agents are idle. · answered by …"). Someone
  who isn't a fleet admin is told privately, and the buttons stay. It replaces the old daily "Run: /update" post. A
  web-only fleet gets no chat card; its top line covers it.
- **`/update`** typed in a chat (fleet admin) or in a web chat (it opens the Update dialog) still updates at once, after
  the same machine checks. Progress: **Step *n* of 4** — preparing, downloading and installing, installed and
  restarting, starting ("Closing this page does not affect the update."). A failure says why (**the update source
  could not be reached** / **no permission to install** / **did not finish**), whether anything changed ("AgEnD is still
  v*X*; nothing was changed."), with **Try again** and **See the full log**. After it: **AgEnD is updated to v*X*** ·
  **Reload this tab to use the new version.** A tab left open across an update may show **This tab is older than AgEnD
  now.** (這個分頁比 AgEnD 舊。) with **Reload this tab**; nothing saved is lost.

**Updates on this machine** (「這台機器的更新」, in Version and update): AgEnD checks whether it can update itself here,
when it starts, once a day, and again right before every update. Three outcomes:
- **✓ AgEnD can update itself here.** Scheduled and idle-waited updates are allowed.
- **◐ Updates here need you:** only an admin's own press updates it (no schedule), with each reason as a sentence. Not
  running as a service, lingering off, a linked or development copy, another AgEnD install under the same user.
  - **Lingering off** ("AgEnD stops when the *u* account signs out…"): **Keep AgEnD running after sign-out**
    (「登出後讓 AgEnD 繼續執行」) turns it on (`loginctl enable-linger`, no restart; agents keep working), then checks
    again. If the computer doesn't allow it, the block says so in place of the button and the line keeps the command:
    `sudo loginctl enable-linger <user>`.
  - **Not running as a service:** **Install as a service** (「安裝成服務」) asks first ("Install AgEnD as a service?":
    every agent stops briefly, then picks up its conversations again, and the page reconnects by itself), then runs
    this install's own `agend install`; **Install and restart** (「安裝並重新啟動」). While it installs, the block says
    so and the card's other buttons are off; back as a service, the line is ✓. If it refuses, the block gives the cause
    in plain words, the command's own words as a detail, and the next step (on WSL before 2.6.0: `wsl --update`;
    elsewhere check `systemctl --user status`); the button comes back after **Check for updates**. **How to fix**
    (「修正方式」) gives `agend install` to run as the same user (no sudo) in a terminal on the computer AgEnD runs on;
    to go back, `agend uninstall`.
  - **No write access to the install:** no update button anywhere. **How to update** gives `sudo agend update` (in a
    terminal on the computer AgEnD runs on), or reinstall with the one-line installer.
- **✗ AgEnD can't update here until this is fixed.** For example: a source checkout, another copy on the PATH, two installs sharing
  one home, too little disk space, the update source unreachable (network or proxy), a rehearsal or test running, a
  container (update the image), a Windows Runtime (it updates itself), or a Node too old for the new version. No
  banner; **Needs you** lists it, as it lists an update that failed.

**When AgEnD updates** (also Version and update): **Don't update during** (「這些時段不更新」), days and 30-minute times
when an idle-waited or scheduled update doesn't start: it waits for the window to end (`updates.pause`). **Update now**
and `/update` still update at once. Under **Advanced**: **Pin to a
version** (no update is offered while pinned; `updates.pin`) and **Longest wait for idle** in hours (1–168, default 24;
`updates.maxIdleWait`). A change that lets updates go ahead sooner (removing or changing a window, lifting or changing
a pin) waits for a confirmation, like other held settings; one that only holds updates back applies at once.

The card stays on the install's line: an alpha install updates to the newest alpha, a stable one to stable. Going from
alpha back to stable is `agend rollback <version>` on the host, never offered here.
Once the admin has answered the update card (waiting for idle, or a picked time), a phone or a narrow window shows it as
one line: **AgEnD updates when idle** / **AgEnD updates Thu 22:00** (「AgEnD 閒置時更新」 / 「AgEnD 週四 22:00 更新」) and
**Change** (「變更」), which opens the full words and buttons; **Hide** (「收起」) folds it again. Opening or hiding it
decides nothing: only Update now, Pick a time or Cancel change the update. A desk window always shows the full line.

## Look

For an agent changing its *own* look, the `web-appearance` skill has the tools and limits. What a person sees in
Settings → **Look**, card by card (the app icon and card upload limits are in **Web dashboard**; following reduced motion and custom CSS off here are in **Preferences**):
- **Colours** — **Other…** (「其他…」) in the theme menu, or **Choose…** (「選擇…」) in Look, opens a centred chooser: Default, Clear Sky / 晴空,
  Meadow / 青草, Night Violet / 夜紫 and Mint / 薄荷. Every palette works with System, Light and Dark; changing the
  appearance keeps the palette. Choices preview at once; **Apply** keeps them, **Cancel** or Escape puts them back.
  Meadow adds a soft sage gradient and an original static leaf/grass texture behind the chat.
  The palette is kept in this browser. Agents' own themes and the person's custom CSS still take precedence.
- **Agents' themes** — **Show agents' themes, effects and widgets**; off, every chat looks the same and pictures and
  ring colours fall back to the bots' own (all devices).
- **Ambient effects** — an agent's falling petals, snow, rising lanterns, twinkles or stars on a click, drawn behind
  its chat by the dashboard (data only, no consent needed). They show by default, the public link too; the chat's ⋯
  menu says why one is not showing (choosing the line fixes it there) and offers **Clear the ambient effect** /
  **Clear the click effect**. With the system asking for reduced motion, the chat says once per device that effects
  are on, with **Turn off here**. General can set or clear one for the user (`set_web_settings`, `what: "ambient"`).
- **Identity colours** — each agent's colour in the sidebar comes from, in order: a person's pick (⋯ menu →
  Colour…), the agent's own, its bot's Discord role colour, or an automatic soft colour. Choose where it shows (Name /
  Left bar / Ring) or **Turn off colours** (the picks are kept).
- **Identity cards** — Small / Medium / Large for all cards; a card's own S / M / L overrides it.
- **Your sidebar widget** — a small panel under the instance list built from JSON (no HTML or script), with live
  values such as `fleet.working` and `fleet.needs_you`; agents can't change it.
- **Custom CSS (yours only)** — your own CSS on every device you sign in on, never on Settings, never others'; it
  can't load from the internet (put pictures and fonts under Assets: PNG, WebP, JPEG, GIF, WOFF2, 1 MiB in total).
  **Save and try**, then **Keep** within 15 s or it reverts; **Turn off (all devices)**; earlier versions **Use
  this**. If something is hidden or broken, open the page with `?safe=1`, or tick **Turn off custom CSS on this
  device** (in Preferences).
- **Restore defaults** — resets this host's appearance settings (it lists what it resets first).

Moved out of Look in 2.3.2 (#2347). **Preferences** (this device only): **Effects: follow the system's reduced-motion
setting** (off by default): on, ambient effects stay still while the system asks for reduced motion. Otherwise they play, with one shared one-time chat note and a local action to follow the system. And **Turn off custom CSS on this device**. **Web dashboard**: the **App icon**;
**Identity card upload limits** — portrait and banner size limits and per-agent picture quota (`web.appearance.*`);
lowering applies at once, raising waits for an admin.

**What an agent can change for the user.** A worker changes only its own look (the `web-appearance` tools); before
#2064 everything on this page was the person's. Since #2064 (2.2.5) General, coordinators and
full-profile instances get `get_web_settings` / `set_web_settings`, which go through the same checks as the page;
workers don't. The `web-appearance` skill's **For the user** section has the details. In short: General can change
the host's appearance settings, one agent's identity colour, ambient effects and Restore defaults; for custom CSS it can save a version **on trial**, keep or revert
the trial, switch to an earlier saved version, or turn CSS off — and it keeps a trial only once the user says they like
it (the user's decision). Still the person's own click on the page: choosing files from their computer
(upload CSS assets), the per-browser switches (custom CSS off on this device, Pause/Resume), and the
card upload limits. The docs' "Asking General to change it for you" says the same for people.

## Troubleshooting

**Blank dashboard / can't connect (WSL).** The dashboard listens on 127.0.0.1:`health_port` inside WSL; Windows
reaches it through WSL's localhost forwarding. Compare the two sides:
- in WSL: `curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:19280/health`
- in Windows PowerShell: `curl.exe -sS -o NUL -w "%{http_code}" http://127.0.0.1:19280/health`
Any HTTP code (200, or 503 when the fleet is degraded) means that side reaches the listener; `000` means no
connection. A 403 "Host not allowed" means the name used isn't localhost/127.0.0.1 — add it to `web.allowed_hosts`.
If WSL answers and Windows doesn't, the forwarding is the problem: try `http://localhost:19280` vs
`http://127.0.0.1:19280`, or the SSH tunnel in docs/web-dashboard.md. **Do not** tell the user to kill `wslrelay`
or run `wsl --shutdown` — that stops every WSL program, AgEnD included. Changing WSL's networking mode is the user's
own decision. If the port is taken by something else, chat says "Dashboard unavailable — health port … is already in
use".

**Preview "connection refused" / "did not answer within 3 s".** The preview frame comes from the second port
(`health_port + 1`). Over SSH, forward that port too (`-L 19281:127.0.0.1:19281`). Through a proxy or tunnel the two
names are kept apart: the **dashboard's** external name goes in `web.allowed_hosts`, and `web.preview_origin` must be
a **different** host name, mapped to the preview port, that is neither the dashboard's `hostname` nor in
`web.allowed_hosts` (the validator refuses a preview origin the dashboard answers to). "Something else answered on
the preview port": another program holds it — change `web.preview_port` (restart). If fleet.log says "Preview
listener unavailable", the port could not be bound (older versions' cards then wrongly said previews were turned
off).

**Public link fails at once.** Read the step list the bot posts and daemon.log's "Public web link … startup failed":
- "another tunnel is still running" — a `/login` link or an unconfirmed old tunnel; wait for it to end, or close it;
- "Cloudflare is limiting new temporary links from this machine" (HTTP 429) — try later; the local dashboard still
  works. On a preview, the notice links to **Set up a fixed preview address** (Settings → Access, at the fixed
  address); Download still opens the file;
- "cloudflared stopped before it gave a public address" / "could not be started" / "the download did not complete"
  — the tunnel program failed or couldn't be fetched (network, proxy);
- "Cloudflare gave no public address in time" — only after a real 60 s wait;
- no steps at all: `web.public_link.allow_public: false`, or the sender is not a fleet admin.

**"Your session has ended."** It lasted its 48 h (or the idle limit), a public link closed or ran out (at most 8 h) or sat 30 min idle,
or someone ran `/web revoke`, **Sign out everywhere** or `agend web-token rotate`. Get a new code: `/web`, **Send me
a new code**, or `agend web` on the host. "No session — open the dashboard link again" means the browser keeps no
cookies for the site.

**No live updates ("it only refreshes every few seconds").** The page normally keeps one live stream; if nothing
arrives within 15 s, it stays silent 30 s, or a proxy buffers it, the page polls every 5 s instead and retries the
stream in the background. Nothing is lost except immediacy (the Log tab may lag up to 30 s). A public link always
polls. "Can't reach AgEnD — it may be restarting" means even polling failed.

**Usage meters missing.** `web.usage_panel: false`, the window is narrower than 1200 px (use the Usage button), or
no instance uses that provider.

**Settings won't change something.** Over a public link, Web settings and appearance are read only; a loosening
change waits for an admin's confirmation in General chat; a value in the "Set in fleet.yaml" list must be edited in
fleet.yaml (Advanced, or the file) and `agend reload`.


For the Hub's **My shared agents → Who may ask** person/name search, AD group grants, expiry and revoke controls, load the `hub` skill. Those controls use the Hub's company-account session, not this Fleet dashboard's guest grants.

## General contact-change proposals

A held message from an agent, or from a ClassicBot room to an agent, also gets its own card in General on the target's
Discord or Telegram, with **Approve once** / **Decline**. Only someone who may decide it can use them (anyone else is
told so, and the card stays). Deciding it anywhere else, on the web or with another card, closes the card. A proposal
(below) is a separate path: General posts a card that the admin must **Confirm**.

General can call `contact_state` (read-only) to see held messages, rules, room modes and restricting origins, and `propose_contact_change` with a structured `change`: room `mode` (`restricted` or `legacy`, which is unrestricted), `ticket-decision` (the ticket ID or the 9-character short ID people see, approve-once/decline, optionally exact originating-person keys and expiry/uses), `grant-adjust` (expiry/uses only), or `grant-revoke`. A refusal says why and what to do next. The daemon freezes the current revision and identities and posts its own confirmation in the target connection’s Discord/Telegram General. An authorized person must press Confirm; the tool call, a quoted approval, or General's own buttons never apply it. The card expires after five minutes; a changed revision, route or incarnation requires a new proposal. Unknown origins remain approve-once only. Host-only targets and unavailable platform routes use web Permissions/Authorizations. Contact approval never restricts what the receiving agent does afterward.
