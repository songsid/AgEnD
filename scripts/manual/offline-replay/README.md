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

## Reviewed pilot captures

The six files under `fixtures/{muse,codex}` include original panes, timing in milliseconds relative to each step, pinned hashes and recorded backend decisions. The two previous-build runs have separate temporary homes. Reclassify each file into a fresh scratch directory and compare it with its stored decisions before comparing versions. From the repository root with dependencies available, use the following commands. They run no CLI or tmux process.

```sh
set -eu
P=scripts/manual/offline-replay
scratch=$(mktemp -d)
export HOME="$scratch" AGEND_HOME="$scratch"
for cli in muse codex; do
  for run in previous repeat candidate; do
    source="$P/fixtures/$cli/$run.json"
    dest="$scratch/$cli-$run.json"
    node --import tsx "$P/classify.mts" "$source" > "$dest"
    python3 -c 'import sys,json; sys.exit(json.load(open(sys.argv[1])) != json.load(open(sys.argv[2])))' "$source" "$dest"
  done
  python3 -B "$P/compare.py" "$scratch/$cli-previous.json" "$scratch/$cli-repeat.json" > "$scratch/$cli-control.json" || test "$?" = 1
  python3 -B "$P/compare.py" "$scratch/$cli-previous.json" "$scratch/$cli-candidate.json" "$scratch/$cli-repeat.json" > "$scratch/$cli-report.json" || test "$?" = 2
done
(cd "$P" && python3 -B -m unittest)
echo "$scratch"
```

The optional third file is a **manually reviewed** repeat of the previous build. Inspect the strict two-file control report first. The third file permits an exact alternate sequence for an entire step including all its backend decisions. The step order must agree. The report lists those matches under `reviewedVariants`. Do not pass an unreviewed run as a control. Neither mode changes recorder admission.

| Journey | Muse 1.4.28-R10562.1 → 1.5.0-R11039.1 | Codex 0.177.4 → 0.178.0 |
| --- | --- | --- |
| Start 120 | matched | changed, startup paints |
| Resume 120 | changed, extra blank during restore | changed, startup and work paints |
| Low effort 120 | matched | changed, work paints |
| Invalid effort (Muse) or high effort (Codex) 120 | matched | changed, work paints |
| Permission 120 and 80 | changed, pre-review tool activity | changed, startup or draft |
| Quota 120 | incomplete, partial footer | incomplete, tip before composer |
| Quota 80 | matched using reviewed repeat | changed, draft and working |
| Retry 120 | matched | changed, expanded 429 guidance |

Both candidates stopped before typing at the unfamiliar 120-column quota launch. Both reached quota errors at 80 columns. All 16 completed candidate journeys preserved the final recorded backend decisions. Only Codex retry exhaustion changed the normalized final pane. It adds advice to try later and check provider limits. The detector still reports rate_limit and nudge_continue. The Muse retry window shows backoff only. Neither simulation proves live recovery.

### Review limits

The captures contain 357 Muse frames and 236 Codex frames. Comparing the same file to itself produces zero changes. Independent runs of the previous build produced **3/9 Muse and 9/9 Codex** strict differences, chiefly short-lived paints, rotating tips and retry timing. Reviewers found no new flow in these controls. The comparison remains advisory. A full-step match against a reviewed variant reduces some noise but cannot guarantee a quiet independent run. Of 11 changed candidate journeys, 10 have only intermediate differences. Inspect them before attributing a change to a release. For example, a bare Muse Thinking paint can still classify idle. Sampling every 75 ms can miss shorter transitions. Neither transient idle nor a proposed key authorizes input.

The first Codex calibration exited before reaching a composer with its default background server. The two comparable builds both use --no-daemon. A separate run would be needed to assess the default server. A changed or incomplete result requires human review. These files do not authorize another CLI family or any audit status change.

## Optional redraw notes (Python 3.10+)

Keep the strict two-file comparison. For a second view, run
`python3 -B redraws.py PREVIOUS.json OTHER.json` on classified files. The
exit codes have the same meaning. Each case retains its strict status.
Reviewed differences appear under notes with both sides of the edit.
Unrecognized differences stay under changes. Incomplete cases remain
incomplete. This view does not participate in input admission.

The advisory view aligns first. Four digest-pinned pilot fixtures define
the exact pairs of whole steps that were reviewed, including terminal
profile, normalized text, order and detector decisions. A differing paint
must occur once and be replaced within the same step in less than 100 ms.
The only separate exception is the reviewed pair of complete Codex restore
sequences with two rotating tips. A third tip still alerts. Changing the
reference files requires explicit review. No new run teaches the filter.

For an independent check, use the same isolation and grant procedure with
`control-muse` or `control-codex`. Each runs only the previous binary twice
in fresh homes. Classify both previous.json and repeat.json, then compare
those fresh files to each other in both views. Count incomplete cases
separately. Keep new data out of the frozen rules.
