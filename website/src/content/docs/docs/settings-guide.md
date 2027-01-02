---
title: Settings guide for 2.5
description: Find each dashboard setting, its built-in default and who can change it.
---

<!-- Generated from docs/settings-guide.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

Open **Settings** in the dashboard sidebar. To find a field without knowing its tab, press **/** in Settings and type its label or configuration key. **You** contains personal and device preferences. **Fleet** contains settings that affect other people and agents. Guests have no Fleet Settings page.

A signed-in Fleet administrator can manage the Fleet, including over an authorized public link. Some controls specifically require the owner's verified session, the AgEnD computer, or permission on a paired PC. Those exceptions are identified below. The **Default** and **Inherited** labels show where the effective value came from. A value entered during setup can already differ from the built-in default.

Edit a field or choose **Done** in its dialog, then read the pending-change bar. **Save** lists what applies immediately, what restarts one agent, and what needs a Fleet restart. **Discard** drops the draft. Leaving with unsaved changes shows the same number of edited fields as the save bar, including agent settings. A change that needs a restart can remain saved until you choose **Restart now**. A card with its own Save, Connect or Revoke button performs the action described there. The screenshots show AgEnD 2.4.0 running an isolated example Fleet.

**What moved since 2.3.5?** Old tab addresses redirect to the corresponding Settings view.

| Where you looked in 2.3.5 | Where to go in 2.4 and later |
| --- | --- |
| Device preferences for theme | Look. Language and names stay in Preferences. |
| Agents for backend sign-ins and keys | AI accounts & keys. An individual agent's account selection stays in Agents. |
| Agent defaults | Shared agent settings, at the same address. |
| Windows CLI | Runtime for the AgEnD computer and paired computers. |

Custom CSS was already under Look in 2.3.5, ClassicBot under Chat & connections, and signed-in devices and public links under Access & security. A legacy ClassicBot link opens its section directly.

## Preferences

Choose how the dashboard addresses you and displays your list. The signed-in operator changes these personal preferences. Use **Save name** to apply a name immediately.

- **Name** starts with the account identity or `web-user`. Enter a display name or use the account name again. **Names** puts the nickname first by default; choose **Real name first** to identify the instance by its configured name.
- **Language** selects English or Traditional Chinese for the dashboard; the initial language follows the detected locale. The reply language lives in Shared agent settings.
- **Sidebar agent list** starts compact on desktop and detailed on phones. In compact mode choose the display or instance name. **Allow HTML previews** is initially off.
- **Keep recent chats in this browser** is on for administrators. It keeps the text of the last 50 messages of 10 chats, encrypted, for at most 7 days, so a chat you open again shows at once. **Delete saved chats** removes the copy.
- **Replay tour** reopens the chat tour on this device. **View shortcuts** shows the keys for search, chat and Settings.

<img src="/AgEnD/assets/settings-guide/preferences.en.png" width="1320" height="1061" alt="Preferences tab in the example Fleet" loading="lazy">

## Look

Change the operator's appearance preferences. Controls marked **This device** apply only in the current browser.

- **Theme** follows the system until you choose Light or Dark. **Colours → Choose** previews Default, Clear Sky, Meadow, Night Violet and Mint. Apply or cancel the palette on this device. **Settings content width** applies immediately; choose 1000, **1200** (default) or 1440 px.
- **Phone keyboard** (this device, trial) applies immediately and chooses what moves when a phone's keyboard opens: **The page moves up (default)**, **Only the input box moves**, **The chat moves with the keyboard**, or **The phone moves the page**.
- **Identity cards** start at Medium; choose Small or Large, or override an individual card's size. **Identity colours** can appear on the name, left bar and ring; all three start on. Turning off colours keeps your choices.
- **Show agents' themes, effects and widgets** starts on. **Effects: follow the system's reduced-motion setting** starts off on this device.
- **Show CLI icons on avatars** and **Show CLI icons in the compact list** choose where CLI icons appear.
- **Your sidebar widget** accepts a personal widget definition. **Custom CSS** starts without a personal sheet. Add assets, save and try a revision, then keep it within 15 seconds or it reverts. Select an earlier version, disable it everywhere, or switch it off only on this device. **Mods** lets the operator inspect, import, enable or remove an optional modification; review what it changes first. **Restore defaults** lists the appearance choices it will reset before applying them.

<img src="/AgEnD/assets/settings-guide/look.en.png" width="1320" height="940" alt="Look tab in the example Fleet" loading="lazy">

## Agents

**high (default)** means no effort is set for this agent and its CLI reports using high. Your own setting takes precedence. With no setting or reported level, agents that support effort show **auto**.

Find an agent to change its settings or lifecycle. Fleet administrators can create and manage agents. Runtime and Status filters start at **All**. Search narrows the list and **Clear filters** restores it.

- **New agent** asks for backend, runtime, account, model, name and working directory. An empty directory uses the agent's own workspace. The setup wizard can also create the first General and connection. **Start**, **Stop**, **Pause** and **Wake** act on the selected agent. **Delete** is staged and identifies the associated chat topic before saving.
- In **Settings → Basic info**, edit display name, description and tags. Non-Windows agents also have an instructions card. Edit instructions there. **Export** saves a portable template. **Load template** previews the fields it will fill. New agents have no custom instructions or tags unless configured.
- **Runtime & model** selects the execution computer, available CLI/backend and model, and shows the supported reasoning effort. **Refresh models** refreshes the choices. The account picker appears for non-Windows agents on backends that support named accounts. An unset account follows the Fleet default. Leave the model unset to inherit the configured shared model when a non-Windows agent uses the Fleet default backend. Otherwise an unset model uses the CLI default. Changing the execution computer keeps its conversation history separate.
- **Execution mode**, for a Grok or Antigravity agent, is **Terminal (tmux)** by default. **ACP (no terminal)** runs it over the CLI's Agent Client Protocol: it has no View tab and can't answer Hub questions. Switching starts a new conversation.
- **Workspace** selects where files are read and written, and holds auto-pause, stuck timeout, agent mode, tool set, the delivered-reply guard and lightweight mode. **Channels** manages the chat binding, General topic, tool progress, bot-to-bot visibility and status emojis. The fallback model is under **Runtime & model**. **Advanced** has dashboard access and log level. Use **Inherit** to remove an override; the field identifies the Fleet setting or built-in value. The change bar identifies any restart.
- **Quick replies** holds the messages shown above the agent's message box; teams have their own list. A list holds 3 by default, and an administrator can set **Quick replies per list** from 1 to 10 for every agent and team. Lowering it keeps the replies already saved. **Read soul.md after a compaction**, under **Tools & modes**, is off by default and suggested for General and the board leader: after the conversation is compacted, AgEnD tells the agent to read its soul.md before it continues. Each agent's **Details → Loaded every session** card lists the instruction files loaded on startup with their byte sizes and known limits (**Near limit** at 80%, **At limit**, **Over limit**; advisory **Recommended** labels for Kiro; `soul.md` listed separately as **Read on request**). When a file goes over a limit, Fleet administrators get a private notice; if any file can't be read, the card notes that limits and **Total** may be incomplete. For an Antigravity agent, the page also warns when several Antigravity agents share one working directory. When the agent's own worktree has uncommitted changes, **Delete** says how many; deleting discards them, and the branch and its commits stay.

<img src="/AgEnD/assets/settings-guide/agents.en.png" width="1320" height="799" alt="Agents tab in the example Fleet" loading="lazy">

<img src="/AgEnD/assets/settings-guide/agents-soul.en.png" width="816" height="489" alt="Tools &amp; modes in an agent's settings, with the switch Read soul.md after a compaction." loading="lazy">

## Runtime

Windows Runtime is experimental. Choose where Windows agents run. Fleet administrators manage these controls. On a paired PC its owner must also enable local management before installing a CLI or managing accounts there.

- **Use the AgEnD computer's Windows CLIs** is first on the page: it is all the AgEnD computer's own Windows needs. Once it is on, press **Detect again** on the **AgEnD computer** card. **Allow other Windows PCs to pair** is under **Runtime policies** and permits connections from other computers. Both start off. **Agents at once on each Windows PC** limits persistent terminal agents on each PC and defaults to 4 (1–16). Agents that run once per message have a separate execution limit.
- **Connect a computer** is for another Windows PC. It offers a single-use PowerShell installer or **Manual options** for a pairing code/ZIP. Manual pairing requires comparing the fingerprints and approving the PC. Over the fixed public link this needs a verified administrator, and you enter an address of the AgEnD computer that the other PC can reach directly: a Runtime never connects through the link. Over the temporary link a verified administrator can approve a PC, but there is no install command or package.
- **AgEnD computer** shows CLI diagnostics and **Detect again** where supported. **Connected computers** starts empty. Refresh the machines or a machine's CLI inventory, inspect versions and accounts, install/update an available CLI, repair an installation or revoke pairing from its card. A disconnected machine shows its last inventory. [Windows runtime guide](../windows-runtime/)

<img src="/AgEnD/assets/settings-guide/runtimes.en.png" width="1320" height="940" alt="Runtime tab in the example Fleet" loading="lazy">

## AI accounts & keys

If Claude has ended a subscription sign-in, choose the account and sign in again, even if idle or paused agents still use it. After sign-in, affected agents restart and paused agents wake up. In **Get a token for me**, choose **Open sign-in page**. Paste the code returned by Claude into **Authorization code**, then choose **Submit authorization code**. The helper saves the resulting token encrypted. Use the separate setup-token field only if you obtained a setup-token yourself.

Fleet administrators use the AgEnD computer's account cards and the separate rows for paired computers. An agent without an explicit profile follows its backend's Fleet default, initially the default connection. The connection state comes from the CLI.

- **Connect / Reconnect** opens the available provider flow. **Add account** creates a named profile for a supported CLI. Select **Fleet default**, switch an agent's account, or use **Move agents here**. **Disconnect** signs out; **Remove** deletes an unused named profile. Read the affected agents and ClassicBot rooms first.
- **Keep connection alive** is off until selected per account. Optional **Backup renewal** for Claude is also off. Installation and account options depend on the backend and machine. An absent CLI may offer **Install**; an older one may offer **Update**. Claude's npm install can offer **Switch to native install** and then a separate cleanup. OpenCode 2 (`opencode2`) installs and updates its checked version in `~/.opencode/agend-v2` on the AgEnD computer without changing your OpenCode 1.x command (host-only, no dashboard sign-in; configure your provider in OpenCode 2).
- **Provider API keys** apply to the AgEnD computer. Management is initially disabled (`web.provider_secrets`); when configured, administrators can verify and apply a key for new processes. Keys are separate from named subscription accounts. [Fleet operations](../fleet-operations/)
- **Claude account switches** on the AgEnD computer keep the agent's conversation, also when the agent is paused or stopped. If that isn't possible, the agent's chat says so.
- **Old Claude conversation copies** lists copies for which the current account has a newer one. Choose **Review copies**, then **Clean up**; you can **Restore** a copy for 7 days. When an agent moves to another named account or to the default account, AgEnD puts the old copy away by itself once the conversation goes on under the new account, so that usage tools don't count it twice. Such a copy shows **Kept until you restore it**. AgEnD does this only for a named account's copy that it can confirm is unchanged, fully carried over and no longer in use. Copies in the default account stay where they are.
- **Default Claude Code usage sign-in**: connect a **usage sign-in** on the Default Claude Code connection to see your plan and model limits while agents keep using the setup-token. When a Claude usage sign-in's access token can't be renewed, the account card, sign-in dialog and sidebar all prompt you to sign in again.
- **Antigravity account switches**: moving an Antigravity agent to another account keeps its conversation, as Codex does, because each agent stores its conversations under its own `agy-home/conversations/` folder and only the sign-in changes. External tools that read Antigravity conversations, such as usage reporters, should read each agent's `agy-home/conversations/` folder.
- **View usage** on an account opens AI subscription usage at that account, and there the account's ⓘ has **Manage this account** to come back here. AI subscription usage also lists signed-in accounts on the AgEnD computer that no agent uses, including for an administrator over the fixed link; a temporary link shows only accounts in use. Checking usage doesn't spend model quota. To renew a Claude usage sign-in, choose **Renew usage sign-in**, or ↻ in the account row in the full view when it is due (its tooltip warns about quota); in compact view, ↻ only checks usage. An account's usage details show when AgEnD requested usage, last reached the service and recorded the numbers, and count down when you need to wait. For Antigravity, Grok and Muse, ⓘ shows which agents used the most tokens on the AgEnD computer, with Antigravity's model pools listed separately.
- **Token use per agent**: at the bottom of AI subscription usage, press **By agent →** to open **Fleet → Usage**. It lists each agent's tokens for today, 7 days, this month or dates you choose.

<img src="/AgEnD/assets/settings-guide/accounts.en.png" width="1320" height="869" alt="AI accounts &amp; keys tab in the example Fleet" loading="lazy">

## AgEnD connectors

On the AgEnD computer's dashboard, or as a verified administrator over the fixed public link, open **Settings → AgEnD connectors**. Add or import an MCP server, test it, review its tools and choose the agents that can use it. Restart those agents to apply changes. Review any changes to the tool list. Importing from AI tools keeps repeated URL keys out of plain text, can move keys passed to `mcp-remote` on the command line into AgEnD secrets, and can update an existing connector on re-import while keeping its agents. The preview notes skipped settings and warns when TLS certificate checks (`NODE_TLS_REJECT_UNAUTHORIZED`) are off, and failed imports list every field that needs fixing without logging secret values.

## Shared agent settings

Set the values inherited by agents and the settings shared by the whole Fleet. Fleet administrators edit these. The count next to a shared value shows which agents actually inherit it.

- **Run General on** defaults to the AgEnD computer. Select an eligible Windows computer and save to move General's execution there. **Default backend** is Claude Code unless setup selected another. **Default model** uses the CLI default. **Refresh models** updates choices. When changing backend/model, **Next restart** is the default; **Restart running agents now** asks you to confirm the listed agents.
- **Auto-pause** is set to 120 minutes for a new Fleet (an existing Fleet without this setting stays at 0, off); **Tool progress** defaults to Off. **Language (bot replies)** starts on Auto; **Daily tips** in General start on. **Project folders** starts empty, allowing any folder; add or remove permitted roots before saving.
- In **Advanced**, **Agent mode** starts at MCP, **Tool set** follows the instance role unless explicitly selected, and **Log level** starts at info. **Bot-to-bot messages** defaults to Full, **Require a delivered reply** to on, and **Native replies trigger ClassicBot** to off. Under **Dashboard access**, Task board and Web settings start on; Appearance, Office and Office packs start off.
- **Hang detector** starts on with a 10-minute timeout. Task-board **comment** and **progress** wakes start on; no board leader is set. By default, a finished main task appears in Archive after 3 days. Under **When an assignee stops**, **Tell the dispatcher** starts on; quiet, unanswered-prompt and crash-grace times default to 60, 10 and 5 minutes respectively.
- **Startup concurrency** is automatic (2–10 based on available resources), or set 1–20. **Stagger delay** defaults to 500 ms. Saving a startup setting can require a Fleet restart.

<img src="/AgEnD/assets/settings-guide/agent-defaults.en.png" width="1320" height="940" alt="Shared agent settings tab in the example Fleet" loading="lazy">

## Notifications

On the quota card, **In effect** shows the saved rule and recipient. When you edit a rule, **After saving** previews the valid draft until you save it.

Configure host alerts and account quota reminders. Fleet administrators can change these rules. **View host health** opens the readings on a supported computer.

- **Monitor the AgEnD computer** starts on; a setting saved as off, including one saved by an earlier version, stays off. **Include agent footprint** starts off. Turning monitoring off asks before deleting stored history. On WSL the backing drive is detected automatically; choose it manually if detection is unavailable.
- **Host alert settings** defaults to **Needs you** on and **General** off. Select a resource to edit its warning, urgent and recovery thresholds. The explanatory text gives the fixed time each condition must persist. CPU defaults to 90/98/80% used; filesystems and inodes to 85/95/80% used; WSL backing drive to 60/30/65 GiB free. Memory follows pressure states. **Alert only at critical** starts on for a new macOS memory rule and off on Linux/WSL.
- **Quota notices** start on at 10% remaining for the weekly period, sent to General. Select the Fleet, backend, agent or ClassicBot rule, choose Same as default, On or Off, edit percentages and periods, then save. The reminder is shared by agents using that account.

<img src="/AgEnD/assets/settings-guide/notifications.en.png" width="1320" height="940" alt="Notifications tab in the example Fleet" loading="lazy">

## Chat & connections

The filter searches connections and ClassicBot rooms. Choose **Clear filter** if there are no matches, or **New connection** to connect your first app or bot.

Fleet administrators manage connections, web echo and ClassicBot rooms here. A web-only Fleet starts without a chat connection.

- **Connect your app** prepares a setup prompt or MCP configuration for Claude Code, Codex or another app. Choose the app and where it runs; enter the WSL distribution if prompted. **Copy setup prompt** copies configuration without a token. The local connector can chat and read tasks; it has no administrative controls.
- **New connection** asks for platform, token, server/group and your user ID. Verify the bot before saving. New access is locked with an empty allowlist unless configured. Per connection, edit the access mode and allowed users, verify a changed binding, set status emojis, replace the token, retry a disconnected bot or delete the connection. Adding the first connection may require a restart.
- **Web echo** defaults on for a bound topic. In **ClassicBot** choose a room to pause/wake or edit its backend, model, account, auto-pause, collaboration, web echo, context lines, tool progress and reply guard. Inheritable fields display the value they follow. **ClassicBot defaults and access** holds shared backend, progress, reply guard, native-reply trigger, administrators and allowed Discord guilds. Explicit admin/guild lists start empty.

<img src="/AgEnD/assets/settings-guide/chat.en.png" width="1320" height="940" alt="Chat &amp; connections tab in the example Fleet" loading="lazy">

## Web dashboard

Manage Fleet-wide dashboard features, storage and branding. Fleet administrators edit these controls; identity-card upload limits are offered from the regular dashboard and over your fixed public link.

- **Agent log tab** and **Show thinking** start off. Thinking is admin-only. **Usage over the public link** and **Office levels** start on. **CDN libraries in HTML previews** starts off.
- **Dashboard previews** (`web.dashboard_preview`) starts off and asks for confirmation when turned on. While a preview is running on the AgEnD computer, signed-in administrators can open `/preview` to try the agent list with live status. Changes stay in that browser, and the preview cannot send messages or operate agents. When no preview program is running, the switch says so.
- **Level titles for every office** uses built-in titles until you supply custom ranges or fixed titles. **Insert example** fills the editor; **Save titles** applies it.
- **Archived chat files** defaults to 5 GB shared by all agents. Save a new limit after checking current usage. The oldest attachments go first when the limit is reached.
- **App icon** starts with the AgEnD icon; choose a square image or restore the original. **Identity card upload limits** defaults: portraits 1024 × 1536 and 1536 KiB; banners 1600 × 600 and 768 KiB; 8 files and 4 MiB per agent. Raising limits requires confirmation.

<img src="/AgEnD/assets/settings-guide/web-dashboard.en.png" width="1320" height="940" alt="Web dashboard tab in the example Fleet" loading="lazy">

## Access & security

Under **Settings → Access & security → Personal assistant**, create a token and copy it when shown. Over the fixed public link this takes a verified administrator signed in with their own Discord or Telegram account, and AgEnD tells that account. The assistant connects through the local address or the fixed link, and cloud Muse needs the fixed link. Revoke the token here when you disconnect. A token made over the link is also revoked by **Not me** for that browser and by `/web revoke`.

Searching Settings for **Preview address** opens **Public & sharing**. If a fixed hostname is missing, the page focuses the prerequisite. On **Guests**, check the current chat permission and the result after saving. Guests can use chat only when guest sign-in is enabled.

Review who can sign in and how they may act. The overview distinguishes a verified identity from an administrator role. The current administrator can tighten access immediately. Loosening access is checked on Apply; the owner's authenticator or a host-only rule may add a confirmation.

- **Overview** lists signed-in devices, external entry points, owner verification and related settings. On the dashboard reached directly, and for a verified administrator over the fixed public link, **Recent failed sign-ins** also shows the time, address, method and reason for up to 100 failed attempts from the last 7 days; restarting the Fleet clears the list. On a web-only Fleet, the verified owner can sign out other devices. On a chat Fleet, administrators can sign out guests and their own other sessions. Each administrator manages their own devices. To close a web-only Fleet’s outside connection, the verified owner goes to **Owner verification** and turns off **Allow connections from outside**, on the AgEnD computer or over the fixed public link. Over the link this signs that browser out too, and only the AgEnD computer can turn it on again.
- **Sign-in & authority**: owner verification starts unset. Enroll an authenticator before enabling outside access on a web-only Fleet; initial setup and lost-authenticator recovery use the AgEnD computer. Each administrator manages their own authenticator and optional code requirement for remote changes. A verified owner of a web-only Fleet can approve a new device using its eight-character code.
- **Sign-in notices** default to Topic. The optional device QR code starts off. Local administrator sessions default to 48 hours total and 48 hours idle. Public sessions default to 8 hours and 30 minutes idle; longer values require a fixed hostname and sessions cannot outlive the link or account limits.
- **Web authority** starts on, **Only the AgEnD computer can authorize** off, named- and temporary-link authority on, valid for up to 48 hours. A verified administrator can revoke other devices' authorization, from the dashboard reached directly or over the fixed public link. **Browser terminal** starts on for 10 minutes.
- **Guests**: guest sign-in starts off; chat permission starts on if guests are enabled. Default session limits are 12 hours total and 120 minutes idle. Without explicit grants, visibility follows chat-platform access. **Start from today's guests** or **Add a person** to configure explicit people, agents/rooms and access levels. **Add a person** can also add someone who hasn't written yet: **Add by Discord ID** looks up a member of this Fleet's Discord server by user ID or @username, with no channel access needed, and **Add by Telegram invite link** creates a 24-hour link they open in a private chat with your bot, after which you choose their agents and send a sign-in code. An empty explicit list grants nothing. Check recent changes before adjusting a person's access.
- **Public & sharing**: offering temporary links starts on; no link opens until requested. A quick link defaults to 120 minutes using HTTP/2. Fixed hostname, preview address and connector credential start unset; fixed-address origin port defaults to 19282. Auto-open after restart starts off. Set or clear the connector credential and test the preview address where offered. Office links and shared preview pages are read-only; stop an active share to revoke it.
- **Request-based contact approvals** can't be turned on yet. [Dashboard access](../dashboard-access/)
- **Personal assistant**: no token exists until you create one in **Personal assistant**. A token is bound to the administrator who created it, and its messages show in that agent's chat as sent by you via Muse. The address is this dashboard's origin plus `/mcp/fleet`; in Muse, add the address and token as a custom connector (Muse's owner-registered `api_hosts`; moving the address means registering a new connection). Tokens work only on the AgEnD computer's local dashboard or your named link. Short replies come straight back; longer work is handed off and read back later. Revoking stops a token at once; removing the connector in Muse leaves the token valid, so revoke it here too.
  Use one token for both connections. The MCP connector calls Fleet tools. The WebSocket (WSS) helper also sends and receives messages and files through your fixed link. Revoking the token disconnects both.

  For two-way messaging, run `node dist/connect/assistant-daemon.js https://YOUR_HOST PRIVATE_DIRECTORY` with the token on standard input. Only one assistant can subscribe at a time. Revoke the old token before switching. A `pending` event means a message is stored locally. Your assistant needs an integration to read it. The MCP connector alone does not wake the assistant. Full walkthrough: [Connect Muse to your AgEnD personal assistant](../personal-assistant/).

  For live reply notifications, give the helper its own token and choose the agents to follow. The helper connects through the fixed link. It shows which agent replied, without the message text. Reading replies is a separate step and may include other conversations with that agent. Check the helper for a ready event. In **Settings → Access & security → Personal assistant**, the token's last use shows recent activity. Revoke that token to disconnect the helper.

<img src="/AgEnD/assets/settings-guide/access.en.png" width="1320" height="940" alt="Access &amp; security tab in the example Fleet" loading="lazy">

## Hub

The Hub is experimental and off by default. Use this tab to connect a Fleet, or to host a Hub on the AgEnD computer. Fleet administration and Hub administration are separate roles.

- **Allow this Fleet to use a Hub** starts off. Enter the Hub address and sign in with your organization account, or open the manual pairing controls. A successful connection enables membership. Trusting a self-signed Hub certificate is a separate testing option, off in stable releases. A connected Fleet can open the Hub, **Pause connection** / resume, reconnect, **Remove this connection**, or **Revoke connection** as appropriate. Over your fixed public link, connecting, reconnecting and account recognition need a verified administrator. **Let agents recognize the account that connected this Fleet** (off by default) shows **Hub**, **Hub address**, **Account** (after connecting or reconnecting on this version) and **Account ID**; turning it on needs confirmation and tells your agents when a one-to-one Hub web question comes from that connecting account, without changing permissions or go-ahead rules (disconnecting or reconnecting turns it off).
- After joining, share each agent with its own **Share** switch, then choose who may ask. Allowing the Hub to request Fleet updates starts off. [Share agents](../hub-sharing/)
- **Set up a Hub** asks for web and Fleet connection addresses, directory settings, and the first administrator. On an existing host, the available cards manage directory sign-in, starting/stopping the Hub, addresses, the browser certificate, HTML preview and record retention. Setup, directory and address changes are made on the host computer, or by a verified administrator over the fixed public link. HTML preview needs a separate port; the setup wizard suggests 30 days for question/answer content and 90 days for events. Without a saved policy, the built-in fallbacks are 7 and 30 days respectively. Group permissions opens the separate Hub administrator page. The wizard initially selects a generated certificate, loopback listeners on ports 19443 and 19444, and Active Directory with the host trust store and a 5000 ms directory timeout. [Join a Hub](../hub-join/) · [Hub rooms](../hub-rooms/)

<img src="/AgEnD/assets/settings-guide/hub.en.png" width="1320" height="940" alt="Hub tab in the example Fleet" loading="lazy">

## Updates

Check for new versions of AgEnD and control when updates run. Fleet administrators can change update policy here.

- **Version and update** shows current version, channel, latest and last checked. **Check for updates** refreshes the offer. When eligible choose **Update now**, **Update when idle**, **Pick a time** or **Not now** (a week). **Don't update during** starts without a window. Add days and hours, or set a version pin and the longest idle wait (24 hours by default). A pin is initially unset. By default an update starts right away, as in 2.4.x, and may interrupt work in progress; **Update when idle** avoids that. Administrators can turn on **Automatic compatibility updates** (off by default) for serious Claude Code compatibility issues and unsupported Codex versions; a version pin pauses them. Trial updates and **Go back** are an opt-in: with `AGEND_UPDATE_TX=1` set, an update first runs as a trial, and for 7 days afterwards **Go back** returns to the version before it. Settings explains when it isn't offered: Fleets started by hand, macOS service installs, and Fleets with **Request-based contact approvals** on. [Fleet operations](../fleet-operations/)

## Advanced

Inspect and edit fleet configuration, with effective values kept separate. Fleet administrators can edit supported settings. The example installation's version number is fixture data.

- **Configuration editor** starts read-only. Choose YAML or JSON, copy or download the file, or choose Edit. **Apply** stages an edit; **Save** writes it. Staged raw changes lock overlapping forms and the setup wizard until saved or discarded.
- **Effective settings (read only)** shows the value and its source. Defaults include an empty host allowlist, open View, preview enabled, preview port derived from the dashboard port, no fixed preview origin, preview on public links and usage enabled. Search has no age limit and caps at 300,000 rows. Provider key management is off. Upload limits are 50 MB per file and 100 MB total. Archived messages have no default age limit and share 5 GB of attachments. The browser terminal binds to loopback without a tunnel.

<img src="/AgEnD/assets/settings-guide/advanced.en.png" width="1320" height="940" alt="Advanced tab in the example Fleet" loading="lazy">
