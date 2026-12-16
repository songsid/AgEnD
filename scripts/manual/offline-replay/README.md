# Offline terminal replay pilot

Use this alongside the upstream string scan. A fixed journey can reveal a new menu without any detector recognizing it. The pilot covers only Muse and Codex. It never changes the audited ledger or learns new trusted screens automatically.

## Isolation and inputs

Stage the four Linux x86-64 binaries listed in `record.py` outside the checkout in a dedicated scratch directory, under `bin/<cli>-<version>`. For Codex use the native executable from the matching linux-x64 package. Do not put other files in bin. The recorder checks hashes before execution. It requires a non-root disposable container, no external interfaces, an empty output directory, a private tmux socket and temporary homes. No real account, login, host Fleet, user configuration or host tmux is involved.

Use the normal serialized audit queue. Obtain a separate grant for each invocation, including calibration. From the repository root run `scripts/manual/offline-replay/run.sh MODE ABSOLUTE_SCRATCH_DIRECTORY APPROVED_COMMIT` inside the rig lock. The wrapper pins the image and limits CPU, memory, processes and wall time. It creates a new directory per mode and refuses to reuse one. Verify the exit status, UTC timestamps and zero remaining containers. On failure keep the partial results and diagnose before requesting another run. Do not run record.py directly.

* `calibrate` passively observes the previous versions at both widths. `calibrate-codex` covers Codex alone. Neither sends keys. Review the entire launch sequence before changing either adapter's allowlist.
* `muse` and `codex` each capture the previous build, an independent same-build repeat and the candidate. The files are previous.json, repeat.json and candidate.json. Each journey starts with a fresh home. Only resume reuses a session. A successful process exit means the recorder finished. Inspect coverage separately.

A journey can paste only its fixed probe into a reviewed, stable empty composer. Another exact check must see only the expected draft before Enter. Unexpected startup, a changed draft or a capture gap blocks further input. Permission requests are observed and abandoned. There is no menu selection or key path from the backend classifier to the recorder. Terminal sampling cannot exclude a change in the interval between the last check and delivery, which is why the isolated workspace and inert provider are mandatory.

## Offline review

Run the following in the repository with HOME and AGEND_HOME set to scratch directories and the repository dependencies available. Set RUN to the absolute directory for one family. Redirect reports to fresh files outside the fixture tree.

```sh
P=scripts/manual/offline-replay
for name in previous repeat candidate; do
  node --import tsx "$P/classify.mts" "$RUN/$name.json" > "$RUN/$name.classified.json" || exit 3
done
python3 -B "$P/compare.py" "$RUN/previous.classified.json" "$RUN/repeat.classified.json"
python3 -B "$P/compare.py" "$RUN/previous.classified.json" "$RUN/candidate.classified.json"
(cd "$P" && python3 -B -m unittest)
```

Compare exits 0 for matched, 1 for changed and 2 for incomplete coverage. Review changes even when coverage is incomplete. Each edit shows previous and candidate steps, normalized screens and backend decisions. Original panels and observation times remain in the capture files. A different option, a transient insertion or a changed backend action matters even when the last pane appears unchanged. Investigate same-build differences before attributing a change to a release. Never replace reviewed data on the strength of an automated result.

## Interpretation

The loopback providers simulate model replies, a request for permission, quota exhaustion and retry. No external entitlement, sign-in, managed policy or reset is verified. Codex runs with its own terminal-bound server via --no-daemon. This does not cover the shared background server. Codex effort is a launch setting checked against the mock request. Muse uses an in-session command with a negative control. The mock's scratch request bodies are discarded with the container. Keep only reviewed, sanitized panes and the comparison evidence.
