# Upstream CLI precheck

The first, mechanical step of the daily upstream-CLI watch (decision ffb8104e).
1. `~/.agend/scripts/check-cli-versions.sh` reports a backend CLI whose newest upstream release has not been audited.
2. This precheck compares that release with the last audited one: the text AgEnD's detectors match on, statically.
3. Its last line is the verdict, and the line before it the `BASIS` (see "The daily flow" below for what each leads to).

It never runs a CLI, never starts tmux and never touches the network.
- Archives are read in memory, member by member; nothing is extracted, and nothing is written.
- `precheck.py` imports only standard-library modules that read files and parse text. `tests/cli-upstream-precheck.test.ts` holds the exact import list.

## What haiku runs

For backend `<cli>` (one of `claude`, `codex`, `opencode`, `opencode2`, `muse`, `kiro-cli`, `grok`, `agy`), with `<old>` the last audited version and `<new>` the upstream one:

```sh
S=<a fresh scratch dir>
~/.agend/scripts/check-cli-versions.sh --download <cli> <old> "$S/old"
~/.agend/scripts/check-cli-versions.sh --download <cli> <new> "$S/new"
python3 -I scripts/manual/cli-upstream-precheck/precheck.py <cli> "$S/old" "$S/new" > "$S/precheck.txt"
tail -n 20 "$S/precheck.txt"
```

Run it from the AgEnD repo root.
- **Inputs:** either one may be a native binary, an npm `.tgz`, a `.tar.gz`, a `.zip`, a gzip file, or a directory holding any of these.
  - Every format `--download` produces is covered: claude, grok and muse as a binary; codex, opencode and opencode2 as an npm tgz; kiro-cli and agy as a `.tar.gz`.
- **OpenCode channels:** `opencode` watches `opencode-ai` and `opencode2` watches `@opencode/cli`. Download the platform archives (`opencode-linux-x64` and `@opencode/cli-linux-x64`) through the corresponding watch key. They share the OpenCode detectors. Keep the two audited versions separate and start a new channel with a full audit before comparing releases within it.
- **No old version:** when `--download` cannot fetch the old one, use the host install instead, e.g. `~/.local/bin/agy`. For agy, `--download` fetches only the latest version or one whose download URL it recorded when that version was the latest; any other version is refused (exit 2) and nothing is fetched.
- **Run time:** about 1 to 3 minutes per pair; a package of several hundred MB takes longest.

## Reading the output

The verdict is the last line: `PRECHECK: MAJOR`, `PRECHECK: LOOK` or `PRECHECK: NONE`. The lines just above it, `REASON: …`, say why. Copy both into the report as they are; do not re-judge them.

The sections above them hold the evidence:

| section | means |
|---|---|
| `literals in the old artifact: N of M` | how many of the backend's detector literals the old release contains (the rest are AgEnD's own words, or text this CLI never had) |
| `MISSING` | in the old release, not in the new (its count dropped to 0): **a detector would stop matching** → MAJOR |
| `COUNT CHANGED` | still present, a different number of times: usually prose churn → LOOK |
| `APPEARED` | absent before, present now → LOOK |
| `NEW DIALOG-SHAPED STRINGS` | a question, option or key hint ("Do you want…?", "Allow …?", "Yes, …", "No, …", "1. Yes", "… (y/n)", "Press … to", "Enter to confirm", "Esc to …", "↑/↓ to choose", "Resume …?") that the old release holds **nowhere** as a whole string: a new or changed dialog, wherever it sits → MAJOR |
| `VARIANTS OF A DETECTOR LITERAL` | a string with all the words of a detector literal (three words or more, on a dialog, approval, trust, onboarding or resume surface) in order, with words added, that the old release has nowhere: the CLI reworded text a matcher reads, even when an old copy keeps the literal's count above 0 → MAJOR |
| `NEW PROMPT-LIKE STRINGS to look at` | the rest: an old whole string beside a new neighbour, prompt-like text that is no dialog (retry, rate-limit, resume wording), or dialog text a detector literal already matches → LOOK |
| `INCOMPLETE (old/new): …` | a part that could not be read in full → MAJOR |

