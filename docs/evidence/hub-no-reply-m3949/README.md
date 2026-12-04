# Hub no-reply receipt and recovery fix

Baseline: `ce1ecddd7575d81764b2667db9eb65aac4f34a24` (beta.32).

A newly shared agent's first unanswered question exposed two independent defects:

1. The representative emitted `failed` with `reasonCode: "finished-without-answer"`. The strict receipt schema accepted only the generic protocol-error enum, so both real wire encoders refused it. The client masked that local encoding error as authorization unavailable. The ordered receipt tail then stopped at that row, while final answers used a separate exchange and could still arrive. Sharing did not revoke the link: it exposed the first receipt carrying this value.
2. An ordinary channel reply could finish before pane confirmation armed the Hub reply guard. Generic pre-arm evidence was imported into the new Hub obligation, or its outstanding token settled after the arm, despite having no exact Hub message/correlation proof. This could suppress its recovery opportunity.

The receipt schema now accepts this informational literal only for `failed`. The global authorization, revocation and error enums stay closed. The optional, mutually negotiated `receipt-no-reply-v1` capability controls the wire reason. Older peers get the existing plain failed receipt; stored receipt history is projected to that peer's known reason set. One helper decorates live and reconnect sends from the representative's existing durable outcome; the journal format is unchanged. Local invalid outbound frames get a fixed protocol diagnostic instead of an authorization error.

Hub obligations ignore generic pre-arm tool evidence and pre-arm token settlements. Busy evidence and the existing exact pre-arm Hub ACK record remain. Ordinary person/web turns keep their existing carry behavior. Exclusivity, request-context, grant, lease, owner, generation and currentness checks are unchanged.

## Validation

- 203 tests passed across eight named files with `--maxWorkers=2`; one additional real HTTP asker-projection test passed. These counts are disjoint. A later strengthening of the old-decoder assertion passed its 12-test codec file again (overlapping count; production bytes unchanged).
- The mounted member composition uses real private TLS/WSS: publish one agent, answer once, publish a second agent mid-session, end its question without an answer, then deliver and answer a later question on the original connection. New-Hub and old-Hub cases both pass without a new handshake.
- The first CI run also exposed a welcome-encoder width regression in a minimal member without Fleet updates. The unchanged company-join reconstruction test and a new production-welcome control both failed by assertion at `074f4983`. The encoder now recognizes the mutually negotiated receipt capability as a modern-reader marker beside the existing Fleet-update marker. The strict parser and per-peer welcome bounds are unchanged. Four relevant files pass 50 tests after the final explicit modern/legacy width controls (overlapping earlier counts); restoring the old encoder guard is caught by assertion as a seventh isolated mutant.
- Both wire encoders, exact ACKs, failed-only literal, closed authorization/revoke/error enums, old-peer stored receipt history, legacy hello fallback, reconnect decoration and invalid-frame diagnostics are covered.
- A controlled existing guard waits 60 seconds of steady idle, sends one pane reminder naming the exact cid, then emits one captured end after recovery finishes unanswered. Early ordinary replies cannot satisfy it; exact early Hub ACKs still can. Peer reports, reactions and other-channel tools cannot settle an armed Hub obligation. Old Hub ACKs cannot settle a newer Hub or person obligation.
- Baseline assertion reversals: one wire-tail control, two pre-arm timing controls, and the later full recovery-timing control. The last is related to the timing pair, not a separate product defect. Retained safety cases are not counted as reversals.
- Six isolated mutants were killed by their intended assertion controls; candidate source bytes were restored after each. See `controls.json` for the cases and bound source hashes.
- The project-native compiler checks source plus the selected tests with `GOMAXPROCS=2`; exit 0. Full test suites and exact-head checks remain with CI.

## Limits and rollback

No Hub lifecycle, new timer, retry system, same-turn joining, authority cache or UI redesign is added. The observed minute-long busy delivery wait is the existing normal delivery gate, separate from the reply guard's idle confirmation. Backend capability, healthy MCP and the existing reply-guard setting still govern automatic recovery.

The isolated stable-candidate rehearsal is a separate acceptance step; local tests are not presented as its verdict. A malformed future receipt can still stop the ordered tail, but now has an explicit protocol diagnostic. This fix removes the known invalid receipt rather than changing receipt ordering or silently skipping evidence.

Rollback: revert this PR. There is no migration or new persisted journal field; the capability is optional and generic failed receipts remain compatible.
