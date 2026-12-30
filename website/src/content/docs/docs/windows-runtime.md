---
title: Run an agent on Windows
---

<!-- Generated from docs/windows-runtime.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

Choose the computer that owns the agent's files and CLI login. With AgEnD in WSL, **Use the AgEnD computer's Windows CLIs** runs the agent on the Windows side of that computer. For another Windows PC, enable pairing and install the small Runtime there. In both cases the Fleet host keeps the dashboard, conversations and administrator authority. Both options are off by default.

## Use the AgEnD computer

Windows Runtime is experimental. The local Windows CLI switch and pairing switch are independent. Enable the one for the computer where the agent will run.

Install Windows Node.js and sign in to the supported CLI as the Windows user who will run it. From your local administrator dashboard, open **Settings → Runtime**, enable **Use the AgEnD computer's Windows CLIs**, then confirm. On the **AgEnD computer** card open **CLI diagnostics → Detect Windows CLIs**. Check the version and sign-in before creating an agent with a Windows working folder. Detection runs when you request it. Turning off the setting stops that computer's active Windows turn.

## Connect a different PC

Install a supported Node.js version for Windows (22.14 or later in 22.x, 23.6 or later in 23.x, or 24 and later) on the target PC before using either installation method.

1. In **Settings → Runtime**, allow other Windows computers to pair, then choose **Connect a computer**. Enter the Fleet's HTTPS address as the other PC can reach it. A loopback HTTP address is suitable only with a local tunnel on that PC.
2. On the **Windows (PowerShell)** tab, copy the one-time install command. Run it as the Windows user who owns the CLIs. The command checks the installer hash and uses a short-lived, single-use token to connect immediately. Keep the whole command private.
3. For the manual ZIP route, download the offered ZIP, extract it on Windows and start `connect-agend.bat`. Open **Manual options** in the Fleet dashboard and enter its one-time pairing code at the prompt. Compare the fingerprint in the Runtime window with the one in **Settings → Runtime** before approving that computer. Refuse an unexpected request.
4. Select the connected computer's card, refresh its CLI inventory, then choose that computer when setting up an agent. Its working folder and any named account stay on that PC. Offline cards show the last inventory; reconnect before dispatching work.

<img src="/AgEnD/assets/windows-runtime/approval.en.png" width="1366" height="846" alt="Manual pairing request showing the example Windows computer and the fingerprint to compare with its terminal." loading="lazy">

## Update, recover or revoke

Managed one-line installs check the paired Fleet for Runtime updates. They verify the bundle and wait for the Runtime to be idle. A failure before activation restores the previous verified code. Check **Update failed** and **Needs you** before retrying. ZIP or unmanaged installations may require the reinstall command from the machine card. Preserve the existing profile folder so the repaired runner can use its existing pairing.

After a short connection loss, the Runtime reconnects and reports the execution state. If a crash leaves a turn **unknown**, inspect the Windows processes before using the recovery action. Recovery clears the block without replaying the prompt. To retire the PC, revoke that computer in **Settings → Runtime**, then stop or disconnect its local Runtime. Check the name and fingerprint before revocation.
