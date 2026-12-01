# Dashboard access and everyday work

[繁體中文](dashboard-access.zh-TW.md)

## Sign in on a device

On the AgEnD computer, run `agend web` to open the dashboard. On WSL, enter the device sign-in code it prints. For another browser, `agend web --code` prints a single-use code valid for five minutes. A connected chat offers `/web` in General. A web-only Fleet uses the computer's own sign-in or an enrolled authenticator.

In **Settings → Access & security**, open **Owner verification** to enroll your authenticator on the trusted computer. Scan the enrollment code with your app and verify its six-digit code. At sign-in, enter your authenticator code or the device sign-in code. Review the device and origin when approving another browser. A sign-in link by itself does not identify the person opening it.

For a phone or another computer, enable only the outside access you need. A fixed address and a temporary link have separate controls. The overview lists the signed-in devices, active link and shared pages. Sign out an unfamiliar device, stop sharing a page or close the link there. Closure ends sessions on that link. Public sessions default to eight hours and 30 minutes unused, bounded by the account and link lifetimes. Extended limits require a fixed hostname.

Guests can use the agents and conversations you grant them. Check the current session's **Guest** or verified-account status before interpreting a message as the owner. Use **Needs you** to review the requesting agent, intended recipient and purpose of a contact before approving it once or granting ongoing contact. Inspect existing authorizations when a project's team changes. Request-based contact approvals cannot be enabled in 2.4.0.

![Guest menu showing when account verification expires. The verified session still has the guest role.](../website/public/assets/dashboard-access/guest.en.png)

## Use the dashboard at your desk or on your phone

- In a desktop chat, open **⋯ → Split chat**, or choose **Open beside** from another agent's sidebar menu. Use the pane controls to swap sides or focus the other conversation. A phone shows one chat. From a reply, open a file preview or the agent's **Files & changes** to inspect the relevant lines.
- Pin a message you will need again. Use the chat activity display to follow a long-running reply; when delivery is uncertain, check its status before retrying. For a separate app window, install the dashboard through your browser. Change palette and sidebar preferences under **Settings → Look**.
- Open **Fleet → Tasks**, filter the board or switch to the list, then open a card's full page. Read its goal, acceptance checklist and comments before claiming it. Put the result and any deliverable on the card, use a reply on the relevant comment, and inspect subtasks before closing the parent. **Insights** shows how work is distributed. Archive finished items when you want them out of the active view.
- In **Settings → Notifications → Host monitoring**, enable **Monitor this computer** to see **Fleet → Host health**. Read the trend over time before acting on an alert. Enable **Include agent footprint** separately for process estimates. Turning monitoring off asks before deleting its history.
- Open **Office** to inspect an agent or talk to it. Use its card to choose the conversation, and the office controls to move between offices. Read the preview before sharing a viewer link. To reuse an agent configuration, export or load its template and check the account, folder and tool set before starting the new agent.
- **Settings → Chat & connections → Connect your app** copies a setup prompt for a local MCP app. Keep the Fleet running. The app can list agents, send messages, read replies and read the task board. Messages carry their app origin and cannot approve changes on the owner's behalf. To disconnect, remove the local server from the app.
