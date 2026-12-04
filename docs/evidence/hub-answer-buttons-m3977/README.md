# Direct Hub answer buttons

The member already sent answer buttons and the Hub stored them under the answer's exact release digest. The modern direct-chat adapter dropped the stored view while constructing its answer message. The shared thread mapper also excluded buttons on direct messages, and its action controller enabled clicks only in group rooms. The older direct-chat renderer retained the button view.

The fix carries the authorized button view onto the direct answer with the server-owned asker identity, uses the existing button widget, and enables direct actions only from the room's current negotiated features. Group behavior is unchanged. The existing POST button endpoint still checks the asker, room, current grant/eligibility and idempotency. No new authority, transport capability, storage format or button protocol is introduced.

## Regression evidence

Two controls fail by assertion on the baseline: stored buttons are present in the legacy entries but absent in the modern HTTP messages, and the direct thread mapper removes them. Candidate focused checks cover:

- Real HTTP answer storage, current projection, selecting a button, exact `[button] Revise` follow-up and replay without a second delivery.
- Current direct widget and click actions, with refusal when the negotiated feature is absent.
- Actual `report_result` handler through the representative: three buttons travel with a supported answer; an unsupported Hub returns an explicit error and sends no answer frame.
- Existing storage, policy and representative safety cases.

The focused five-file run passes 176 tests with at most two workers. Four independent mutants are caught by their intended assertions: drop the direct view, hide the direct widget, deny direct actions and ignore the direct capability. Candidate source bytes are restored after every run.

The browser harness uses synthetic data and production HTML/assets; it is separate from the real HTTP click control. It refuses host load above 8 or available RAM below 8 GiB and runs one Chromium serially. All32 captures and237 browser assertions pass: modern/legacy, before/after,1366/390px, EN/zh-TW, light/dark. No page errors, foreign requests, unexpected writes or horizontal overflow; all image/source hashes match, and the one browser/server are cleaned. The native source+selected-test typecheck exits0. After the five-file run, the HTTP control was strengthened to assert the exact member-facing question frame and passed again; counts overlap. All32frames were visually inspected: modern-before absent, modern-after all three readable/unobscured, legacy preserved. Static appearance is separate from click/DOM controls. Open report.html for the self-contained evidence.

Rollback: revert this PR. There is no migration or persistent format change. No live Hub, Fleet, directory, provider or CLI campaign is used.

Review delta: the older M3127 mapper contract now expects buttons for direct agent answers while still refusing person-message widgets. The real HTTP projection explicitly pins the server-known asker id; a wrong-asker mutant fails that assertion. The three affected suites pass 66 tests (overlap with the original run). Production assets and all captures remain byte-identical.
