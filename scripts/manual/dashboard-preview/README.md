# Preview an agent list

Use a trusted tools checkout with development dependencies installed. Run the helper as the same user on the same computer as the Fleet, with the same AGEND_HOME. The installed Fleet must include dashboard preview support.

1. In **Settings → Web dashboard → Dashboard previews**, enable the switch and confirm the access change. The switch is off by default.
2. From the tools checkout run `node scripts/manual/dashboard-preview/preview.mjs start my-reviewed-branch`. A PR number also works if the same commit is on a branch in songsid/AgEnD. An optional final argument sets the loopback port (default 48632). Check the printed commit against the reviewed commit before opening the preview.
3. Sign in as an admin. Open **/preview** on the existing dashboard address, including on your phone. The second port is for the dashboard server only. Keep the command running while trying the list.
4. Stop with Ctrl+C or `node scripts/manual/dashboard-preview/preview.mjs stop`. Stop also clears a stale registration after a crash. To try a new revision, stop and start again, then reload. Turn the switch off when finished.

The helper fetches the pinned commit from GitHub and bundles its tracked sidebar modules and styles. It does not run the branch's server or installation scripts. A branch must retain the shared InstanceNav entry and supported preferences API. Use reviewed internal code only. The sandbox limits accidental writes, but cannot guarantee that hostile code will keep displayed data confidential.

Only the list and status are live. No chat, model or account details, prompts, files, or agent controls are supplied. The installed dashboard checks the current admin session on each read and passes data to the sandbox. The preview uses its own arrangement, View choices and theme in this browser, per Fleet, viewer and ref. A session without a linked person gets a session-specific layout. A new ref starts with defaults. Closing the preview does not erase those browser preferences. The service worker has no fetch handler. Stopping, switching off, signing out or changing the active preview ends the display on its next poll.
