---
title: Share an agent with members
---

AgEnD Hub is experimental and off by default. Connect your Fleet to the Hub with your organization account first. Your Hub access must include **Share agents**. The agent works in its own conversation, using the folder and tools you configured on your Fleet.

## Choose the agents and who may ask

1. On your Fleet, open **Settings → Hub → Shared agents** and turn on **Share** for the agent. Confirm on the card at the top of the page, or on the card in General when the page names Discord or Telegram. A ClassicBot room's agent uses the same memory for its room and Hub answers. Agents that run over ACP or in the Windows Runtime can't be shared.
2. A newly shared agent reads **Shared · nobody may ask yet**: nobody can ask until you allow them. Choose **Details**, then **Allow someone to ask…**.
3. Choose **People**, **Teams** or **AD groups** and search. Choose **Access lasts** (1, 7, 30 or 90 days, with 7 selected initially), **Add** each one, then **Done**. Only a Hub administrator can add or extend an AD group. Each person's conversation is private. Membership in an allowed AD group is checked again when someone uses the agent.
4. Your choices wait in a bar that says what will happen. Choose **Apply** and confirm as in step 1. Each Apply takes at most one AD group that includes nested groups; the others stay in the bar for the next Apply. If only part of a change applies, the list shows what's in place now; apply the rest again.
5. **Details** shows who may ask and until when, with **Extend** and **Remove**. It also shows **Recent questions** (who asked, when, and whether it was answered), the agent's **Intro** and the **Rooms** it's in.

Changes are made in the name of the Fleet's Hub owner, named above the list. Any admin of the Fleet can make them, including through the Fleet's public link. If the Hub runs an older AgEnD, ask its administrator to update it. Until then, **Allow someone to ask…** opens the Hub's own page.

## Change who may ask on the Hub

You can also change who may ask an agent you already share from the Hub itself, away from your Fleet. Open **My agents** in the Hub's sidebar and choose the agent under **Shared agents**. Its page lists **Who may ask** with **Allow…**, and each entry's menu has **Extend…** and **Revoke…**. It also has **Pause sharing** or **Resume sharing**, **Recent questions** and the rooms the agent is in. Changes on the Hub apply at once, in your own name. Fleet **Settings → Hub** shows them the next time it loads, and the Hub shows changes made in the Fleet the same way. Only a Hub administrator can add or extend an AD group. To share another agent or turn **Share** off, use the Fleet.

## Requests for access

Someone who can't ask your agents yet can select your name on the Hub to open your page, choose **Ask for access** and describe what they need (up to 1,000 characters). The request appears under **Access requests** in the Hub's **Settings → Notifications**. Choose **Allow…**, tick the agents they may ask under **Choose agents**, pick how long (1, 7, 30 or 90 days), then **Allow**. Or choose **Decline**. They're told either way. After a decline they can ask again in 24 hours, and each person can have up to five open requests.

## Add several people

To use **Paste a list**, an administrator must turn on **Administration → People and Fleets → People search**. With it off, you can still search by prefix. With People search on, you can match any part of a name, account or email. Results show names. Department is optional and is omitted when assigning roles. The index takes a snapshot of eligible people and people already active on the Hub. It stores their names, accounts, email addresses, departments and directory IDs. The index refreshes overnight and after changes to allowed groups; **Refresh now** refreshes it on demand. Switching it off deletes the index. Matches are suggestions. When you add someone, the Hub checks their eligibility against the live directory.

In a picker that accepts multiple people, open **Paste a list**. Paste up to 50 names, accounts or emails separated by commas, semicolons, tabs or line breaks. Choose **Find these people**. Unique exact matches are ticked. Check partial matches yourself, distinguish namesakes by department when shown or confirm the account when it is absent, and correct entries that were not found. Choose **Add N people** when the selection is right. When allowing someone to ask, finish with **Apply**.

<img src="/AgEnD/assets/hub-sharing/paste.en.png" width="818" height="783" alt="Review of pasted people showing exact matches, choices for ambiguous names and unresolved entries." loading="lazy">

## Pause or stop sharing

When you pause a share, an existing chat keeps its history and tells the member that sharing is paused.

**Pause sharing**, on the agent's row, stops new questions at once. People with access can still read their conversations, and end dates keep running. To resume, choose **Resume sharing**, then **Apply**. Resume applies first, on its own, and any other changes stay in the bar for the next **Apply**. Once sharing resumes, people who still have access can ask again. Work already underway can finish.

Turning **Share** off stops sharing: nobody can ask, and the list of who may ask is cleared. Pause keeps who may ask. If the Fleet reports that an agent was shared under an older restricted mode, use **Share again**. The default restriction on contacting other agents applies while answering a Hub question. The agent still has its configured tools and existing conversation context.

## Hand work to its team

While it answers a Hub question, a shared agent can give a task to agents on its own Fleet team. The teammate works under the same limits: it can't create or change task cards, schedules, agents, teams or rules, can't pass on your approvals and can't broadcast. It reports back to the shared agent, and only the shared agent answers the person who asked. Agents outside the team still can't be given tasks. A Hub question is never your approval: anything that needs your go-ahead still waits for you. Team membership is checked on every task, so an agent you remove from the team stops receiving them at once.

## Administer access

In **Administration → Let members connect Fleets → Edit the allowed list**, check the people, teams and AD groups allowed to chat, share or connect a Fleet. Review **What this change does** before saving. A person's applicable permissions combine; their highest applicable Fleet limit wins. An exclusion takes precedence. Owners still choose who may ask each agent.

Use **Administration → Roles and permissions** to review roles, assign people and inspect the **Audit log**. Review who loses permissions and which resources will pause before saving a change. The log records actions and can export filtered entries to CSV. Chat contents stay private. In the team editor, check the members and team leads before granting access to the team: leads can change its membership.

Under **Connected Fleets**, check the reported AgEnD version and last connection. A recommended version helps owners identify Fleets to update on their own computers. Use **Settings → Notifications** to inspect newly connected Fleets. Revoke an unrecognized connection after checking its owner. To stop one shared agent, open the Fleet's menu, choose **Shared agents**, then **Stop sharing** beside the agent.

<img src="/AgEnD/assets/hub-sharing/allowed.en.png" width="860" height="1081" alt="People picker for the allowed list, with the candidate matches shown before anyone is added." loading="lazy">

## Optional apps and personal agents

If access is disabled, My AI apps explains why and shows existing connections. Setup instructions and copy buttons appear when the administrator allows connections.

If the administrator enables **Let people connect their own AI apps**, eligible members can open **My agents** in the Hub's sidebar (on a phone, in the ☰ menu). In its **My AI apps** section, copy the Hub MCP address or the setup prompt for their app from the **Connect your app** card, and sign in with their organization account. Check the requested room-read, room-post and agent-question permissions before allowing access. Content read by the app goes to its provider. Choose **Disconnect** to end access.

Personal agents on the Hub no longer answer. Connect your own Claude Code or Codex in **My agents → My AI apps** instead.
