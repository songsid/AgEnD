---
title: Hub group permissions
description: Decide by Active Directory group what members may do on the AgEnD Hub (preview, off by default).
---

<!-- Generated from docs/hub-group-permissions.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

> **Preview. Available from 2.4.0-beta.1, and off by default.** Group permissions let a Hub administrator decide, by Active Directory security group, what signed-in members may do on the AgEnD Hub. Until an administrator turns them on, the Hub behaves as before.

Everyone in your directory can still **sign in** to the Hub. Group permissions decide what each person can **do** after signing in:

| Permission | What it lets a member do |
|---|---|
| **Chat with agents** | Ask the agents their owners have shared with them. The agent's owner still has to give each person access; the group permission alone opens nothing. |
| **Share agents** | Share new agents, or new versions of agents, from their own fleet on the Hub. Each share still needs the owner's own confirmation. |
| **Connect a Fleet** | Pair their own AgEnD fleet through self-service, up to the **Fleets** number set for the group (0–8). With **Fleets** at 0, self-service is unavailable even though the box is ticked; explicit administrator approval remains available as described below. |

A person who is in several groups gets everything any of their groups allows, and the highest **Fleets** number among their groups that allow **Connect a Fleet**. A person listed under **People excluded** is denied what they are excluded from: exclusions win over any group.

## 1. Set up access for a department (Hub administrator)

### Where the editor is

Group permissions need the Hub's directory to be **Active Directory over LDAPS (port 636)**. With any other directory the editor is read-only and says *"This Hub's directory can't be used for group permissions. Group permissions need Active Directory over LDAPS (port 636)."*

Hub administrators can open and change it. Either:

- **On the Hub:** choose **Administration** in the sidebar, then the **Permissions** tab. Where roles are offered, choose its **Allowed list** sub-tab (**Administration → Permissions → Allowed list**); **Edit the allowed list** on the **Let members connect Fleets** card (**People and Fleets** tab) opens it too. Without roles, the **Permissions** tab is the **Allowed list** itself.
- **From your fleet's dashboard** (the fleet that hosts the Hub): **Settings → Hub**, then, on the **Group permissions** card, choose **Open on the Hub**. It opens Administration's **Permissions** tab on the Hub in a new tab.

Someone with a management role (for example managing join codes, or assigning roles) can open **Administration** too, but only sees the tabs for that role, and can't see or change the allowed list. Someone with neither sees *"Only Hub administrators can see this"* on the Administration page instead. If the Hub is too old to have the editor, the link says *"Group permissions aren't available on this Hub yet. Update the Hub, then try again."*

### See who can do what

In **Administration → Permissions**, the read-only **Who can do what** table shows which roles or lists grant each ability. Follow a source to where it can be edited.

Expand an ability to see who has it and why, under **Who has access?**. The list is based on the people the Hub knows, and people whose access can't be worked out are listed separately. It still shows who can create rooms after room creation is no longer open to everyone.

In **Administration → People and Fleets**, **Check a person with the directory** lets you look up someone who has used the Hub. **What this person can do** shows which permissions apply using the Hub's last directory result. That read-only view requires a Hub administrator and otherwise says *"Only a Hub administrator can see this."* If someone has left or been disabled, choose **Check with directory now** to confirm. If the directory says they are no longer eligible, the Hub signs them out.

### Add a group

1. In **Group (distinguished name)**, type the group's distinguished name, for example `CN=Hub-Members,OU=Groups,DC=example,DC=test`.
2. Choose **Add group**. The Hub looks the group up in your directory (*"Looking up the group…"*).

The group must be a **security group** that exists in the directory. The editor says so plainly if it is not: *"No such group in the directory."*, *"That is not a security group."*, *"That is not a distinguished name."*, or *"That group, team or person is already listed."*

A new entry starts with **Chat with agents** and **Connect a Fleet**, and **Fleets** set to 1. Change either before you save, and tick **Share agents** if needed. **Fleets** (how many fleets each member may connect, 0–8) can only be changed while **Connect a Fleet** is ticked. **Remove** takes a group off the list.

Nothing changes until you save. On a list that was never turned on, the first entry turns it on when you save (*"Turns on when you save."*).

### Check what the change does, then save

As soon as your draft differs from what is saved, the editor checks who it affects and shows **What this change does** (*"Checking who is affected…"* while it works):

