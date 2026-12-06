# Share an agent with members

[繁體中文](hub-sharing.zh-TW.md)

AgEnD Hub is experimental and off by default. Connect your Fleet to the Hub with your organization account first. Your Hub access must include **Share agents**. The agent works in its own conversation, using the folder and tools you configured on your Fleet.

## Choose the agents and their audience

1. On the Hub, open **My agents**, find your Fleet, tick the agents to share and choose **Share N agents**. For a batch of changes choose **Apply changes**. General has Fleet management tools and is skipped by **Select all**. A ClassicBot room's agent uses the same memory for its room and Hub answers.
2. Choose who may ask now, or decide later. Until you grant access, nobody can ask. To change it later, open **My agents → the agent → Who may ask → Allow…**.
3. Search for a person, an AD security group or a Team if available. Choose **Access lasts** (1, 7, 30 or 90 days, with 7 selected initially), then **Allow**. Each person's conversation is private. Direct membership in an allowed AD group is checked again when someone uses the agent.
4. Return to the agent to see who has access and the end date. **Revoke…** removes that grant. **Recent questions** shows who asked, when, and the answer status.

If your Fleet's checkboxes are unavailable, read the reason next to the Fleet. On a connected Fleet, **Settings → Hub → Shared agents → Let me share agents from the Hub page** enables the owner's Hub chooser. You can also share an individual agent with its Fleet switch and complete the confirmation shown there. An unanswered Hub-page request can be retried by refreshing that same request. Its General/web notice offers **Undo** for 24 hours.

## Add several people

To use **Paste a list**, an administrator must turn on **Administration → People search**. With it off, you can still search by prefix. With People search on, you can match any part of a name, account or email. Results show names. Department is optional and is omitted when assigning roles. The index takes a snapshot of eligible people and people already active on the Hub. It stores their names, accounts, email addresses, departments and directory IDs. The index refreshes overnight and after changes to allowed groups; **Refresh now** refreshes it on demand. Switching it off deletes the index. Matches are suggestions. When you add someone, the Hub checks their eligibility against the live directory.

In a picker that accepts multiple people, open **Paste a list**. Paste up to 50 names, accounts or emails separated by commas, semicolons, tabs or line breaks. Choose **Find these people**. Unique exact matches are ticked. Check partial matches yourself, distinguish namesakes by department when shown or confirm the account when it is absent, and correct entries that were not found. Choose **Add N people** when the selection is right. In **Who may ask**, finish with **Allow**.

![Review of pasted people showing exact matches, choices for ambiguous names and unresolved entries.](../website/public/assets/hub-sharing/paste.en.png)

## Pause, stop or share again

When you pause a share, an existing chat keeps its history and tells the member that sharing is paused.

**Pause sharing** stops new questions. People with access can read their conversations, and grant expiry dates keep running. Choose **Resume sharing** to accept questions from people who still have access. Work already underway can finish.

Choose **Stop sharing…** to end the publication and clear its ask list. Review the choices when sharing it again. If the Fleet reports that an agent was shared under an older restricted mode, use **Share again** on the Fleet. The default restriction on contacting other agents applies while answering a Hub question. The agent still has its configured tools and existing conversation context.

## Administer access

In **Administration → Let members join → All group permissions**, check the people, teams and AD groups allowed to chat, share or connect a Fleet. Review **What this change does** before saving. A person's applicable permissions combine; their highest applicable Fleet limit wins. An exclusion takes precedence. Owners still choose who may ask each agent.

Use **Administration → Roles and permissions** to review roles, assign people and inspect the **Audit log**. Review who loses permissions and which resources will pause before saving a change. The log records actions and can export filtered entries to CSV. Chat contents stay private. In the team editor, check the members and team leads before granting access to the team: leads can change its membership.

Under **Connected fleets**, check the reported AgEnD version and last connection. A recommended version helps owners identify Fleets to update on their own computers. Use **Notices** to inspect newly connected Fleets. Revoke an unrecognized connection after checking its owner.

![People picker for the allowed list, with the candidate matches shown before anyone is added.](../website/public/assets/hub-sharing/allowed.en.png)

## Optional apps and personal agents

If access is disabled, My AI apps explains why and shows existing connections. Setup instructions and copy buttons appear when the administrator allows connections.

If the administrator enables **Let people connect their own AI apps**, eligible members can open **My agents** in the Hub’s sidebar (in the ☰ menu on a phone). Under **My AI apps**, choose **Connect your app**, copy the Hub MCP address or the setup prompt for their app, and sign in with their organization account. Check the requested room-read, room-post and agent-question permissions before allowing access. Content read by the app goes to its provider. Choose **Disconnect** to end access.

**Personal agents** is a separate, opt-in administrator setting. Eligible people use **My agents → Personal agent** and run the private installation command on their Windows PC with a supported CLI signed in. Check the connection, choose the CLI and folder, save the agent, then **Choose who may ask**.