The last two lines are fixed in format, for the schedule to parse:

```
BASIS: hard=<int>; hinted=<int>
PRECHECK: MAJOR|LOOK|NONE
```

`hard` counts what makes the verdict MAJOR: missing literals, an incomplete scan, no coverage, new dialog-shaped strings and literal variants (and a run that failed: `hard=1`). `hinted` counts the LOOK hits that sit within 600 bytes of a detector literal, where a quick look starts. `BASIS-DETAIL:` just above says which. MAJOR always has `hard>0`.

### The daily flow (what the schedule does with them)

| last lines | what happens |
|---|---|
| `PRECHECK: MAJOR` | full ffb8104e live audit, and the user is @-mentioned |
| `PRECHECK: LOOK`, `hinted>0` | haiku hands the report's printed bytes (the hits near a literal, their hints and the literals near them) to an auditor for a quick look: a false alarm is marked audited with no @-mention; anything else becomes the full audit |
| `PRECHECK: LOOK`, `hinted=0`, or `NONE` | marked audited (`check-cli-versions.sh --mark-audited <cli> <version>`), the report kept as the record |

**Claude Code, whatever the verdict:** before the release goes into `AUDITED_CLI_VERSIONS`, run the restricted-room check on it ("Adding a version" in `docs/evidence/classic-cli-guard-m3339/README.md`). This precheck can't see that behaviour.

**Why MAJOR is narrow (M-4652).** On 2026-12-16 all five CLIs came out MAJOR, mostly from a new neighbour of an old string or a count change. MAJOR now needs evidence that a detector would miss something: a literal gone, a dialog-shaped string the old release has nowhere (set-based: where it sits does not matter, so a new flow far from every literal is caught too), or a reworded literal (kiro-cli 3.11.0: "Enter your work email or start URL" replaced the "Enter Start URL" prompt while an old copy of that text stayed in the binary). "Nowhere as a whole string" means: no head of it that ends a string in the old release, where a string ends at a control character, a quote or backslash, an upper-case letter right after sentence punctuation or a lower-case word, or a glued identifier (`tengu_…`). A head also counts as a whole old string when the hit itself shows a join right after it (punctuation run into the next character, as in `back.Couldn`, or a lower-case word into an upper-case letter, as in `retryThis`); the neighbour after that join is then judged on its own. A hit whose every byte is in the old release is not new either. Anything else is LOOK, printed with its bytes and hints. The backtest on every pair from 2026-12-09 to 2026-12-16 is in `backtest-m4652.md`.

**Known residual.** A dialog that only lost its tail ("Yes, I trust this folder and its hooks" → "Yes, I trust this folder") is LOOK: every byte of it is in the old release, and a native pool cannot show whether the tail was a separate string. It is printed beside the literals near it (`hinted`), so the quick look sees it. On a trust or approval dialog, an auditor who sees a dropped clause treats the release as a full audit.

