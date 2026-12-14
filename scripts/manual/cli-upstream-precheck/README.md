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

The verdict is the last line: `PRECHECK: MAJOR`, `PRECHECK: MINOR` or `PRECHECK: NONE`. The lines just above it, `REASON: …`, say why. Copy both into the report as they are; do not re-judge them.

The sections above them hold the evidence:

| section | means |
|---|---|
| `literals in the old artifact: N of M` | how many of the backend's detector literals the old release contains (the rest are AgEnD's own words, or text this CLI never had) |
| `MISSING` | in the old release, not in the new: **a detector would stop matching** → MAJOR |
| `COUNT CHANGED` | still present, a different number of times: usually prose churn → MINOR |
| `APPEARED` | absent before, present now → MINOR |
| `NEW PROMPT-LIKE STRINGS near a known detector literal` | a new "Do you want…?", "Press … to", "Yes, and…", "Allow …?", "(y/n)", retry or rate-limit string within 600 bytes of a detector literal: a new or changed dialog on that surface → MAJOR |
| `NEW PROMPT-LIKE STRINGS elsewhere` | the same kind of string, away from every detector literal → MINOR |
| `INCOMPLETE (old/new): …` | a part that could not be read in full → MAJOR |

The last two lines are fixed in format, for the schedule to parse:

```
BASIS: hard=<int>; hinted=<int>
PRECHECK: MAJOR|MINOR|NONE
```

`hard` counts what nothing explains: missing literals, an incomplete scan, no coverage, new prompts near a literal with no hint (and a run that failed: `hard=1`). `hinted` counts new prompts near a literal that carry a hint. `BASIS-DETAIL:` just above says which. The verdict itself never changes with the hints.

### The daily flow (what the schedule does with them)

| last lines | what happens |
|---|---|
| `PRECHECK: MAJOR`, `hard>0` | full ffb8104e live audit, and the user is @-mentioned |
| `PRECHECK: MAJOR`, `hard=0` | haiku hands the report's printed bytes (the hinted strings and the literals near them) to an auditor for a quick look: a false alarm is marked audited with no @-mention; anything else becomes the full audit |
| `PRECHECK: MINOR` or `NONE` | marked audited (`check-cli-versions.sh --mark-audited <cli> <version>`), the report kept as the record |

**A new string order is only a hint (#1636).** A native binary keeps its strings side by side with no separator, so two neighbours may be read as one string (kiro-cli 2.29.0: `rate limit reached:Please try a shorter message.`). When a later release only stores them in another order, one half looks new and the glued pair looks gone, though no byte of either changed. A new string that is the head or the tail of such a gone old string, cut at a string boundary, whose other half is still somewhere in the new artifact, carries the hint `the old release had it glued to "…", which the new one still has elsewhere (only the string order changed?)`. It is still a new prompt — MAJOR beside a detector literal, counted as `hinted`: the same bytes fit a prompt that lost its warning sentence, or one that moved next to a detector, so only the auditor can tell.

A new prompt-like string may carry a `hint:` for the auditor — `has markdown ** (embedded docs?)`, or `the old release has "…"… (only a neighbouring string changed?)` when it begins like an old one. A hint never changes the verdict: neither can be proven from the bytes, so such a string beside a detector literal is still MAJOR, and the auditor decides.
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

  Nothing else is cut or excused: `connect to OpenAI?` → `connect to GitHub?` beside a detector literal is MAJOR; so is a string in markdown `**bold**`, or an old prompt beside a different neighbour in a native binary (hinted, not excused).
- **Known false alarms (MAJOR on purpose, for the auditor to dismiss):** a short detector literal found inside the new string itself (`r retry` in "…or retry…"); an old string whose neighbour in a native binary changed with no boundary between them (`…usage response` + `process…`); text the binary embeds for the model or as docs; the first bullet of a bundled release-note list, which has no complete bullet line above it; a note whose line above holds a quote, backslash or control character. Each is printed with its bytes' place and nearby literals, so dismissing one takes a minute.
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
