# Agent-opened Hub one-to-one chats

## Product contract

A shared Fleet agent can send a text message to named people who already have permission to ask it through an active person grant or a team grant they currently match. The Hub opens or reuses the agent–person chat and places the message in it. From there the chat behaves like an ordinary Hub one-to-one. The person can reply or use the existing control for turning off agent-initiated messages. The post follows the existing unread, notification and mute rules.

The tool sends immediately without owner confirmation. Each batch produces one line in the originating agent’s Fleet chat, such as “Messaged 3 people on the Hub: Alex, Jo, and Wen.” The agent can message anyone on its eligible person and team list. The owner controls that audience through the existing sharing list. A new block feature, daily caps and an administration switch are outside this design.

## Tool and member protocol

Proposed tool: `hub_open_direct({ recipients: string[], text: string })`. A recipient is an exact person ID previously returned by an authorized Hub surface, or an exact name or login that resolves to one person in the agent’s eligible audience. Require 1–10 selectors, at most 512 UTF-8 bytes each, and nonblank text within the existing one-to-one text limit. The request-size bound limits work per call. It does not establish a daily quota. Ambiguous selectors are skipped with instructions to use a person ID. Team names, group names, wildcards, attachments and caller-chosen agent identities are outside the schema. Resolve aliases once and deduplicate by person key, preserving the input order in the results.

Use a new negotiated member capability, proposed `direct-open-v1`, with request `direct.open` and response `direct.open-result` on the existing authenticated Fleet link. This is a member protocol operation. It needs no browser endpoint. The Fleet selects the invoking agent’s own currently published exposure and supplies the exposure ID and revision, one operation ID from trusted tool admission, ordered selectors and text. The Hub binds the request to the current link, Fleet, owner and exposure. A peer without the capability returns unsupported before sending.

The outcome uses the submitted order. Each entry is either `sent` (display name, room ID and message ID), or `skipped` with a bounded reason. Examples are ambiguous name, no current person/team grant, AD-group-only access, or agent messages turned off. Echo the submitted label when a verified display name is unavailable. Reveal a specific grant reason only when supported by records the caller is permitted to see. Use a generic refusal for arbitrary unknown or unauthorized IDs. A timeout or temporarily unavailable authority is an unconfirmed operation outcome, never an eligibility refusal or a successful send.

## Hub authorization and persistence

1. Check the current link and publication, including owner/Fleet binding, exposure revision, freeze/pause state and the usual publication and person eligibility checks. An expired or revoked grant cannot authorize a post.
2. Resolve exact labels only in the scoped person/team audience. Match explicit person grants or current team membership using the existing team reader and grant evaluator. Filter to those two grant kinds before gathering subject facts. A known recipient with only an AD-group grant is skipped with “They can start a chat with this agent themselves.” If the scoped records cannot establish that distinction, return “No current person or team permission.” The operation needs neither an AD group expansion nor directory-wide search. An eligible recipient with both kinds of grant uses the person/team proof.
3. Finish any asynchronous eligibility work before writing. In the recipient transaction, recheck the link, exposure and grant identity/revision, time bounds, current team membership, person eligibility fence and any explicit denies already applied to ordinary asks. Check existing mute state before selecting or reopening the room. Choose among current person/team grants using the existing grant precedence. A concurrent revocation or team removal yields a skip with no room or post.
4. Use the canonical asker/exposure/owner lookup, existing reopen rules and direct sequence allocator. An existing chat must keep its ID and history where normal regrant rules permit reuse. A room backed by an old or AD-group grant must get a currently verified person/team proof before this post. Preserve mute across any allowed rebind and never use a second room to avoid it. If an existing room cannot safely be reused, refuse instead of creating a duplicate. Concurrent sends and the person starting the chat must converge on the same room.
5. Commit room creation or reuse, the proactive post, audit and recipient receipt together with the existing Hub unit of work. Reuse the direct-post content, duplicate-text suppression, unread and notification path. Emit the usual change after commit and only on the initial insert. The explicit new operation substitutes the narrower person/team proof for the first-question requirement in this transaction. The existing direct-post tool keeps its existing first-question check.

## Turn boundary and retries

A Hub asker could ask the agent to message other recipients. Check the originating request context on the Fleet before selection or journaling and again at dispatch. Require the invoking daemon, current admission and positively known non-Hub context. Refuse a Hub-originated turn even when its optional contact limit is off, and refuse unknown, restored-but-unproven, stale and asynchronous continuations of that turn. Carry the trusted origin throughout the operation. The tool arguments carry no authority over origin. Cover ordinary Fleet chat and scheduler calls separately from Hub answers and resumed work. Enable the tool only on surfaces with enough trusted context to enforce this rule.

A removed recipient could be selected from stale state. The Hub owns the final effect check for every recipient. A previously computed list, UI state or Fleet-side lookup is useful for selection only. There is no automatic retry under new authority or a changed binding.

A lost reply could result in a duplicate message. Journal the exact operation on the Fleet before sending, bound to the invoking agent, admission, Hub identity, Fleet binding and exposure. Keep its ID and payload across reconnect. On the Hub, persist an operation digest over the immutable request and stable recipient slots. Each slot has a unique idempotency identity, and the result is durable with the effect. An exact response retry returns completed results under current same-owner receipt authority. It may continue unprocessed slots only with current trusted admission and a fresh Hub authorization check. A changed request under the same ID is a conflict. Keep skipped outcomes stable, and return uncertainty if the journal cannot prove the result. Align retention and retry horizons with the existing direct-post journal. After expiry an ambiguous old request must never be treated as a fresh send.

Generate the Fleet line from committed results, with an operation-keyed durable local delivery record. Summarize confirmed sent recipients only. Retrying the same operation must not duplicate the chat record. If a partial result is still unconfirmed, complete the record from durable receipts or label it partial. No message text, recipient grants or chat history is copied into the record.

## Build order and estimate

Estimates are agent wall-clock for coding, focused tests and isolated acceptance, excluding CI queue and human review time.

| PR | Deliverable | Estimate |
| --- | --- | --- |
| 1 | Hub capability and member operation, recipient proof, atomic room reuse and proactive post, receipts, unread/mute and denial tests | 3–5 h |
| 2 | Fleet tool and trusted turn admission, durable retry and Fleet chat receipt, help text and paired scratch acceptance | 2–4 h |

Ship the capability and tool together. Verify both sides with paired scratch Hub/Fleet fixtures, including older peers, person and team recipients, AD-group-only and expired grants, removal during preparation, turned-off agent messages, a Hub turn with contact limit off, lost ACK, partial results and retry after reconnect. Verify a real Hub inbox shows the first unread message and the Fleet chat records the names once. Have Fable review the authorization boundaries and the leader review the user-facing text. Rollback removes the tool and negotiated capability. Already committed messages remain normal chat history.