**A new string order is only a hint (#1636).** A native binary keeps its strings side by side with no separator, so two neighbours may be read as one string (kiro-cli 2.29.0: `rate limit reached:Please try a shorter message.`). When a later release only stores them in another order, one half looks new and the glued pair looks gone, though no byte of either changed. A new string that is the head or the tail of such a gone old string, cut at a string boundary, whose other half is still somewhere in the new artifact, carries the hint `the old release had it glued to "…", which the new one still has elsewhere (only the string order changed?)`. It is LOOK, counted as `hinted` beside a detector literal: the same bytes fit a prompt that lost its warning sentence, or one that moved next to a detector, so the auditor's quick look decides (before M-4652 it was MAJOR).

A new prompt-like string may carry a `hint:` for the auditor — `has markdown ** (embedded docs?)`, or `the old release has "…"… (only a neighbouring string changed?)` when it begins like an old one. A hint never changes the verdict: a dialog-shaped string the old release has nowhere is MAJOR with or without one.
| `PROMPT-LIKE STRINGS gone` | for the auditor; not part of the verdict |

Each literal line shows `[surface] old -> new "text" (file:line declaration)`.
- **Surfaces:** dialog, approval, trust, onboarding, resume, error, idle-busy, input-box, exit, other.
- **Where to look:** the file and declaration are where AgEnD matches that text. The line is where it was when the manifest was last built.

A MAJOR verdict also comes from:
- **Too little text found:** fewer than 3 of the backend's literals in the old release. The check cannot see the CLI's text, perhaps because it is compressed or encoded.
- **An incomplete scan:** a directory that cannot be listed; a file that cannot be opened; a file or archive member over 1 GiB; a gzip file that is truncated, broken, has a bad CRC or length in any member, has data after its last member, or expands past 1 GiB across all its members (it is expanded with that bound, never in full first); a zip (by its `PK 03 04` magic) that is broken; a tar (by its `ustar` magic, also inside a gzip) with a bad header anywhere — a header tar readers stop at silently is caught by the data left after it. A broken archive is never read as raw bytes instead. The run exits 4.
- **A failed run:** a path that does not exist, an unknown backend, a manifest that cannot be read. The verdict line is still printed, after `REASON: the precheck could not run`, and the run exits non-zero.

Links inside a directory or archive are listed as notes and not followed.

## Limits

- **Compressed or encoded text** inside a native binary is not decoded. Gzip files and archive members are. A CLI whose text is hidden this way shows up as the coverage MAJOR above, never as a silent NONE.
- **Text forms counted:** each literal as UTF-8, as UTF-16LE (some JS engines store strings that way) and in its JSON-escaped form (minified bundles).
- **Prompt-like strings** are found in UTF-8 and in UTF-16LE text (including non-ASCII characters between ASCII ones), each placed by its real byte span. They are compared whole; only three differences are not compared, each proven by the bytes:
  - minified names inside `${…}` (renamed by every build);
  - a Bun/JSC string table's next-entry length byte when it is printable (the bytes after it are `00 00 80`);
  - a sentence on a bundled release-note bullet (M-4125: claude 2.1.335's notes). Two complete bullet lines, in the same 400 decoded characters before the sentence, in UTF-8 and in UTF-16LE alike. Each line starts after an actual line ending: a newline, a CRLF (one ending), or the newline escapes a minified string holds. The first line is `- [Surface] Fixed` (or Added, Improved, …) and holds no quote, backslash or control character; the second is the same shape and holds the sentence, with no quote, backslash or control character between its bullet and the sentence. A NUL or any other control character is no line ending, so a release note followed by a NUL and a separate runtime bullet is still a prompt. A bullet in the middle of a runtime line, or a lone bullet with no bullet above it, is still a prompt too. The known residual: a runtime line in the same shape placed directly under a complete bullet line, with a real line ending between them, is excluded, which bytes alone cannot tell apart from a note.

  Nothing else is cut or excused: `connect to OpenAI?` → `connect to GitHub?` is MAJOR; so is a dialog-shaped string in markdown `**bold**`. An old whole prompt beside a different neighbour in a native binary is LOOK (listed, with its hint).
- **Known false alarms (MAJOR on purpose, for the auditor to dismiss):** a dialog-shaped string whose neighbour in a native binary changed with no string end between them that the bytes show (`…Claude Code` + `Hint…`: an upper-case word glued to an upper-case word; `press Enter to install` + `procmem…`: a lower-case word glued to a lower-case word, which the bytes cannot tell from a changed word); a dialog-shaped sentence the binary embeds for the model or as docs; the first bullet of a bundled release-note list, which has no complete bullet line above it; a note whose line above holds a quote, backslash or control character. Each is printed with its bytes' place, nearby literals and hints, so dismissing one takes a minute.
- **What this does not cover:** file formats AgEnD reads (session journals, rollouts, databases), and behaviour (when a dialog appears, what a key does). The live audit covers those; this is only a gate for it.

## The manifest

`manifest.json` lists every detector literal per backend, generated from `src/` with the TypeScript parser.
- **What it reads:** `sources.json` names the files and declarations.
- **What it keeps:** string literals, template parts, and the literal text runs of regexes. Every string inside a `RegExp(…)` argument (concatenated, templated or `String.raw`) and every string with regex syntax is read as a regex; required whitespace (`\s+`, `[ \t]+`) is a space. Machine codes (`UNAUTHENTICATED`, `invalid_api_key`, `ExpiredTokenException`) are kept on their own.
- **What it leaves out:**
  - the fields of a dialog/error entry that hold AgEnD's own words (`description`, `message`, …), and the `name`/`key`/`description` arguments of the file's own helpers (`claudeConfirmDialogEntries(pattern, "Claude workspace trust dialog", …)`);
  - the arguments of `t()`, logger calls and Error constructors;
  - the declarations `sources.json` excludes (command builders, config writers, CLI help parsers).
- **What it marks** (`sources.json`, per top-level declaration: a release or place for all of its text, or a map from exact texts to one):
  - `retired`: text upstream removed after the release named. AgEnD keeps the detector for hosts still on an older release, and the precheck lists the text under `RETIRED UPSTREAM`, not as a finding. kiro-cli 3.6.0 deleted its dead Classic (v1) harness; the 15 texts that went with it are retired after 3.5.0 (M-3752).
  - `embedded`: text the CLI keeps where this stdlib-only precheck cannot read. kiro-cli carries its TUI (`tui.js`) and its engine as zstd frames inside the binary, and Python's standard library before 3.14 has no zstd. The precheck never takes a third-party decoder, because it parses untrusted downloads. A marked text whose plain copy goes is listed under `EMBEDDED ONLY`, not judged, and every kiro-cli run prints a note that the frames were not read, so the blind spot shows in every report.

When a detector changes in `src/`, rebuild it:

```sh
npx tsx scripts/manual/cli-upstream-precheck/build-manifest.ts           # rewrites manifest.json
npx tsx scripts/manual/cli-upstream-precheck/build-manifest.ts --check   # exit 1 when it is stale
```

`tests/cli-upstream-precheck.test.ts` fails when `manifest.json` no longer matches the source, so a detector literal cannot be added or changed without the manifest. A new detector file or declaration has to be added to `sources.json`; the test fails when a declaration `sources.json` names does not exist. It also removes one real detector literal from a real backend's text and expects MAJOR, with the committed manifest. Line numbers are not compared; they move with any edit above them.

### Maintaining compatibility rules (#5461)

A MAJOR result starts an investigation. Only add a Claude Code rule after
confirming serious impact and verifying the fix. Review the change alongside
`src/cli-audited.ts` and name the affected range and fix in the release notes.

Edit `agend.forcedUpdates` in the root package.json of the fixing release.
Schema 1 uses two arrays, empty when there are no rules.

* `claudeSerious` rows contain `from` and `until` for Claude Code and `minAgend` for the fix.
* `codexMinimum` rows contain `from` and `until` for AgEnD and `minCodex` for the oldest supported Codex. The audited Codex must meet that floor.

Use exact SemVer strings without a v prefix or build suffix (80 characters
maximum). Include the lower bound and exclude the upper one. Keep each array
sorted, with no overlaps and at most 256 rows. Missing or invalid metadata
disables both rules for that check.

Each tag publishes its own policy in the registry version document selected by
`dist-tags[tag]`. The fleet reads both fields together with
`npm view @songsid/agend@<tag> version agend --json`. Check that output for
each channel after publishing. A stable notice on an alpha install cannot
supply its rules.

### Preview a test table

From the checkout, run

```sh
agend update --forced-check scripts/manual/cli-upstream-precheck/forced-check.json
```

The sample simulates a stable target with fictional compatibility rules.
Use a copy to try different ranges. Set `version` to the release that would
carry the fix and put the table in `agend.forcedUpdates`, as in the npm
response above. The target must be stable or on the installed channel.

The command uses the installed AgEnD, Claude Code and Codex versions. It
checks rule eligibility even with automatic updates off or a version pinned.
It skips scheduling, installation and notifications. When AgEnD would
update first, the new release determines the audited Codex version, so the
preview defers that check. A missing or invalid file exits with an error.
