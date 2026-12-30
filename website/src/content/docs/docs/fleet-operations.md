---
title: Update the Fleet and manage AI accounts
---

<!-- Generated from docs/fleet-operations.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

## Choose when AgEnD updates

A Fleet administrator can type `/update` in chat to check the installed version and open the update card. On the web, the same offer appears at the top of the dashboard. If your installation needs a manual update, follow the instructions the card gives for that computer.

| Your situation | Choose |
| --- | --- |
| Work can pause now | **Update now**. Read the confirmation naming the agents at work. The Fleet restarts during installation. The administrator's `/update now` command proceeds immediately after the machine checks. |
| Agents should finish first | **Update when idle**. The card names the agents it is waiting for. Use **Cancel** to withdraw the plan. |
| You want a maintenance time | **Pick a time** on the web. Choose a time within seven days; the Fleet starts waiting for idle at that time. If it stays busy past the idle-wait limit, the offer reappears on the card. In a chat, **Tonight** offers a shortcut. |
| You want to revisit later | **Not now** defers the Fleet's offer for a week. Use the version pin under **Advanced** for a specific version. |

After **Update now** on the web or `/update now` in chat, follow the progress message. Bare `/update` opens the choices. If **Settings → Updates → Version and update** cannot read the update settings, choose **Try again** before editing. You can close the page during installation. Reopen the dashboard and reload the tab when it shows the new version. If an installation fails, open **See the full log** and check the installed version before choosing **Try again**. When the card identifies a service or login-session issue, use the remedy it offers for this installation.

<img src="/AgEnD/assets/fleet-operations/update.en.png" width="1366" height="900" alt="Update card opened from General, showing the available version and timing choices." loading="lazy">

The version numbers shown are examples. Check the target and rollback versions on your own card.

## Find the account an agent uses

A credential profile selects a backend login. Agents on the same backend and profile share that account's limits. The **default** profile uses that backend's shared login. An administrator can use `/status` to inspect the **Profile** column alongside backend and model. On the dashboard, open **Usage** and select an account's ⓘ to see the agents using it.

Choose **Usage** in the dashboard header to compare subscription accounts. On a wide display it opens a side panel. An unused named account can still appear in the list. Use the account information button, where available, to see which agents use it, with running agents first. Read the provider's reset time and the time each value was last refreshed. A greyed value is an older reading. API-equivalent estimates describe what the activity would cost at API rates; your provider bill and subscription allowance are separate. Check which agents use an account before moving work.

<img src="/AgEnD/assets/fleet-operations/status.en.png" width="1366" height="900" alt="Status report with named profiles, the shared default login and a dash for a backend without profiles." loading="lazy">

<img src="/AgEnD/assets/fleet-operations/usage.en.png" width="1366" height="900" alt="The usage panel shows the agents using the selected subscription account, with running agents first." loading="lazy">

## Connect or maintain an account

If Claude has ended a subscription sign-in, choose the account and sign in again, even if idle or paused agents still use it. After sign-in, affected agents restart and paused agents wake up. In **Get a token for me**, choose **Open sign-in page**. Paste the code returned by Claude into **Authorization code**, then choose **Submit authorization code**. The helper saves the resulting token encrypted. Use the separate setup-token field only if you obtained a setup-token yourself.

1. Open **Settings → AI accounts & keys → Accounts**. Select the backend and account. **Connect** or **Reconnect** opens the sign-in flow supported by that CLI. Follow the provider's authorization link or the terminal instructions shown for that account.
2. Use **+ Add account** for another login. **Fleet default** sets the starting account for future agents; **Move agents here** lets you choose existing agents or ClassicBot rooms. Review which agents the change affects.
3. For unused Claude Code or Codex accounts, **Keep connection alive** can renew the login with the CLI's status check. For Antigravity it renews the login while agents use the account, too. **Backup renewal** separately allows a small model request. A disconnected account appears in **Needs you**.
4. **Disconnect** signs the CLI out. **Remove** deletes a named account folder and is available only once nothing uses it. For a missing or outdated CLI, use **Install** or the update offered for that backend, and inspect its result before connecting.

**Usage.** In **AI subscription usage**, an account's ⓘ has **Manage this account**, which opens it in **Settings → AI accounts & keys**; there, **View usage** goes back to that account's usage. Administrators also see the AgEnD computer's signed-in accounts that no agent uses, on that computer and over the fixed link (a temporary link shows only accounts in use). For Claude, a **Usage sign-in** lets AgEnD read the plan and model limits, on the Default Claude Code connection too; agents keep using the setup-token. In the full view, ↻ in the account row renews that sign-in when it is due, and its tooltip warns that this may use a little of your quota; in the compact view, ↻ only checks usage. When its access token can't be renewed, the account card, the sign-in dialog and the sidebar say to sign in again.

See also [Configure Claude credentials](../claude-credentials/).
