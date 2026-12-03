# Beta.30 release sync and user-look frames

Normal merge of the current release `64f0d02b2edbeb89fa42ab897c7ba5055770db69` into `05ee1355dbe98fc70fc0ac3db71c863aceb0bb4b`, without rebase or force-push. The sole conflict was `src/web-api.ts`: keep this PR’s `loginWithEmail` / `email-or-account` marker and the incoming neutral Hub loading page plus Hub icon flavor. The other three shared source files auto-merged. The normalized 361 added/deleted source/test lines are identical to the prior author patch (SHA-256 `2178a2fa0ee6bd0abd110c1fd2c58933cdf45ca2b31102d45ff50f8c273fa5d7`); 51 own-only and 888 incoming-only paths match their parent blobs before the capture-driver/evidence update.

Fresh focused verification: `npx vitest run tests/hub-directory-email-m3795.test.ts tests/hub-directory-init-lookup.test.ts tests/hub-compose.test.ts tests/hub-ui-s3-server.test.ts tests/hub-ui-s3.test.ts tests/named-link-test-2906.test.ts --maxWorkers=2` — 315 tests / 6 files pass. Conflict integration: `npx vitest run tests/hub-session-first-frame-m3881.test.ts tests/hub-app-icon-m3882.test.ts --maxWorkers=2` — 11 tests / 2 files pass. New exact-head CI must compile this head; no full-suite or full-typecheck loop was repeated.

Four fresh zh-TW originals, also attached separately on M-3795:

- `after-desk-light-zh-TW.png`: company email in the sign-in field with the approved hint.
- `signed-in-desk-light-zh-TW.png`: that synthetic email successfully signs in; the form leaves the DOM.
- `refused-desk-light-zh-TW.png`: wrong password, unchanged generic refusal「帳號或密碼不正確。」and an enabled resting button.
- `after-phone-dark-zh-TW.png`: phone view of the current form/hint.

The bounded driver uses the actual merged app over a loopback scratch HTTPS Hub, real HTTP/session/SQLite path and a synthetic directory identity (`alex@example.test`). It does not contact a live directory/account/Fleet and does not prove a native browser credential-save bubble. All four originals were individually inspected with the builtin image viewer: readable Traditional Chinese, balanced hint spacing, no clipping or private data. All four have zero page errors or horizontal overflow. Both form views measure 14px above and below the hint and `autocomplete="username"`. The refusal clears the password; resting opacity is 1 and disabled=false. Browser, contexts, listeners and scratch home close in finally. Earlier galleries and bindings are historical snapshots, not captures of this release tree.

User-look HOLD remains: keep the PR draft. This conflict requires Fable’s scoped delta clearance; no user visual release, new formal verdict or coordinator gate is claimed. Rollback is to revert this branch merge before approval; no persistent schema change is authored by this PR.
