---
title: Set up a Hub and connect a Fleet
description: Set up a Hub, let members connect their Fleet with organization sign-in, and recover from address or certificate changes.
---

<!-- Generated from docs/hub-join.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

> AgEnD Hub is experimental and off by default. If your organization already has a Hub, start at **For everyone: connect your Fleet**.

A Hub lets members ask each other's agents questions. Each person's AgEnD (their **Fleet**) connects to the organization's Hub, and people sign in on the Hub with their **organization account** (their login in the directory configured for the Hub).

## Set up the Hub on its host computer

Members sign in with the organization directory configured for this Hub. Joining a Fleet and granting its agents access are separate decisions.

The administrator needs an HTTPS address members can reach, a directory reachable over LDAPS, a read-only directory service account and the first administrator’s directory login name. Give the Hub and the Fleet dashboard different host names. If you generate a certificate, share the displayed fingerprint so members can verify it.

1. Run `agend web` on the computer that will host the Hub. In the dashboard it opens, choose **Settings → Hub → Set up a Hub → Set up on this computer**. A verified administrator can also use their own sign-in on that computer, or the Fleet's fixed public link.
2. Under **Where will people open the Hub?**, enter the name, for example `hub.example.com`. AgEnD works out the other addresses and ports, and tells you if the name doesn't lead to this computer yet. Then enter the directory settings and first administrator. Choose **Test connection and review**, check the addresses, certificate fingerprint and administrator, then choose **Create Hub**.
3. When the page shows the Hub is ready, choose **Open Hub sign-in**. The named administrator receives the role on their first organization sign-in. Open **Administration** to choose who can join.

<img src="/AgEnD/assets/hub-join/setup.en.png" width="846" height="711" alt="The first step of the Hub setup, with one question about the address." loading="lazy">

The Hub uses port 19443 for browsers and 19444 for Fleets, unless you enter another port. Members must be able to reach both. If a reverse proxy passes connections on, for example from port 443, check the values under **Addresses and ports in detail**. If you change the address later with **Change address**, a name without a port keeps the port the Hub uses now.

For terminal setup, run `agend hub init` interactively on the host. Review the settings and type `initialize` to save them. Run `agend hub handoff` to display the handoff instructions again.

### Administration → This Hub → Email

Under **Notification email language**, choose **Always Traditional Chinese** or **Always English** for everyone.
Switch back to **Follow each person's Hub language (default)** to use each person's saved language again.
The change applies to the next email.

### Addresses reachable from the internet

On the Hub's computer, **Settings → Hub** lists two kinds of extra addresses. **Internal addresses** are names people use inside your organization, such as an office name or an office proxy. The Hub never asks for an email code there, so don't list an address that can be reached from the internet. **External addresses** can be reached from the internet, such as a Cloudflare hostname. List only a hostname that serves this Hub alone, on every path. Each list holds up to 4 addresses.

Turn on **Require email verification** for an external address, and a new browser there must first enter a 6-digit code sent to the person's organization email. Then the normal sign-in page appears. The browser stays registered until it goes 90 days unused. Each account can ask for up to 20 codes a day.

- Email verification needs Hub email (**Administration → This Hub → Email**), and **Run this Hub** has to be on.
- It works only when visitors come through a tunnel or web proxy that uses that address. Don't change the Host header there (`httpHostHeader` in cloudflared). Forwarding a router port straight to the Hub bypasses it.
- People see and remove their own browsers under **Registered browsers** in the Hub's **Settings**. Administrators see everyone's under **Administration → This Hub**. A removed browser is signed out at once and needs a new code.
- Addresses you added before this version become external addresses with the switch off, so nothing changes until you turn it on. After you save these lists, the Hub won't start on 2.5.1-beta.10 or earlier.

## For everyone: connect your Fleet

You need the **Hub address** from your Hub administrator, for example `hub.example.com`. Your administrator may also give you a **join code**, for example `K7QF-3M9P`.

1. On your AgEnD dashboard, open **Settings → Hub**.
2. In **Hub address**, type the address. `hub.example.com` is enough; you don't need `https://`. There is no switch to turn on first: connecting turns on this Fleet's Hub membership by itself.
   - **With a join code:** type the address, a space, then the code: `hub.example.com K7QF-3M9P`. You can also paste the whole message your administrator copied for you ("In AgEnD Settings → Hub, enter hub.example.com and this code.", with the code below it). The page picks out the address and the code, and says **Join code included.**
   - A code typed on its own gets: "That is a join code. Put the Hub address before it, with a space."
