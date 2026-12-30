---
title: Dashboard access and everyday work
---

<!-- Generated from docs/dashboard-access.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

## Sign in on a device

On the AgEnD computer, run `agend web` to open the dashboard. On WSL, enter the device sign-in code it prints. For another browser, `agend web --code` prints a single-use code valid for five minutes. A connected chat offers `/web` in General. A web-only Fleet uses the computer's own sign-in or an enrolled authenticator.

In **Settings → Access & security**, open **Owner verification** to enroll your authenticator on the trusted computer. Scan the enrollment code with your app and verify its six-digit code. At sign-in, enter your authenticator code or the device sign-in code. Review the device and origin when approving another browser. A sign-in link by itself does not identify the person opening it.

For a phone or another computer, enable only the outside access you need. A fixed address and a temporary link have separate controls. The overview lists the signed-in devices, active link and shared pages. On a chat Fleet, administrators can sign out guests and their own other devices. On a web-only Fleet, the verified owner can sign out other devices. To close outside access, the verified owner must open the dashboard on the computer running AgEnD and turn off **Allow connections from outside** under **Owner verification**. A fixed address can reopen after restart if configured. Closure ends sessions on that link. Public sessions default to eight hours and 30 minutes unused, bounded by the account and link lifetimes. Extended limits require a fixed hostname.

When guests are enabled, their chat-platform access determines which agents and rooms they see until you configure explicit grants. Once configured, guests see only the agents and rooms you grant them. Verification confirms the guest’s identity. Their role stays **Guest**, with no administrator privileges. With guest chat enabled, a guest can press **Authorize this browser** and confirm in a Discord or Telegram DM to show as **Authorized guest** (up to 8 hours by default, bounded by the guest session, and ending if AgEnD restarts; never administrator access). A fleet administrator can tell a specific agent that a guest's own confirmation counts for chosen actions on that agent, and withdraw it any time; delegation excludes credentials, granting authority and fleet settings. Use **Needs you** to review the requesting agent, intended recipient and purpose of a contact before approving it once or granting ongoing contact. Inspect existing authorizations when a project's team changes. Request-based contact approvals can't be turned on yet.

<img src="/AgEnD/assets/dashboard-access/guest.en.png" width="1366" height="900" alt="Guest menu showing when account verification expires. The verified session still has the guest role." loading="lazy">

## Use the dashboard at your desk or on your phone

On iPhone, a dashboard added to the Home Screen keeps the composer above the keyboard after you rotate back to portrait. Scroll within a long draft to reach earlier lines.

- In a desktop chat, open **⋯ → Split chat**, or choose **Open beside** from another agent's sidebar menu. Use the pane controls to swap sides or focus the other conversation. A phone shows one chat. From a reply, open a file preview or the agent's **Files & changes** to inspect changes, choose a comparison base and send review comments or a **Looks good** next step to the agent's chat.
- Pin a message you will need again. Use the chat activity display to follow a long-running reply; when delivery is uncertain, check its status before retrying. For a separate app window, install the dashboard through your browser. Change palette and sidebar preferences under **Settings → Look**.
- Open **Fleet → Tasks**, filter the board or switch to the list, then open a card's full page. Read its goal, acceptance checklist and comments before claiming it. Put the result and any deliverable on the card, use a reply on the relevant comment, and inspect subtasks before closing the parent. **Insights** shows how work is distributed. Finished main tasks appear in Archive automatically after the configured number of days (three by default).
- In **Settings → Notifications → Host monitoring**, **Monitor the AgEnD computer** is on by default. Earlier versions may have saved it as off. Turn it on to see **Fleet → Host health**. Read the trend over time before acting on an alert. Enable **Include agent footprint** separately for process estimates. Turning monitoring off asks before deleting its history.
- Open **Office** to inspect an agent or talk to it. Use its card to choose the conversation, and the office controls to move between offices. Read the preview before sharing a viewer link. To reuse saved agent settings, open **Settings → Basic info → Agent instructions → Export**. On the destination agent choose **Load template** and review the changes. Set its account and working folder on that Fleet; these are excluded from the export.
- **Settings → Chat & connections → Connect your app** copies a setup prompt for a local MCP app. Keep the Fleet running. The app can list agents, send messages, read replies and read the task board. Messages carry their app origin and cannot approve changes on the owner's behalf. To disconnect, remove the local server from the app.

## Mark up an image, adjust the model or find an old reply

Open an image in a Fleet chat and choose **Annotate**. Mark a detail with the pen, box, arrow or text tool. **Quote to agent** attaches a new PNG to a reply in the composer. Check it before sending. The original image stays intact. To quote a passage instead, select the text and choose **Quote**.

Choose the model and effort control beside the composer to adjust this agent. Check the selection before sending the next message. If waking a paused agent fails, **Retry send** keeps the draft and files. A stopped agent needs to be started first.

Administrators can scroll to the top of a conversation to load archived messages. Guests can see only recent messages, except Trusted guests can see Claude Code's earlier conversation in **View**. Guests also see each agent's CLI, model, reasoning effort and context in the sidebar and chat header read-only, can pick their own theme and language, and see a read-only notice instead of a message box when guest chat is off. Archived buttons and polls remain readable. In **Settings → Web dashboard**, administrators can check the archived chat files limit. When storage reaches the limit, the oldest files are removed first.

[What’s new in 2.5](../whats-new/) · [What’s new in 2.4](../whats-new-2-4/) · [2.4.0 release notes](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/release-notes/2.4.0.md) · [Installation and first steps](https://github.com/songsid/AgEnD/blob/v2.5.0/README.md)
