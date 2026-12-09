# Muse 1.4.28-R10562.1 — isolated audit (M-4287)

## Provenance and isolation

| Version | Bytes | SHA256 |
|---|---:|---|
| 1.4.28-R10562.1 | 469608824 | 987080744b3928c3dd9b6ad1165632991b089c044609af7daec1efcd303d4202 |
| 1.4.25-R9361.1 control | 468724056 | c1b728fb9732503c5e1869e3ad2f2c9bdb5b2638fb4cf398d6e2c46aa6d8f94a |

Both binaries came from the version-pinned Muse download, through the upstream-watch
download command (`check-cli-versions.sh --download`). Neither binary is committed.
The installed Muse launcher, account and configuration were never used.

`rig/` is the 1.4.24 rig with new phases:
- **What it runs:** the real binaries in bwrap --unshare-all (private network, PID, user and UTS namespaces).
- **Per case:** a scratch HOME, and a private `tmux -S /tmp/muse-m4287.sock -f /dev/null` inside the sandbox's own /tmp.
- **Priority:** nice 10 and best-effort I/O priority 7.
- **Mounts:** only OS runtime files, the read-only binary and harness, and the owned output directory.
- **Network:** loopback, used solely by the local Responses-SSE mock. The API key is fake, and no credentials or provider quota are used.

Phases (`AUDIT_PHASE`):
- **`full`** (`bash rig/run.sh <binary> <output>`): the 1.4.24 scenarios, plus:
  - structured questions (`request_user_input`: single, Down×4, Esc, multiple choice);
  - destructive commands under AgEnD's flags;
  - plain Enter mid-turn.
- **`qdeliver`:** a delivery (paste + Enter) into an open question, and the last row chosen.
- **`clarify`:** typing on the instruction row, Clarify and Esc, two questions with their review page, and a note.
- **`q80`:** an 80-column question with a wrapped question and label.
- **`preview`:** a preview box, and a toggled multiple choice.
- **`r2`** (#5017 review):
  - replies quoting the dialog next to the free composer (`transcript-quote`, `transcript-fence`);
  - 16- and 12-row panes (`question-short-*`: Muse keeps the running row and hints, cuts the question with `…` and drops the status bar);
  - 60- and 70-column single choice and 80-column multiple choice (`question-narrow-*`, `question-multi-80`: the hints and the built-in hints wrap).
- **`r3`** (#5017 review, round 2):
  - an em dash inside a question header (`question-header-dash`);
  - two dash headers at 50 and 80 columns: muse cuts the running row's headers with `…` on one row, and the hints wrap over three rows (`question-two-header-wrap-*`);
  - the review page with its hints wrapped (`question-two-review-*`).
- **`accept`** (`bash rig/run-accept.sh <binary> <output> <checkout> <node-prefix>`): the acceptance run.
  - It also mounts node and an AgEnD checkout read-only, so `rig/accept.mjs` drives the real Muse with AgEnD's own `readMuseQuestionCard` and `answerRemoteCard`.
  - Results are in `accept.json`. Each `accept-*` capture is the pane three seconds after the answer.

The mock's tool schema for `request_user_input` was read from the binary's own
request (1–3 questions of 2–3 options, single or multiple choice, optional
preview). Every capture has a 1.4.25 control of the same name under `control/`.

## Verdict

**Detector change: structured questions.** On both builds, Muse's question sits
above a live, empty composer, and AgEnD read the pane as idle, with no dialog. A
delivery's Enter answered the question with the option under the cursor, and the
delivered text was lost (`question-delivered*`). This predates 1.4.28.

1.4.28 adds the "Tell Muse what to do instead" row. Typing with the cursor on that
row opens `Clarify: <text>▌`, and Enter sends it as the answer (`clarify-*`,
`accept-text`).

The fix (docs/design/muse-1.4.28-audit.md) has three parts:
- **Provenance:** a question is recognised by muse's own None-of-the-above row with its hint in its own column (two or more spaces, or the hint on the next, deeper row), under key hints directly above the live box. A reply quoting the dialog cannot draw that column: markdown collapses it, and a code block indents every row (`transcript-*`). The running row is not required for the hold, so a clipped top still holds.
- **Hold:** every live question page is held (holdOnly, blocksDelivery and inputBlocked, with no keys), and the idle proof refuses it.
- **Card:** the plainest page (running row on screen, one question, single choice, nothing cut with `…`) is a chat card, with no Esc button (Muse's Esc interrupts the turn). On 1.4.28 the instruction row is the card's typed answer, reached by walking the cursor to it.
- **Acceptance:** AgEnD's answer path answered the real question by option, by "None of the above" and (1.4.28) by typed instruction. On 1.4.25 a typed answer is refused, and the question stays held.

**Otherwise unchanged:**
- The header, idle and ready state, busy, the cancelled draft, trust, logged-out, quit and resume, and the missing session (exit 1 on both builds).
- Escalated and untrusted approvals: identical frames and identities.
- 429 retry and exhaustion after 10 attempts (rate_limit/failover), and 402 quota (quota/notify), at 120 and 80 columns.
- Destructive commands under `--disable-approval` run without a prompt on both builds; ask-me mode is not AgEnD's.
- Plain Enter mid-turn still queues (`Queued input · ↑ to edit`).

The precheck's "To continue this session, run" next to "Use Up/Down" is
string-pool adjacency: the live quit frame is the same on both builds. "Approve
this" is text inside an embedded design guide.

Recorded, not changed: the first painted working row can be a bare `◇ Thinking`
before its timer starts. It reads idle for that instant on both builds. The
1.4.25 `echo-busy` control caught that instant, so the busy assertions use the
timed `echo-busy-enter*` frames.