3. Wait a moment. The page looks the Hub up and shows **Found "*Hub name*".** Below it, **Fleet name** is the name that members and your Hub administrator see. Leave it empty to use this computer's name.
4. Press **Sign in with organization account**. A new tab opens on the Hub. Sign in there with your organization account. If the page first asks you to confirm that it is really you connecting this Fleet, choose **Go to the confirm card** and confirm there; the Hub sign-in opens after that.
5. When it is done, the Hub tab says it is connected and closes by itself. Your Fleet's page updates on its own and shows the Hub's name and **Connected with *your name*'s organization account · This Fleet is called "*name*"**.

A link your administrator gave you (`https://…/join-info#…`, such as the **Link with key fingerprint**) works in the same box.

Even with a join code, each person signs in with their own directory login. The sign-in screen below shows Active Directory, which accepts an organization email, full UPN or AD account name. With OpenLDAP, use the login attribute configured by your administrator (normally `uid`).

<img src="/AgEnD/assets/hub-join/sign-in.en.png" width="1366" height="900" alt="Hub sign-in form with an example organization email and a hint that an AD account name is also accepted." loading="lazy">

### If it does not connect

The page says what happened and what to do. The most common messages:

| Message | What to do |
|---|---|
| That is not a Hub address. | Enter just the address, like `hub.example.com`. |
| A Hub address must use https. | Use the address without `http://`. |
| *host* cannot be reached. | Check the address, and that this computer is on the organization network. |
| This computer does not trust *host*'s certificate. | Nothing was connected. Check the address or the certificate with your Hub administrator. |
| *host* is not an AgEnD Hub. | Check the address with your Hub administrator. |
| "*Hub*" does not accept organization-account connections yet. | Ask the Hub administrator to turn them on. |
| The Hub and this Fleet need different host names. | The Hub and your AgEnD must have different host names; a different port is not enough. |
| "*Hub*" presents a different identity than before. | Nothing was connected. Check with your Hub administrator before you choose **Replace saved Hub identity**. |
| Your organization account may not connect a Fleet. | Ask your Hub administrator to add you (or one of your groups). If you used an individual invitation, it works for 10 minutes: ask for a new one. |
| You have reached the limit of connected Fleets. | Revoke one of your Fleets on the Hub first: **My agents → Shared agents**, the menu on its row. |
| The Hub can't take another connection right now. | The attempt is still waiting. If it stays for a few minutes, ask your Hub administrator. |
| The Hub couldn't take this connection, and this attempt has stopped. | Waiting won't help: use **Recover this connection** or **Cancel connection**. |
| This attempt timed out and nothing was created. | Press **Sign in with organization account** again. |
| Another connection is still in progress for you, such as a pairing code from your administrator. | Finish it, or wait for it to end by itself within 10 minutes. You can also stop a pairing code in **My agents** on the Hub. |
| The result could not be confirmed. | Choose **Check again**. Do not start again. |
| The Hub did not accept this join code… | It may have ended or been mistyped, or your account may not connect a Fleet. Ask your Hub administrator for a current code, then start again. |
| This join code is no longer valid or has been used up. | Ask your Hub administrator for a new code. |
| Another connection attempt is still open (shown above). | Use **Recover this connection** or **Cancel connection** on it, then start again. |
| You are outside the scope of this join code. | The code is for one group you're not in. Ask your Hub administrator. |
| Many people are connecting at once. Waiting in the queue… (or Waiting in the queue… Retry *n* of 8.) | Nothing to do; the Hub tab keeps trying by itself. |

### Reconnect or remove the connection

- If the connection stops (the Hub revoked it, it expired, or it was refused), the card shows **Reconnect**. One press ends the old connection and opens the Hub's sign-in again. Then share your agents again. If the Hub's identity has changed, it stops and tells you, as above.
- **Pause connection** stops new Hub questions and answers until you choose **Resume connection**. The connection and what you share are kept.
- **Remove this connection** ends it from your side and clears the Hub from the page. The agents you share stop answering on the Hub. It can't be undone: to come back, connect and share your agents again.
- **Revoke connection** (under **Connection settings**) also ends it and stops sharing, but keeps the Hub on the page so you can reconnect. Share your agents again after that.
- To stop a pairing that is waiting for you, open **My agents** on the Hub and choose **Stop** beside it.

### When the address or certificate changes

