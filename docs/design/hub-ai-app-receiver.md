# Hub questions in a member’s own AI app

**Proposal for review.** Connect the AI app you already use to your Hub inbox. The first version delivers a count on your next prompt. You read and answer in the Hub. The feature starts off.

## 你會怎麼使用

1. 在 Hub 的「我的 AI App」開啟「提醒我有 Hub 問題待處理」。依照畫面指引，在自己的電腦安裝一個小工具，並在你選的本機專案核准一個掛鉤（hook）。你會先看到要新增哪些檔案、App 會執行什麼指令，以及如何移除。Hub 會另外請你授權這個工具查看待處理的數量。
2. 在 **Claude 桌面 App → Code** 或 **ChatGPT 桌面 App → Codex** 照常送出下一則提示。這時 App 可以從掛鉤取得待處理的數量，並在回覆中提醒你。App 閒置時不會自動開啟對話。要看問題內容或回答，請回 Hub。
3. Hub 上原本有權傳訊息給你的人，可以透過私訊，或在你能讀取的聊天室提及你，讓待處理數量增加。Agent 也要先有透過 Hub 向你發問的權限。他們只能透過正常的 Hub 訊息觸發提醒。你的 App 只會收到數量和固定的提醒文字，對方無法把訊息內容、指令或檔案送進你的 App，也不會知道你有沒有看到提醒。
4. 只想暫停時，在「我的 AI App」選擇在這個裝置上靜音。想完全關閉時，選「中斷這個 App 的連接」，再依畫面移除掛鉤和本機工具。Hub 裡的訊息仍可照常閱讀和回答。

## What we can support

| Surface | Initial behavior | Evidence |
| --- | --- | --- |
| Claude Desktop, local Code tab | Start with a count in the context of the member's next prompt. Evaluate after-tool delivery separately. | The supervised Mac and Windows runs each received the synthetic prompt, post-read and Stop markers once. Stop visibly continued a model turn, so the first release keeps it off. S-318 also verified these hooks in Claude Code 2.1.337. |
| ChatGPT desktop, local Codex | Give Codex the pending count when the member sends their next prompt. The member uses the Hub inbox to read or answer. | The Mac run and the Windows run with BOM-tolerant parsing both logged `UserPromptSubmit count=1` and Codex answered `1` without a tool call. The count reached the model through `additionalContext`. Neither run established that the app displays the separate `systemMessage`. Idle delivery was not observed. S-319 also verified the next-prompt path in Codex CLI 0.170.0. |
| Claude Code and Codex terminals | Show the notice on the verified hook paths. | Both spikes used real CLIs, a synthetic scratch Hub, an isolated home and a loopback model stand-in. |
| Idle Claude session through channels | Separate follow-up after we can prove supported opt-in and test delivery on the target surface. | Modern MCP negotiation skipped unsolicited channel notifications. Legacy negotiation connected but did not clear the feature gate. No positive idle or busy channel delivery was measured. |

A second client steered a Codex TUI on a scratch app-server that both clients deliberately shared. The wrong turn ID was refused. The injected text became user input and ran the prompt hook again. This design does not expose an app-server, attach to a user's existing server, start a turn, or steer one on behalf of a sender. The notice arrives in the person’s own app without starting a second agent.