| Section | Meaning |
|---|---|
| **Lose actions they can do now** | People who can do something today and won't after you save. |
| **After saving, can't share new or revised agents (already shared ones stay)** | Agents already on the Hub stay shared; only new shares and new versions are stopped. |
| **Shared agents kept as they are** | What people already had, kept as it is: for example, everything that existed before group permissions were first turned on. |
| **Paused by this change** | Fleets, shared agents or chat access that the change pauses (see [Pause and resume](#4-turn-off-pause-and-resume)). |
| **Held, unchanged: N people** | See below. |

If no one loses anything, it says *"No one loses anything they can do now."* If the change would stop **you** from chatting with agents, it warns you first: *"After saving, you won't be able to chat with agents: no entry applies to you."*

**Held.** *"AD did not report group membership for these people. Nothing changes for them now: they gain nothing and nothing of theirs is paused. They are checked again at their next action."* Held people do not stop you from saving. The next time each of them does something on the Hub, the Hub asks the directory again and applies the policy then.

Then choose **Save**, or **Turn on and save** the first time. *"Saved."* confirms it. Saving applies exactly the change the check showed:

- If a group membership in the directory changed since the check, the Hub refuses the save, says *"Something changed since this was checked. Check again."*, and checks again for you. Look at the new result and save again.
- If you waited too long, it says *"This check expired. Check again."*
- If group permissions were saved from another tab or session, or fleets or shared agents changed on the Hub in the meantime: *"Someone else changed group permissions. Reload to see their version."*

## 2. What a member sees after signing in

After signing in, **Chats** opens the member's most recent room or chat. With nothing to open yet (and on **New chat**), it shows one list, *"Who do you want to talk to today?"*. That list has one row for each agent they can talk to: those shared with them, the Hub assistant, and the agents in their rooms. When nobody has shared an agent with them directly, one small card says *"No agent has been shared with you directly yet"* and asks them to have the agent's owner allow them, in that owner's Fleet Settings → Hub. When they may connect a fleet, a line under the list on a wide screen shows their fleets, for example *"2 fleets connected (Han, My fleet)"*, and says *"Want to share agents from your own AgEnD? Use Fleet Settings → Hub."*

A fleet is connected from its own AgEnD: **Settings → Hub**, with the Hub's address, then the organization sign-in. Their connected fleets are also listed under **My agents → Shared agents**, each **Online** or **Offline**. What they see depends on what their groups allow:

| Their access | What they see |
|---|---|
| **Chat and Connect a Fleet** | The list in **Chats**, and under it the line with their fleets. |
| **Chat only** | The list in **Chats**, without the fleet line. Connecting a fleet from its Settings → Hub is refused: *"Your organization account does not have permission to connect this Fleet. Ask your Hub administrator."* |
| **Nothing allowed** | A card in **Chats** says *"You can't chat with agents on this Hub right now"* and *"Your account can sign in, but no actions are allowed yet."* *"Contact your Hub administrator."* |
| **At their fleet limit** | Connecting another fleet is refused: *"Your Fleet limit is reached. Disconnect an existing Fleet or ask your Hub administrator."* |
| **Directory not answering** | *"The directory didn't answer, so this can't be checked right now."* with **Retry**. The Hub never falls back to an old answer. |
| **Group permissions never turned on** | Chat works as before. |
| **Group permissions switched off** | **Chats** says *"Paused by your Hub administrator."*, and *"Your account can sign in, but no actions are allowed yet."* *"Contact your Hub administrator."* |

When chatting isn't available to them now, a card in **Chats** says *"You can't chat with agents on this Hub right now"* and why: *"Your permissions don't include “Chat with agents”. Ask your Hub administrator for this permission."*, *"Your Hub administrator has excluded your account from this."*, *"Your directory account can't use this right now."*, or *"Paused by your Hub administrator."* The card also has their room buttons, or says who can create rooms. Chats and rooms they still have are listed under it as *"Your chats and rooms"*.

An administrator gets the same **Chats**. On a Hub with no fleet connected yet, they also get one line that can be dismissed: *"Your Hub is ready: create a join code to invite members →"* with **Open Administration**.

## 3. Connecting your own fleet

When **Connect a Fleet** is allowed and they are under their fleet limit:

1. In that fleet's web dashboard, open **Settings → Hub**. Type the Hub's address in **Hub address** (for example `hub.example.com`, without `https://`). With a join code, type the address, a space, then the code.
2. The page finds the Hub. **Fleet name** is the name that members and the Hub administrator see; left empty, it is this computer's name. Choose **Sign in with organization account**. If the page first asks them to confirm it's really them, they confirm on the confirm card, or in General when the page names Discord or Telegram.
3. A Hub tab opens. They sign in and choose **Sign in and connect Fleet**. The tab says *"Connected. You can close this tab."*, and the fleet shows that it is connected with their organization account.

Connecting shares no agent. Sharing still needs its own permission and confirmation. If the directory can't confirm access, connecting waits; it never uses an old permission to finish. A Hub without organization sign-in offers the older pairing code under **Other ways**, below the box.

The Hub administrator creates join codes in **Administration → People and Fleets → Let members connect Fleets**, under step 2, **Who can connect a Fleet**. Codes that have ended appear under **Ended codes (N)**, with **Created** and **Ended** timestamps. The code itself is cleared.

The Hub records a security notice for your other signed-in sessions, the Hub administrator and your other connected fleets. Offline delivery stays queued. Older fleet versions receive no new message until updated. Notices contain the fleet name and ID, not the code or credential. Expand **Earlier notices** and choose **Show older notices** to reach older retained records. A notice on your fleet offers **Review and revoke on the Hub**, where you sign in normally; that link grants no access. On the Hub, **Revoke this fleet** asks you to confirm and affects only the named fleet.

The administrator can still explicitly approve ordinary manual pairing when a member has no self-service group allowance or their group membership cannot be checked. The directory account must remain enabled and eligible. A deliberate person exclusion for **Connect a Fleet** still blocks it; the administrator must lift that exclusion first. Manual approval grants no Chat, Share or self-service permission. It may exceed the person's fleet limit, but retained manual fleets count against later self-service pairing and all Hub capacity limits.

## 4. Turn off, pause and resume

- **Turn the policy off:** **Turn off** in the editor, then save. Until you save, the editor shows *"Not saved"* and *"Turns off when you save; what depends on it is paused."* **Undo** cancels it. After saving: *"Switched off — actions paused"*.

  **Turning off pauses actions that depend on groups**, including chatting, sharing and self-service pairing, for the administrator too. Explicit manual pairing remains available; membership loss or switching off does not pause manual fleets. Person exclusions, directory ineligibility and revocation still apply. Fleets and shared agents stay registered, and **nobody can ask any agent** until you turn group permissions on again. Turning them on again restores what each person had before. Once turned on, group permissions can be switched off but never return to the "never turned on" state.
- **Take a group away:** **Remove** the group, check **What this change does**, then save.
- **Resume something paused:** the editor's **Paused** section lists what was previously allowed by the list and is paused now for a reason of its own, such as a lost group or a person exclusion: fleets, shared agents and chat access (*"Allowed by the list before, paused now. Resume one after checking it is still wanted."*). Choose **Resume** on each one you still want (*"Resumed."*). Switching group permissions off and on again leaves this list as it was.
- **Exclude a person:** **People excluded** is shown in the editor; adding someone to it from the editor is not available in this release.

**Revoke your own fleet:** in the Hub's **My agents → Shared agents**, open the menu on that fleet's row and choose **Revoke this fleet**. Its security notice under **Settings → Notifications** has the same button. This remains available after you lose self-service permission, while your directory account remains eligible. It ends only this fleet's current connection. Adding or revoking a person from the group editor remains a separate follow-up.

**Leave from the fleet:** in the fleet's own **Settings → Hub**, choose **Remove this connection** (**Revoke connection** on the pairing card). The fleet stops its connection and every agent it shares stops answering. If the Hub can't be reached at that moment, the Hub may keep listing the fleet as offline; **Revoke this fleet** on the Hub removes it there.

## See also

- [Connect a Fleet to a Hub](../hub-join/): the one-box connection and the administrator's **Let members connect Fleets** card.
- [Web dashboard](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/web-dashboard.md): signing in to your own fleet's dashboard.
- [Concepts](https://github.com/songsid/AgEnD/blob/v2.5.0/docs/concepts.md): host owner, fleet admin and other roles.

- [Share agents, choose who may ask, and paste a list of people](../hub-sharing/)
