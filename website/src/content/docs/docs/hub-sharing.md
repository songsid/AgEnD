---
title: Share an agent with members
---

<!-- Generated from docs/hub-sharing.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

AgEnD Hub is experimental and off by default. Connect your Fleet to the Hub with your organization account first. Your Hub access must include **Share agents**. The agent works in its own conversation, using the folder and tools you configured on your Fleet.

## Choose the agents and who may ask

1. On your Fleet, open **Settings → Hub → Shared agents** and turn on **Share** for the agent. Confirm on the card at the top of the page, or on the card in General when the page names Discord or Telegram. A ClassicBot room's agent uses the same memory for its room and Hub answers.
2. A newly shared agent reads **Shared · nobody may ask yet**: nobody can ask until you allow them. Choose **Details**, then **Allow someone to ask…**.
3. Choose **People**, **Teams** or **AD groups** and search. Choose **Access lasts** (1, 7, 30 or 90 days, with 7 selected initially), **Add** each one, then **Done**. Only a Hub administrator can add or extend an AD group. Each person's conversation is private. Membership in an allowed AD group is checked again when someone uses the agent.
4. Your choices wait in a bar that says what will happen. Choose **Apply** and confirm as in step 1. Each Apply takes at most one AD group that includes nested groups; the others stay in the bar for the next Apply. If only part of a change applies, the list shows what's in place now; apply the rest again.
5. **Details** shows who may ask and until when, with **Extend** and **Remove**. It also shows **Recent questions** (who asked, when, and whether it was answered), the agent's **Intro** and the **Rooms** it's in.

Changes are made in the name of the Fleet's Hub owner, named above the list. Any admin of the Fleet can make them, including through the Fleet's public link. If the Hub runs an older AgEnD, ask its administrator to update it. Until then, **Allow someone to ask…** opens the Hub's own page.

## Check that sharing works

The first time you share an agent on a Hub, the Hub asks it one short test question by itself. In the agent's chat it's labelled **Test question from the Hub**. The result is on the agent's row in **Settings → Hub**, and on the Hub under **My agents → Shared agents**: **Testing…**, then **Test answered** with the time, or what stopped it and what to do next.

- The agent needs a sharing policy first. Without one, the result says so, and the test runs by itself once you set it.
- If you approve each Hub question, the test waits for your approval like any other question.
- Choose **Test this agent** to test it again, at most once a minute. A test uses one short turn of the agent's quota.
- Agents you shared before the update aren't tested by themselves. They only get the button.
- A test isn't a member's question. It doesn't appear in anyone's chat or in **Recent questions**, and it doesn't count as an unanswered question.

If the result asks you to update your Fleet, update it before testing.

If a shared agent leaves two questions in a row unanswered, counted over all its rooms, you get one item in **Needs you**: *Hasn't answered the last 2 questions from Hub rooms, since …*. It goes away the next time the agent answers or reacts in any room. The Hub's **My agents → Shared agents** says the same, so this also works with an older Fleet. It never says which room, who asked or what the question was.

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

An agent that runs over ACP or in the Windows Runtime can't take questions from the Hub. You can't turn on **Share** for it, and its row says why. If an agent you already share switches to ACP, questions to it end at once, and you see that in **Needs you**. Change its execution mode back to **Terminal (tmux)** and it can answer again. You don't need to share it again.

## Hand work to its team

While it answers a Hub question, a shared agent can give a task to agents on its own Fleet team. The teammate works under the same limits: it can't create or change task cards, schedules, agents, teams or rules, can't pass on your approvals and can't broadcast. It reports back to the shared agent, and only the shared agent answers the person who asked. Agents outside the team still can't be given tasks. A Hub question is never your approval: anything that needs your go-ahead still waits for you. Team membership is checked on every task, so an agent you remove from the team stops receiving them at once.

## Recognize the connecting account

On your Fleet's dashboard under **Settings → Hub** (over a public link: only the fixed one, for a verified administrator), **Let agents recognize the account that connected this Fleet** is off by default. It displays **Hub**, **Hub address**, **Account** and **Account ID** (Fleets connected on an earlier version show **Account** after reconnecting). Turning it on requires confirmation; turning it off applies at once, and disconnecting or reconnecting turns it off.