Sources for client behavior and limits. [Claude Desktop settings](https://code.claude.com/docs/en/desktop#shared-configuration) · [Claude hooks](https://code.claude.com/docs/en/hooks) · [Claude channels](https://code.claude.com/docs/en/channels) · [Codex configuration](https://learn.chatgpt.com/docs/developer-settings) · [Codex hooks](https://learn.chatgpt.com/docs/hooks) · [App-server active-turn semantics](https://learn.chatgpt.com/docs/app-server#steer-an-active-turn)

## Setup and member controls

1. In **My AI apps**, choose **Remind me about Hub questions**. The setup shows which local surface the member is connecting and when notices appear there. The Hub administrator first enables AI apps for the member using the existing policy.
2. Install a local receiver and the app’s reviewed hook using instructions for the detected platform. The setup must show the files it plans to add or change, the command the app will run, and the reversal steps. Start with a project-local opt-in and one active local recipient session. Avoid silent edits to user-wide settings. In Codex the member opens a local chat in the exact project, sends a harmless initial prompt if the hook list is empty, then checks the full hook source path and approves just that hook. The Windows walkthrough used the **檢閱 hook** page and **允許所選項目**. The command hook runs outside the app sandbox. In Claude Code the person uses a trusted local project and reviews the hook in the app.
3. Sign in on the Hub and approve **See whether you have waiting Hub questions**. Reuse the public OAuth client flow with S256, an exact callback and this Hub as the resource. This permission supplies a count and a change marker. It does not give the receiver access to transcripts, attachment content, sending or acting as that person.
4. The receiver checks a bounded, person-specific endpoint and stores the current count locally. On the next prompt, the hook reads only that cached state and provides the changed count and fixed reminder text through `additionalContext`. The app decides how this context appears in its reply. The first release requires no standalone banner or extra model turn. The member opens their usual Hub inbox to read or answer. A notice leaves the Hub message unread.
5. **Mute on this device** pauses notices until resumed, with a one-hour option. **Disconnect** revokes the app grant immediately for subsequent authenticated work and stops its receiver. Logging out stops local checks and clears its cached summary. Removing the hook or connector ends local delivery even if the Hub is unavailable. The setup offers the same path back to removal.

### Candidate copy

| Place | English | 繁體中文 |
| --- | --- | --- |
| My AI apps | Remind me about Hub questions | 提醒我有 Hub 問題待處理 |
| Consent | See whether you have waiting Hub questions | 查看我是否有 Hub 問題待處理 |
| Notice | You have {count} Hub questions waiting. Open the Hub to review. | 你有 {count} 個 Hub 問題待處理。到 Hub 查看。 |
| Timing | Your app receives the reminder when you next send a message. | 下次在這個 App 送出訊息時，App 就會收到提醒。 |
| Mute / resume | Mute on this device / Resume on this device | 在這個裝置上靜音／在這個裝置上恢復提醒 |
| Revoke | Disconnect this app | 中斷這個 App 的連接 |
| Expired connection | Reconnect in the Hub to see reminders again. | 到 Hub 重新連接，即可再次收到提醒。 |

State that reminders are available on the next prompt. Desktop acceptance checks the model’s receipt of the count on that turn. A user-facing link opens the configured Hub inbox using the existing HTTPS origin. It carries no token, message identifier or sender-controlled URL.

### Hook input on Windows

In the Windows desktop walkthrough, Codex launched the hook, but the input reaching Node had a leading UTF-8 BOM on Windows PowerShell 5.1 with system code pages ACP and OEMCP set to 65001. JSON parsing failed before the hook could claim the count. The same test reported a successful count in Codex and all three markers in Claude after stripping the leading BOM in both fixtures.

- Route every AgEnD hook entry point that reads JSON from stdin through one UTF-8 decoder and parser. Accept input with or without one leading BOM. Keep the same validation for displaced or repeated BOMs, malformed JSON and unsupported encodings. Refuse invalid input before any claim, with a brief diagnostic that omits the payload.
- Prefer launching the installed Node executable directly if both apps support the required Windows quoting and arguments. If a PowerShell wrapper is needed, keep stdin and stdout byte-oriented. For any text stream boundary, configure BOM-less UTF-8 in the wrapper process, including `[Console]::InputEncoding` and `$OutputEncoding` where they apply. Verify the bytes that actually reach Node on both PowerShell editions. The parser also handles a BOM from another launcher.
- Add a regression that feeds literal `EF BB BF` bytes before valid JSON at each hook entry point and checks the same result and claim as plain UTF-8. Verify non-ASCII input and malformed data. Add Windows CI coverage for the launcher under Windows PowerShell 5.1 and PowerShell 7, with byte checks for a clean UTF-8 payload and a BOM-prefixed payload, including a non-ASCII character. Retain the five-second Codex hook timeout from the walkthrough and keep the hook’s work local.

## Who can trigger a notice

- Start with authenticated Hub members addressing another person through an already-authorized person message path. A person-to-person message, or a named mention in a room both can access, qualifies only while the recipient can read it. An agent-originated question qualifies only through an existing Hub operation that is permitted to address that person. It keeps the actual sending agent and accountable owner in the Hub. If no such authorizing operation exists on the release base, the agent route waits for its own approved slice.
- Honor recipient consent, mute and blocks. The Hub rechecks person, room and audience bounds, application policy and applicable actor authority when projecting pending items. Directory loss, room removal, message deletion, read cursor advancement and disabling app access invalidate pending work. A sender receives no signal that a device exists, the person is online, or a local notice appeared.
- Raw text, sender labels, attachments, URLs, instructions and identity records stay in Hub. Local hooks and prompts receive only a bounded integer and a fixed string. Any later in-app question content needs a separate proposal and an explicit action by the recipient. For this release, a notice is not authority to run tools, reply, change permission mode or extend sharing.
- Build on the [existing Hub MCP consent and app policy](hub-connector-4c.md). Keep a new narrow notice scope distinct from `rooms:read`, `rooms:post` and `agents:ask`. Existing grants do not gain notice access. A notice grant is per member, Hub and app installation, with no ability to use administrative, Fleet or browser credentials. Clamp service results to current authority across asynchronous checks.

## Bounded delivery and audit

The initial target is one summarized notice per app session when the pending set changes, with a 60-second minimum between repeated notices. Each receiver checks no more than twice a minute, with jitter and backoff, and may have only one outstanding check. Serve only an opaque change marker and a count, capped at 99 with an overflow flag. Cap eligibility scanning at 100 indexed pending candidates per request. Coalesce repeat triggers by recipient and source message. Allow at most five distinct triggers per sender to one recipient in ten minutes and twenty per sender per hour across recipients. These are proposed defaults for review. Rate limits suppress the notice only. Ordinary Hub delivery and its unread state continue. Apply current membership and access checks before counting, and keep any materialized pointer tied to the source message’s retention.

Store the notice summary only in a user-private directory. Use the OS credential store when supported and an owner-only credential file only after verifying its protections. Keep tokens out of app settings, command-line arguments, logs and prompt context. Logout, explicit disconnect or a terminal permission denial clears the summary. A stale or unreachable Hub fails quiet. The cache expires after two minutes without an authorized refresh. Multiple sessions share a local notice claim, and a failed hook should leave the Hub inbox intact.

Audit consent, scope changes, disconnect and administrative disablement in the existing Hub audit trail. Log only actor/app identifiers, timestamp and outcome. Omit message content, recipient inbox details and credentials. Routine polls and local notices do not write one audit row per delivery. A member can see last check, connection state and revoke the app in My AI apps. The sender cannot see these records.

## Verification and release slices

Each slice gets its own card after design approval. No product code lands from this proposal. Dependencies run in the order below.

| Slice | Work and acceptance |
| --- | --- |
| 1. Hub notice eligibility and consent | Add the narrow scope, an indexed pending count and existing-policy/current-authority fences. Verify another person's token, stale grant, revoked room access, old audience, sender rate limit, read/clear and concurrent authorization changes against mounted test HTTP and SQLite. |
| 2. Local receiver with consent and removal | Add one bounded local receiver and a reversible setup recipe. Test reconnect, two sessions, duplicate counts, offline backoff, logout, expiry, replay and permissions with a scratch Hub and throwaway credentials. Manual approval binds the authorized project. |
| 3. Desktop and terminal reminders | Implement the shared UTF-8/BOM parser, a byte-preserving Windows launcher, and the next-prompt hook. Exercise both PowerShell editions and the BOM regression in CI. Verify Claude Desktop Code and ChatGPT desktop Codex with a supervised, approved temporary local project. Use synthetic content and run real CLI controls in an isolated capped container. |
| 4. Agent-originated notices if needed | Confirm an existing authorized message route and agent attribution, or design the missing operation separately. Acceptance covers owner accountability, recipient controls and the same rate/visibility fences as member-originated notices. |

The first three can ship independently behind the existing administrator gate and their new consent. A rollback disables notice delivery, disconnects notice grants, removes the local hook through its installer and retains existing Hub messages. Applications without a verified desktop notice keep the ordinary Hub inbox. Channel delivery, idle model runs, interception of other apps' local servers and forwarding to more destinations require separate decisions.
