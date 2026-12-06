# Hub message reminders in your own AI app

**2026-12-06 使用者確認第一版範圍。** 只計入聊天室指名提及的訊息，下次送出提示時提醒則數。成員之間的私訊等 Hub 支援後再議，主動查看 Hub 訊息另案提案。

**Proposal for review.** Connect the AI app you already use to your Hub inbox. The first version delivers a count on your next prompt. You read and answer in the Hub. The feature starts off.

## 這一版還不能做什麼

App 只會收到待回覆的則數，不會收到問題或訊息內容。App 閒置時不會收到通知，正在回覆時也不會插入新訊息。AI 無法代你回答，請到 Hub 查看和回覆。

**後續提案「主動查看 Hub 訊息」（pull on request）。** 你可以對自己的 AI 說「看一下 Hub 訊息」，再確認這一次允許它讀取你目前有權查看的待回覆項目。這需要另外同意，並先說明內容會交給你的 AI App 和服務商。Hub 傳回的內容會以引文呈現，供 AI 閱讀，發訊者寫在裡面的話不能授權 AI 執行指令。這項提案不包括代你回覆，也不會在你沒提出請求時讀取內容。

## 你會怎麼使用

每個 App 約 3–5 分鐘，共三步。一般需要確認安裝、允許 Hub 查看則數、核准 App 的掛鉤，共 3 次。若 App 已核准該掛鉤，就少一次。選「我的所有本機專案」要多確認 1 次。若選了尚未信任的本機專案，而 App 要求信任資料夾，還需要確認 1 次。下方試送的提示不算核准。Hub 管理員事先開放使用 AI App，不用每位成員逐次請管理員核准。

1. **選提醒範圍，確認安裝。** 在 Hub 的「我的 AI App」選「提醒我有 Hub 訊息待回覆」，再選 **Claude 桌面 App → Code** 或 **ChatGPT 桌面 App → Codex**。預設「只有這個本機專案」，提醒只會出現在你選的專案，切到其他專案就不會出現。也可以另外確認「我的所有本機專案」，這個 App 在這台電腦上的本機專案都能收到提醒。兩種範圍都只適用於有開啟此功能的本機對話。畫面會列出要加入的檔案、指令和移除方式，再請你確認安裝。小工具只在你送出提示時執行。
2. **允許 Hub 只提供則數。** 用平常的 Hub 帳號登入，核對「查看我是否有 Hub 訊息待回覆」並按「允許」。這項權限只讓小工具查看則數。
3. **在 App 核准掛鉤，然後照常聊天。** 在已選的本機專案開啟對話。Claude Code 若要求信任資料夾，請核對路徑；再核對並核准 AgEnD 掛鉤。Codex 用「檢閱 hook」或在「設定 → 程式設計 → 掛鉤」找到它，檢查完整檔案路徑及指令後，只允許該項。若空白對話還看不到，先送「請只回覆 OK，不要使用工具或讀檔。」再查看。核准後，下次送出自己的提示時，App 就能取得則數。

第一版只計入成員親自在 Hub 的聊天室裡指名提及你的未讀訊息。全體通知和 AI 自動發出的貼文或回答不會觸發提醒。私訊要等 Hub 有成員直接傳給另一位成員的功能，再另外接上。發訊者不會知道你有沒有連接 App、在線上或看到提醒。讀過的訊息會從則數移除。

只想暫停時，在「我的 AI App」選擇在這個裝置上靜音。要完全關閉時，選「中斷這個 App 的連接」，再依畫面移除掛鉤和本機工具。Hub 裡的訊息仍可照常閱讀和回答。

### 設定完會看到什麼

例如，你照常問 Claude Code 或 Codex：「請幫我列出今天要做的三件事。」如果這時有兩則 Hub 訊息待回覆，App 可能在原本的回覆後補一句：

> 你有 2 則 Hub 訊息待回覆。到 Hub 查看。

Hub 管理員可以決定哪些成員能連接 AI App。這個功能不新增「誰已連接」名單；管理員依原有的稽核權限只能查到誰連接或中斷過，這裡看不到任何人的聊天內容。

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