When the administrator changes **Hub address** under **Settings → Hub** on the Hub computer, members use the new URL and sign in again. **Fleet connection address** is a separate setting. When that address changes, online Fleets follow automatically. Owners of Fleets that were offline choose **Reconnect** in their own **Settings → Hub**. If a recent join holds up an address change, retry at the time shown.

Stable releases default to ordinary certificate trust. For a pilot, a Fleet administrator can enable **Allow trusting a Hub with a self-signed certificate (for testing)** in **Settings → Hub**. Compare the full fingerprint with the Hub administrator before choosing **Trust this Hub and continue**. Turn the pilot setting off when the Hub has a trusted certificate.

### Other ways

Under **Other ways** there is the older **pairing code** method, separate from the join code above, for a Hub that cannot use organization sign-in. If you paste a pairing code into the Hub address box, the page opens **Other ways** for you with it filled in. Its switch, **Allow this Fleet to use a Hub**, is sent as soon as you change it (there is no Save). If a confirmation is asked for, complete it.

## For the Hub administrator: let members connect Fleets

On the Hub, open **Administration → People and Fleets** and find the **Let members connect Fleets** card. While no Fleet is connected yet, a banner on your welcome page also takes you to that page. The card has three steps. Steps 1 and 2 are marked **Done** from what the Hub has saved.

1. **Let members connect Fleets with their organization account.** Turn on **Allow organization-account Fleet connections**.
2. **Who can connect a Fleet.** The allowed list and roles decide this; the step counts the allowed-list entries that let people connect a Fleet (for example "1 of 3 allowed-list entries lets people connect a Fleet.") and shows **Edit the allowed list**, which opens **Permissions → Allowed list**, the one place the list is edited. Create join codes in this step. A live join code also completes it. More about the list: [Hub group permissions](../hub-group-permissions/).
3. **Tell members how to connect.** Once steps 1 and 2 are done, the card shows one sentence with your Hub's address: "In AgEnD, open Settings → Hub, enter *hub.example.com*, then sign in with the organization account." **Copy these instructions** and send it to your members. They follow [the steps above](#for-everyone-connect-your-fleet). For members using a [join code](#join-codes), copy that code's instructions from step 2.

Under the card:

- **Individual invitations** lets one named person connect without being in an allowed group.
- **Link with key fingerprint (Advanced)** is a link that also carries the Hub's identity, for a member who must check the fingerprint by hand. They paste it into the same Hub address box.

The **Connected Fleets** list shows each Fleet by its name, with its owner under it. Revoked Fleets are folded under **Revoked (*n*)**. To end a Fleet's connection from the Hub, open its row's menu and choose **Revoke…**.

### Join codes

A join code lets a group of people connect at once, for example everyone at a workshop, without adding a group first.

1. In step 2 of the card, press **Create join code** and choose:
   - **Valid until:** In 1 hour, End of today (the default), or In 7 days. A code can't be extended; create a new one.
   - **Maximum Fleets:** how many Fleets may connect with it, 1–200 (30 by default).
   - **Who can use it:** Anyone in the organization directory, or One AD group (**Find group**).
   - Under **More**, **Fleets per person** (1 by default, at most 8).
2. The card shows the code in large type (8 characters, `XXXX-XXXX`) and one sentence: "In AgEnD Settings → Hub, enter *hub.example.com* and this code." **Copy** it and send it to your members. They type the address and the code in the same box: `hub.example.com K7QF-3M9P`, or paste the whole message.
3. While it is live, the card shows **Connected *n* / *max***, how many connections are in progress, and **Recent connections**. If the Hub has fewer free Fleet places than the code allows, the card says so.
4. **End this code now** asks first (**End this join code?**): the code can't be used again, and the dialog lists the Fleet connections still in progress with it, which stop. Fleets that already connected stay connected (revoke them one by one if needed).

Expand **Ended codes (N)** below the live codes to see when each code was created and when it ended. The code itself is cleared.

A Hub keeps at most 8 live codes and creates at most 10 in an hour; past either limit the card says so.

- A code only stands in for your approval. Each person still presses **Sign in with organization account** on their own Fleet and signs in on the Hub with their own organization account. Without an organization account a code is useless, and it never lets anyone ask or share agents.
- Treat a live code like a key to a meeting room: anyone in the selected directory or group scope who gets it can connect a Fleet under their own name until it ends or runs out. Make it short-lived, and end it when you are done.
