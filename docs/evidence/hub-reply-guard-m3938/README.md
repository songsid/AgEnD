# Hub questions on the existing reply guard

M-3938 slice 1 makes an accepted Hub question an independent inbound turn with the existing reply guard. Busy questions wait for the current work to finish. It preserves exclusive delivery in both directions and every request-context, grant, lease and owner check. It adds no Hub lifecycle, deadline, retry button or same-turn join.

## Source and behavior

The accepted-delivery owner registers a private, one-use route before IPC. It binds the screened wire, accepted message, correlation and current runtime. Inbound metadata cannot create this route. Pane confirmation arms the obligation; an IPC enqueue is not proof of delivery.

Only an actual Hub acknowledgement for that exact message and correlation settles it. A room report durably saved while awaiting acknowledgement does not, and a reaction gesture is distinct from a negotiated reaction acknowledgement. A peer report, another correlation and an older obligation never settle this one.

The existing guard owns its single recovery opportunity. The reminder names the exact question and correlation, preserves its original Hub marker, and retains its caller fence through paste, settle and Enter. A late acknowledgement or cancellation retires the reminder. Exhaustion uses the existing idempotent no-answer path. The modern room adapter reuses its existing no-answer marker without sending a second room reminder. An already saved real answer wins.

The existing backend capability and `reply_completion_guard` setting still decide whether automatic recovery runs. The adapter does not enable that setting or add recovery to unsupported backends. Crash, Stop, lease skew and admission containment keep the #4619 behavior.

## Browser evidence

`ui-report.json` binds all 32 original PNGs and the five UI modules by SHA-256. These are synthetic modern-room and legacy-chat views, before and after, at 1366 and 390 CSS pixels, light/dark, English/Traditional Chinese. The before source is `ea55be232f2d6118b1da9481dd50ae2878764d8d`. All 101 browser assertions passed; no unexpected script errors, external requests, non-fixture writes or horizontal overflow were observed. One serial Chromium instance and its fixture server were closed.

All 16 pairs were visually inspected. Delivered is plain text; no-reply is neutral with no warning tick, Retry control or spinner. On the narrow English view, the existing More control accompanies truncated neutral text; static frames do not prove expansion. English questions in Chinese frames are synthetic user content. These fixtures verify rendering, not a live model turn or a real CLI transcript.

To reproduce from the repository root, provide an installed `playwright-core` package and Chromium executable:

```sh
BASE_REF=ea55be232f2d6118b1da9481dd50ae2878764d8d \
PW_DIR=/path/to/playwright-package-root CHROME=/path/to/chromium OUT=/path/to/output \
npx tsx scripts/manual/hub-reply-guard-m3938/capture.mts
```

The recipe refuses host load above 8 or less than 8 GiB available RAM. It uses a loopback fixture with synthetic sign-in and directory records; no live Hub, Fleet, vendor, native CLI or model is contacted.

## Leader capture follow-up

The eight `busy-modern-after-*` originals add the missing queued-question / agent-busy-with-other-work state at both widths, themes and languages. All 29 browser assertions pass, all eight originals were visually inspected, and the one browser/fixture was closed. `busy-ui-report.json` binds the images and unchanged UI source hashes. Reproduce with `BUSY_CASE=1` in addition to the environment above. The production modern footer says “Waiting: Notes is busy with other work” / 「等待中：Notes 正在處理其他工作」. Legacy chat lacks that presence/reason projection and shows Sent until delivery; this slice does not manufacture an other-work status for it.

The left-aligned 18:01 status timestamp without Viewer already exists in both legacy-before-390 Chinese frames; the right-aligned question timestamp retains Viewer. The shared status renderer emits time without a sender. Phone thread gutters are 12 px before and after (`--s-3`); the shared renderer, stylesheet and tokens are byte-identical to the base. The original 32 PNGs are unchanged.

## Restored capability integration

A temporary local composition of candidate `4ed5dfe2750bfe781abdb4fb55664b3ef295fb55` with #4620 at `bbc02268f77dfd596db6573c22f69b329742054a` passed 33 tests in two files. `capability-integration.json` binds the exact sources. The real production offers and TLS handshake enabled the full set, which was then supplied to the signed-ask adapter. Removing the identity capability refused a signed payload; proofless legacy input supplied no accepted snapshot and could not create the private reply route. Every borrowed file was restored byte-identical; no negotiation code from #4620 is part of this PR.

`post-4620-control.patch` is the exact additional test, for applying after #4620 is in the base. It uses that change's production capability helper, not a copied offer list. The existing #4620 overflow suite was also run. This composition evidence is separate from exact-head CI; it is not a claim that the current base already contains #4620. Reaction acknowledgement and no-answer markers still obey their separately negotiated flags.

## Validation and limits

The acceptance comment records the final focused commands and typechecks. `controls.json` records targeted base assertion reversals and individually killed mutants with source hashes. Retained safety controls are distinguished from new behavior reversals. Counts across focused runs overlap and must not be added.

The stable-candidate rehearsal remains separate from these fixture controls. There is no same-turn joining, per-target guard redesign, new recovery storage or performance claim. Rollback is a revert of the adapter change; the existing exclusive Hub delivery and #4619 containment remain.