1. The existing Hub administrator policy enables AI apps for eligible members. In **My AI apps**, the member chooses **Remind me about Hub messages waiting for me**, their local app, and one project or all local projects. The setup lists the exact changes and asks before writing. A separate confirmation is required for all local projects.
2. Sign in on the Hub and approve **See whether you have Hub messages waiting for you**. Reuse the public OAuth client flow with S256, an exact callback and this Hub as the resource. The scope only supplies a count and a change marker. The member reviews and approves the exact hook in their app, where required. In Codex, open a local chat in the selected project and send a harmless initial prompt if the hook list is empty. The Windows walkthrough used the **檢閱 hook** page and **允許所選項目**. The command hook runs outside the app sandbox.
3. On each eligible prompt, the hook can fetch a count under the budget below and give the count and fixed reminder text to the model through `additionalContext` when the count has increased. The app decides how to present it. The prompt flow never starts an extra turn. A notice leaves the Hub message unread.
4. **Mute on this device** is checked locally before reading credentials, fetching or using the cache and again before emitting a notice. It pauses checks and notices until resumed, with a one-hour option. **Disconnect** revokes the app grant immediately for subsequent authenticated work. Local removal first disables the hook and clears the local credential and cache, then completes Hub revocation in the browser. If offline, the member can finish Hub revocation from **My AI apps** later. Signing out of the local reminder clears its local summary and stops checks. Signing out of the Hub browser tab alone leaves the separately authorized app grant active.

### Files the setup changes

| App | Only this trusted local project | All my local projects on this device |
| --- | --- | --- |
| Claude Code | `.claude/settings.local.json` in the project | `~/.claude/settings.json` by default, including `%USERPROFILE%\.claude\settings.json` on Windows |
| Codex | `.codex/hooks.json` in the project | `$CODEX_HOME/hooks.json`, or `~/.codex/hooks.json` on macOS and `%USERPROFILE%\.codex\hooks.json` on Windows if `CODEX_HOME` is unset |

