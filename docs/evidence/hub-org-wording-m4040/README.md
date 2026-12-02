# M-4040: organization account and members on the Hub screens

The user chose 組織帳號 / 成員 (organization account / members) over 公司帳號 / 同仁. These are real-app captures of the main Hub screens after the change. The Hub is the actual sealed production factory over HTTPS with an inert directory; the Fleet is the owned web fixture. No live AD, Hub, CLI, model or account was used.

| Picture | Screen |
|---|---|
| `m4040-<case>-1-hub-sign-in.png` | Hub sign-in: "Use your organization account." / 「請使用組織帳號登入。」 |
| `m4040-<case>-2-hub-let-members-join.png` | Administration → Manage: **Let members join** (讓成員加入), the three steps |
| `m4040-<case>-3-fleet-settings-hub.png` | Fleet Settings → Hub: the one address box with **Sign in with organization account** (以組織帳號登入) |

Cases: desk-en-light, desk-zh-TW-dark, phone-en-dark, phone-zh-TW-light (12 pictures).

`receipt.json` has 34/34 checks: on every screen, the new words are present and none of the old ones remain, the page fits, and there are no browser errors. It also has the sha256 of each picture and of the source files.

Run: `REPO=$PWD PW_DIR=<playwright-core> OUT=docs/evidence/hub-org-wording-m4040 npx tsx scripts/manual/hub-org-wording-m4040/web.mts`
