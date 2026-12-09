# Muse 1.4.28-R10562.1 audit (M-4287)

Compare the real 1.4.28-R10562.1 binary with the last audited 1.4.25-R9361.1. The
daily precheck says MAJOR (hard=1): "To continue this session, run…" appeared next
to "Use Up/Down", with seven literal counts changed and "Approve this" appearing.
The 1.4.28 changelog (no 1.4.26/1.4.27 entries) lists clearer approval prompts,
auto-review for network/hook/managed-policy approvals, a row in structured
questions for typing a direct instruction, ask-me mode asking before destructive
commands, more reliable resume, and Ctrl+Enter to send mid-turn.

## Method

Same rig as the 1.4.24 audit: both binaries run offline in bwrap --unshare-all
(private network, PID, user and UTS namespaces), a scratch HOME per case, a
private `tmux -S` socket with `-f /dev/null`, nice/ionice, a fake API key and the
local Responses-SSE mock. The mock gains a `request_user_input` tool call (its
schema was read from the binary's own request), and the controller gains
question, destructive-command, mid-turn and narrow-width scenarios. Every
scenario runs on 1.4.28 and on 1.4.25 (`control/`); the captures are classified
with the real MuseBackend.

## Static triage

- **"To continue this session, run" next to "Use Up/Down"** is string-pool
  adjacency: the sentence is in both builds, and only its neighbours changed. The
  live quit frame is the same on both builds (`To continue this session, run muse resume <uuid>`).
- **"Approve this"** is new only inside an embedded design guide ("Approve this
  target before producing a large catalog"). It is not a dialog.
- **The count changes** come from re-pooled strings, and the captures show no
  changed screen. The header is still `Muse Code <version>`. Rate-limit, quota
  and login frames classify as before.

## Finding: structured questions were never seen (both versions)

Muse's `request_user_input` tool is offered under AgEnD's own launch flags
(`--disable-approval --trust-workspace`). Its dialog sits above a live, empty
composer, so on both 1.4.25 and 1.4.28 MuseBackend reads the pane as idle, with
no dialog and no card. A delivery (paste + Enter) then answers the question with
the option under the cursor, and the delivered message is lost
(`question-delivered*`). This gap predates 1.4.28. The 1.4.28 change adds a row
below "None of the above": "Tell Muse what to do instead". Typing with the cursor
on that row opens `Clarify: …▌`, and Enter sends it as the answer.

## Design

1. **Hold:** add `museQuestionActive(pane)`, a runtime dialog that is
   `holdOnly`, `blocksDelivery` and `inputBlocked` with no keys. It is active when
   all of these hold:
   - the live composer and status bar are at the bottom (the existing layout
     proof);
   - the rows directly above the composer's top separator, back to the nearest
     `Request user input … — running (` row, contain the question footer
     (`Enter to select|toggle · … · Esc to interrupt`) or the review page header;
   - no separator and no echoed `❯` prompt row appear in between.

   The idle proof refuses the same frame.

   #5017 review: the provenance is muse's own None-of-the-above row with its hint in its own column. That means two or more ASCII spaces, or the hint on the next, deeper row. A reply quoting the dialog cannot draw that column: markdown collapses the spaces, and a code block indents every row (real captures `transcript-*`).
   - The running row is optional for the hold, so a pane that clips the top still holds.
   - The key hints may wrap over up to three rows.
   - In a short pane muse drops the status bar; the bare box at the bottom anchors the question there.

   Round 2:
   - The running row is matched by its final ` — running (<timer>)`, so headers may contain em dashes. Muse cuts long headers with `…`, and a row split over two is joined.
   - Without a readable running row, the block runs from the echoed prompt and the None row decides alone.
   - The None row's hint may break right after "Optionally".
   - The review page (no None row, so it needs the running row) joins its hints over up to three rows. The hold does not depend on reading the
   options, so every page is held: single choice, multiple choice, several
   questions, review, a note, Clarify and preview.
2. **Card:** `readMuseQuestionCard(pane)` reads the single-question,
   single-choice page as a question card. The options are the model's options
   plus "None of the above". The 1.4.28 instruction row becomes the card's
   typed answer (`freeText`, cursor `options.length`). The card needs the running row and the whole question (no `…`), and it sets `noSkip`, because muse's Esc interrupts the turn. A Clarify row being
   edited (`▌`) is the `freetext` page. The built-in description texts are
   dropped, and a wrapped label is joined. Any other shape returns no card and
   stays held for the pane: several questions, multiple choice, a preview box, a
   note, or a Clarify row left by Esc.
3. **Typed answer:** in Muse, typing reaches the typed answer only while the
   cursor is on its row. The card says so (`typeOnRow`), and
   `answerRemoteCard`'s text action first walks there, one verified step at a
   time, then pastes, checks the whole text shows, and presses Enter. Other
   backends are unchanged.

## Unchanged

- Approval prompts AgEnD can meet: the escalated and the untrusted command prompt
  are byte-identical in shape, with the same identity and hold.
- Destructive commands under `--disable-approval` still run without a prompt
  (ask-me mode is not AgEnD's mode).
- Plain Enter mid-turn still queues ("Queued input · ↑ to edit"). AgEnD does not
  use Ctrl+Enter.
- Resume, the missing-session error, trust, logged-out, 429 retry and exhaustion,
  and 402 quota.

A pre-existing transient is recorded, not changed: the first painted working row
can be a bare `◇ Thinking` before its timer, and it reads idle for that instant on
both builds.

The audited ledger entry, the changes fragment and mark-audited follow the merge.