Both scopes add one command under `hooks.UserPromptSubmit`. The preview shows the resolved path, exact quoting and app-specific executable. For example, the macOS preview in either app would include these lines, merged into any existing list of handlers.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "\"/Users/example/Library/Application Support/AgEnD/HubReminder/remind\"",
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```

On Windows the command uses the resolved Windows launcher path, for example `"command": "\"C:/Users/Example/AppData/Local/AgEnD/HubReminder/remind.exe\""`. The executable names and paths are proposed. The settings contain no tokens or project-provided command arguments. The member confirms the resolved path and the broadened scope separately from the Hub permission. The launcher runs from a user-private install directory and keeps its network origin and credential independent of the working directory. All-projects may also cover local Codex projects that have not been marked trusted. The confirmation names that exposure. Project scope verifies the effective project path each time it runs. Both scopes respect managed hook policy and stop if either app refuses the hook.

To undo, use **Disconnect this app**, then remove only the AgEnD handler from the exact file shown, along with any approval for that handler. Setup preserves other handlers and settings. It does not delete or restore an entire user settings file. When switching scope, remove the previous registration as part of the reviewed change to avoid registering the handler twice. A shared claim also coalesces two concurrent runs. The setup and removal flow keeps all-projects opt-in unpublished on any platform or app until real-app coverage verifies loading, approval and reversal. [Claude hook settings](https://code.claude.com/docs/en/hooks#hook-locations) · [Codex hook locations and trust](https://learn.chatgpt.com/docs/hooks)

### Candidate copy

| Place | English | 繁體中文 |
| --- | --- | --- |
| My AI apps | Remind me about Hub messages waiting for me | 提醒我有 Hub 訊息待回覆 |
| Consent | See whether you have Hub messages waiting for you | 查看我是否有 Hub 訊息待回覆 |
| Notice, one | You have 1 Hub message waiting. Open the Hub to reply. | 你有 1 則 Hub 訊息待回覆。到 Hub 查看。 |
| Notice, multiple | You have {count} Hub messages waiting. Open the Hub to reply. | 你有 {count} 則 Hub 訊息待回覆。到 Hub 查看。 |
| Notice, over the display limit | You have 99+ Hub messages waiting. Open the Hub to reply. | 你有 99+ 則 Hub 訊息待回覆。到 Hub 查看。 |
| Scope | Only this local project / All my local projects | 只有這個本機專案／我的所有本機專案 |
| Timing | Your app receives the reminder when you next send a message. | 下次在這個 App 送出訊息時，App 就會收到提醒。 |
| Mute / resume | Mute on this device / Resume on this device | 在這個裝置上靜音／在這個裝置上恢復提醒 |
| Revoke | Disconnect this app | 中斷這個 App 的連接 |
| Expired connection | Reconnect in the Hub to see reminders again. | 到 Hub 重新連接，即可再次收到提醒。 |

State that reminders are available on the next prompt. Desktop acceptance checks the model’s receipt of the count on that turn. An **Open Hub** control in setup can open the configured HTTPS inbox directly. `additionalContext` contains only the count and fixed notice text, with no Hub origin, URL, token or message identifier.

### Hook input on Windows

In the Windows desktop walkthrough, Codex launched the hook, but the input reaching Node had a leading UTF-8 BOM on Windows PowerShell 5.1 with system code pages ACP and OEMCP set to 65001. JSON parsing failed before the hook could claim the count. The same test reported a successful count in Codex and all three markers in Claude after stripping the leading BOM in both fixtures.

- Route every AgEnD hook entry point that reads JSON from stdin through one UTF-8 decoder and parser. Accept input with or without one leading BOM. Keep the same validation for displaced or repeated BOMs, malformed JSON and unsupported encodings. Refuse invalid input before any claim, with a brief diagnostic that omits the payload.
- Prefer launching the installed Node executable directly if both apps support the required Windows quoting and arguments. If a PowerShell wrapper is needed, keep stdin and stdout byte-oriented. For any text stream boundary, configure BOM-less UTF-8 in the wrapper process, including `[Console]::InputEncoding` and `$OutputEncoding` where they apply. Verify the bytes that actually reach Node on both PowerShell editions. The parser also handles a BOM from another launcher.
- Add a regression that feeds literal `EF BB BF` bytes before valid JSON at each hook entry point and checks the same result and claim as plain UTF-8. Verify non-ASCII input and malformed data. Exercise Windows PowerShell 5.1 and PowerShell 7 under UTF-8 (65001) and the default Big5 (950) and Western European (1252) code pages, using isolated Windows CI or VMs for those system configurations. Check the bytes delivered in both directions, and on each PowerShell edition verify that the real app receives the full zh-TW fixture notice intact. Retain the five-second Codex hook timeout from the walkthrough.

## Who can trigger a notice

The release branch has browser room posts with named person mentions. Its existing one-to-one path is for chats with agents. Slices 1–3 use this trigger set.

| Stored author and submission path | Addressing form | Counts |
| --- | --- | --- |
| `person`, interactive browser room post committed through the existing group room service, with no app or agent attribution | Explicit typed mention resolved to the recipient’s person subject or membership ID | Yes, once for another member who can still read the unread post |
| Same browser path | Plain text name, an agent mention, or `all` by itself (including @All agents) | No |
| `person`, OAuth `rooms:post` via `hub_room_post`, or a Fleet agent post with a receipt on a person's behalf | Any mention, including explicit named person | No. These posts can carry a person author but retain app or agent provenance. |
| `agent`, `assistant` or `system`, including posts and answers. Also the separate direct agent post and answer paths. | Any | No |
| Person-to-person private message | Direct recipient | Deferred until an authorized person-to-person route is available for this design |

The first slice tests every table row and explicit exclusions for self-mentions, read or deleted posts, archived rooms, an audience before the member joined, and revoked membership. Accept mention identities from the committed structured mention list. For a post containing both `all` and a valid named person mention, only the explicit mention can qualify.

- The reminder endpoint derives the recipient solely from the authenticated notice token and accepts no recipient selector. It checks current consent, membership, audience bounds and app policy. Directory loss, room removal, deletion, read cursor advancement and disabling app access invalidate pending items. Device mute is local and does not change the inbox. A sender receives no signal that a device exists, the person is online, or a local notice appeared.
- Raw text, sender labels, attachments, URLs, instructions and identity records stay in Hub. Local hooks and prompts receive only a bounded integer and a fixed string. A notice grants no authority to run tools, reply, change permission mode or extend sharing.
- Build on the [existing Hub MCP consent and app policy](hub-connector-4c.md). Keep a new narrow notice scope distinct from `rooms:read`, `rooms:post` and `agents:ask`. Existing grants do not gain notice access. A notice grant is per member, Hub and app installation, with no ability to use administrative, Fleet or browser credentials. Clamp service results to current authority across asynchronous checks.

## Bounded delivery and audit

Use a short-lived hook process on the next prompt. It reads the OS credential store and makes at most one bounded request to the configured Hub over HTTPS. The hook has a 1.5-second work budget including credential lookup, networking and credential refresh. It sends credentials only to the configured origin and refuses redirects. If the token needs refresh, that invocation can spend its one request on refresh, then check the count on a later prompt. The five-second app timeout remains the outer guard. One prompt-time process is enough because the first release only delivers on a prompt. It can add up to 1.5 seconds to that prompt. This design needs no service to start at login, update in the background, or uninstall, and no retries within a prompt. An installation lock shared across processes allows only one outstanding check across local chats. A shared cooldown limits checks to twice a minute. Back off across prompts after transient failures. The Hub response contains only an opaque change marker and a count, capped at 99 with an overflow flag. Cap eligibility scanning at 100 indexed pending candidates per request. Coalesce triggers by recipient and source message. Allow at most five distinct triggers per sender to one recipient in ten minutes and twenty per sender per hour across recipients. Rate limits suppress the notice only. Ordinary Hub delivery and unread state continue. Apply current access checks before counting and tie any materialized pointer to the source’s retention.

Apply sender rate limits at notice admission. A suppressed source message goes to the Hub inbox normally and never enters the reminder count or changes its marker. It does not become eligible later when the rate window rolls over. Admitted items leave the count when read or no longer visible.

Store tokens in the OS credential store. If that store is unavailable, setup stops. Store the notice summary in a user-private directory scoped to the Hub, account and installation. Compare each fresh count with the last authorized count, treating the first positive count as an increase from zero. A same or lower count updates the baseline without notifying and clears any stale undelivered notice. On a timeout, transient failure or local cooldown, use only a previously authorized, unclaimed increase that is at most two minutes old. Otherwise, stay quiet and let the prompt continue. A cached count may lag behind the Hub within that window. Local reminder sign-out or disconnect, missing credentials, or authoritative access denial clears or invalidates the cache and suppresses delivery. Passwords, tokens and prompt text stay out of settings, command-line arguments and logs. Any number of eligible chats may be open. They share the installation’s count baseline and notice claim, decided atomically before returning context, with a 60-second minimum between notices.

Audit consent, scope changes, disconnect and administrative disablement in the existing Hub audit trail. Log only actor/app identifiers, timestamp and outcome. An administrator can use the AI apps policy switch to control eligibility. Administrators with existing audit access can see connection and revocation events, with no new member-by-member connection list or access to anyone’s chats. A member can see their own connection state and revoke the app in My AI apps. The sender cannot see these records. Routine checks and local notices do not write one audit row per delivery.

## Follow-up for separate approval — pull on request

When the member says 「看一下 Hub 訊息」, the app can propose a read, and then the member confirms that individual fetch in a trusted surface. Add a separate, read-only consent scope for pending items addressed to that member, with clear disclosure that selected content goes to the AI app and its model provider. Existing consent to counts conveys no read access. Recheck the recipient, item visibility and account policy at fetch time, and use a bounded response of quoted message data. A sender’s message or model-generated tool call cannot supply the member’s confirmation. The read path carries no permission to reply, forward, follow sender-supplied links or run instructions in the message. Define and test this capability in a separate proposal before it is built.

## Verification and release slices

Each slice gets its own card after design approval. No product code lands from this proposal. Dependencies run in the order below.

| Slice | Work and acceptance |
| --- | --- |
| 1. Hub notice eligibility and consent | Add the narrow scope, an indexed pending count and existing-policy/current-authority fences. Verify another person's token, stale grant, revoked room access, old audience, sender rate limit with no count or marker change, the author and mention matrix above, read/clear and concurrent authorization changes against mounted test HTTP and SQLite. |
| 2. Local hook, consent and removal | Implement the bounded prompt-time request, OS credential storage, private cache and reversible setup. Test the deadline, refresh, duplicate prompts, cross-session claims, freshness, terminal denial, backoff, logout and disconnect with a scratch Hub and throwaway credentials. Demonstrate that switching scopes or uninstalling preserves unrelated hooks. |
| 3. Desktop and terminal reminders | Implement the shared UTF-8/BOM parser, a byte-preserving Windows launcher and the count output. Exercise both PowerShell editions and the BOM regression in CI. Verify Claude Desktop Code and ChatGPT desktop Codex with synthetic content in supervised, approved local projects. Verify both install scopes on both OSes, including opt-in, changing project, removal, positive increases versus equal or decreased counts, and ordinary prompt behavior during a slow or unreachable Hub. Run real CLI controls in an isolated capped container. |
| 4. Additional senders and destinations, separate approval | Evaluate person-to-person messages and agent-originated notices only when there is an authorized route with attributable sender and explicit recipient. Cover the same recipient controls and rate and visibility fences as browser room mentions. |

The first three can ship independently behind the existing administrator gate and their new consent. A rollback disables notice delivery, disconnects notice grants, removes the local hook through its installer and retains existing Hub messages. Applications without a verified desktop notice keep the ordinary Hub inbox. Channel delivery, idle model runs, interception of other apps' local servers and forwarding to more destinations require separate decisions.
