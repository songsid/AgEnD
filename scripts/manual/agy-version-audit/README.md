# agy: every audit checks in-session model and effort switching

Run only a copied version in an owned isolated rig. The switch floor currently comes from retained positive captures of **1.4.7** and **1.5.9** (M-3180). It is not a claim that these commands first shipped in1.4.7. Earlier and unknown running versions keep restart fallback.

```sh
AGY_BIN=/owned/download/agy AGY_VERSION=1.5.9 bash scripts/manual/agy-version-audit/switch-rig.sh
```

This script creates a fresh scratch directory, copies the binary, and uses bubblewrap to hide the host HOME and isolate mounts, PID and network namespaces. Namespace-only loopback TLS plus fake OAuth/catalog responses are sufficient: do not copy credentials or make real model calls for this check. A short-lived scratch certificate and namespace-only hosts file are used; the host hosts file and networking are untouched. All tmux commands address the rig's private socket. Telemetry stays disabled in scratch settings. Inspect the retained `out/<version>/` frames and request paths; keep only redacted fixtures and binary hashes in the repository. Delete the owned scratch directory afterward.

Required cases on each newly audited version:

- Known one-token model ID: `/model NAME` produces a fresh `Model set to DISPLAY LABEL` response under its own `/model` exchange and the scratch settings select that label.
- `/effort LEVEL` produces a fresh `Effort set to LEVEL`; the model variant changes to that level where offered.
- Unknown model or unsupported effort: an explicit refusal, not a false success.
- With AgEnD's own statusline enabled, the same response rows still prove the change; never use its footer as model proof.
- Repeat a target and retain an old success: only a fresh response counts. Quoted/fenced response text must not count.
- An older/unknown running binary, busy pane or unverified result must send no unsupported command or take the restart fallback. A replaced running executable is unknown.
- Use the production daemon switch route in the rig once the shared switch seam is composed: idle-only gate, version gate, raw-paste serialization and reported verdict. Fleet persistence/restart/lifecycle fences are covered by focused tests.

A model spelling or response-layout change is a detector change and needs fixtures, parser negatives and a conservative fallback. Do not lower the version floor merely because `/model` appears in help. A slash argument may be interpreted differently by an older CLI.

## 1.5.32 → 1.6.0 (M-4782, 2026-12-18)

The binaries were the daily watch's 1.5.32 (sha256 `810cd923…`) and 1.6.0 (sha256 `46f8a7a8ecf450c1beab8af0efc0de1093f910f87eb057f650952a74ded674df`, byte-identical to the host's, which had already updated). The precheck said MAJOR (hard=3). On the host, read-only first: no misreads; a real "Individual quota reached" was matched and announced.

- **Rig:** `m4782-rig.sh` (this folder; the switch rig's bubblewrap sandbox, `DAEMON_PROOF=1`), two coordinator slots on rig-slot. Part A, fake OAuth and catalog over loopback TLS: start, `/model` known and unknown, `/effort`, a launch with a `--model` the catalog does not list, and a `--model` launch while the catalog request fails, with AgEnD's real startup scan (`m4782-scan.mts`) on the last two. Part B, the gateway mode (`AGY_LLM_GATEWAY_URL`, OpenAI wire) against a loopback stub: a reply, a busy turn, quota-shaped errors and a 429. The first slot's stub never closed its stream and read agy's own `<USER_SETTINGS_CHANGE>` notice as the prompt; the second slot's stub does both right. A tool approval was not reached in either (the busy turn outlasted the wait); approval strings have the same counts as 1.5.32, whose approvals M-4646 captured.
- **Read alike:** every capture classifies identically on both versions under the production readers.
- **Not a dialog:** an unknown `/model` is an inline refusal ("Invalid model … (available: …)"); an unknown `--model`, and any `--model` while the catalog fails, warn and fall back. The startup scan sent no keys and reached ready.
- **Fixed (both versions):** a working agy with a `└ Tip: …` row or queued-message rows (`▸ … (alt+m to send immediately)`) between its working row and the input box read as idle. The busy reader takes those rows now.
- **Held, never answered:** 1.6.0's "Failed to resolve model selection %q." / "Press Enter to retry or Esc to close." (not reached in the rig; read narrowly, as M-3933's retry prompt): deliveries held, Needs you names the model with Retry (Enter) and Close (Esc) for a person.
- **The precheck's other flags:** "quota reached" 2→3 is 1.6.0's bundled changelog line; "Return to submit a field" is a model-facing tool description; "press Enter to continue" has a new neighbour only.
- **Fixtures:** `tests/fixtures/agy-1.6.0-m4782/` (real captures and synthetic positives on a real screen), held by `tests/agy-1.6.0-audit-m4782.test.ts`. 1.6.0 is marked audited after the merge.