While it is on (and both Hub and Fleet run 2.5.1 or newer), one-to-one questions on the Hub web page from that connecting account tell the agent that the questioner matches the account that connected this Fleet. It does not apply to group rooms or connected AI apps, and it never changes permissions, sharing policies, or what needs your go-ahead.

## Administer access

In **Administration → Let members connect Fleets → Edit the allowed list**, check the people, teams and AD groups allowed to chat, share or connect a Fleet. Review **What this change does** before saving. A person's applicable permissions combine; their highest applicable Fleet limit wins. An exclusion takes precedence. Owners still choose who may ask each agent.

In **Administration → Features → Test newly shared agents**, you can turn off the automatic test for the whole Hub. Owners can still test their own agents.

Use **Administration → Roles and permissions** to review roles, assign people and inspect the **Audit log**. Review who loses permissions and which resources will pause before saving a change. The log records permissions, settings, sign-ins, and what members do with agents and rooms, but never what anyone wrote. Everyone whose role has **View audit log** sees all of these events. Full IP addresses, if the Hub stores them, are shown only to Hub administrators. **Role changes in detail** can export filtered entries to CSV. In the team editor, check the members and team leads before granting access to the team: leads can change its membership.

The Hub keeps these events for at least 90 days, even if it is set to a shorter time. It goes by the clock of the Hub's computer, so changing that clock for days can remove events early. The first start also takes in older events that the Hub still has. On a busy Hub the log can grow to about 8 GB. You can turn this record off, but **the restart that turns it off deletes any full IP addresses stored in the log**. To do so, add `AGEND_HUB_AUDIT_RECORDER=0` to `~/.agend/.env` on the Hub's computer and restart AgEnD. The recorded events stay in `~/.agend/hub/audit`. The **Audit log** page then shows the Hub's own list: every action it still keeps, including what members do, for as long as the Hub is set to keep them. Refused sign-ins and connections by people who aren't signed in are not in that list.

Under **Connected Fleets**, check the reported AgEnD version and last connection. A recommended version helps owners identify Fleets to update on their own computers. Use **Settings → Notifications** to inspect newly connected Fleets. Revoke an unrecognized connection after checking its owner. To stop one shared agent, open the Fleet's menu, choose **Shared agents**, then **Stop sharing** beside the agent.

<img src="/AgEnD/assets/hub-sharing/allowed.en.png" width="860" height="1081" alt="People picker for the allowed list, with the candidate matches shown before anyone is added." loading="lazy">

## External agents (Orca and herdr)

Agents in other tools, such as Orca and herdr, can answer @-mentions in a Hub room through a bridge on their owner's computer (the `@songsid/agendhub-bridge` package). A Hub administrator first turns on **Let people connect their own AI apps** and **Allow members to connect external agents** in **Administration → Features → AI apps**. Then open the **Connect an external agent (Orca / herdr)** card in **My agents → My AI apps**: choose Orca chat, Orca terminal or herdr, and it shows the steps and commands to copy, filled in with this Hub's address. While the feature is off for your account, the card says so and has no steps. A room manager allows the agent in the room's **External agents** setting, and people ask it with a direct @-mention in a group room. The bridge never reads the room or changes anything on the Hub.

- A herdr agent or an Orca chat agent gets the question itself in its conversation and answers it. An Orca terminal agent gets a "you have 1 message" notice instead. Connect a dedicated read-only or sandboxed agent.
- On **My AI apps**, the agent's owner can write **Answer rules** for it (up to 2,000 characters), for example "say it's being worked on and the expected version, never dates". The bridge puts them before each question it hands to the agent. They are instructions to the agent, not enforcement, and people who ask can't see them.

## Optional apps and personal agents

If access is disabled, My AI apps explains why and shows existing connections. Setup instructions and copy buttons appear when the administrator allows connections.

If the administrator enables **Let people connect their own AI apps**, eligible members can open **My agents** in the Hub's sidebar (on a phone, in the ☰ menu). In its **My AI apps** section, copy the Hub MCP address or the setup prompt for their app from the **Connect your app** card. The app adds the address. You then start the sign-in yourself, as the prompt says, because only you can do it in the browser. Sign in with your organization account. Check the requested room-read, room-post and agent-question permissions before allowing access. Content read by the app goes to its provider. Choose **Disconnect** to end access.

Personal agents on the Hub no longer answer. Connect your own Claude Code or Codex in **My agents → My AI apps** instead.
