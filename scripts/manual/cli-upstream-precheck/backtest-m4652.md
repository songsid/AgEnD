# M-4652 backtest: old vs new precheck verdicts

Every pair the daily watch prechecked from 2026-12-09 to 2026-12-16 that still had both releases on disk, run again with the
recalibrated `precheck.py` and today's `manifest.json`. "Old verdict" is what the watch reported that day (its own
manifest). The new runs used the manifest as it was before the 12-16 audits' fixes merged (#5383–#5386), so they see each release as the watch did. "Audit found" is what the audit that followed changed in AgEnD: REAL means a detector or code change, or a new
screen on AgEnD's path; noise means no change. The last column counts what the new run found: missing literals / new
dialog-shaped strings / reworded literal variants / LOOK hits within 600 bytes of a literal.

| pair | audit found | old verdict | new verdict | missing / new dialogs / variants / LOOK near a literal |
|---|---|---|---|---|
| claude-2.1.339-2.1.340 | REAL: mv under accept-edits asks; Bash option-2 rule (#5018) | MAJOR | **MAJOR** | 0 / 5 / 0 / 7 |
| claude-2.1.340-2.1.341 | REAL: lower-case dialog hints; cold-resume, trust, sign-in (#5086) | MAJOR | **MAJOR** | 0 / 2 / 0 / 5 |
| claude-2.1.341-2.1.345 | unknown: never audited alone | MAJOR | **MAJOR** | 1 / 3 / 0 / 12 |
| claude-2.1.341-2.1.346 | noise: no detector change (#5186) | MAJOR | **MAJOR** | 1 / 3 / 0 / 15 |
| claude-2.1.346-2.1.347 | REAL*: auto-mode nudge footer (#5367; text already in 2.1.346) | MAJOR | **MAJOR** | 1 / 0 / 1 / 13 |
| claude-2.1.347-2.1.348 | REAL?: "Change effort level" title gone (M-4644, open) | MAJOR | **MAJOR** | 1 / 2 / 0 / 2 |
| codex-0.174.0-0.175.0 | REAL: approvals reviewer pin; update picker layout (#5019) | MAJOR | **MAJOR** | 0 / 1 / 0 / 1 |
| codex-0.175.0-0.177.1 | noise: false positives (#5143) | MAJOR | **MAJOR** | 1 / 2 / 0 / 5 |
| codex-0.177.1-0.177.3 | noise: log-only diagnostic (#5189) | MAJOR | **LOOK** | 0 / 0 / 0 / 1 |
| codex-0.177.3-0.177.4 | noise: neighbour hints only (#5232) | MAJOR | **LOOK** | 0 / 0 / 0 / 2 |
| codex-0.177.4-0.178.0 | pending: release-notes literals gone (M-4645, open) | MAJOR | **MAJOR** | 4 / 0 / 0 / 5 |
| kiro-cli-3.9.0-3.10.0 | noise: (#5016) | MINOR | **LOOK** | 0 / 0 / 0 / 0 |
| kiro-cli-3.10.0-3.10.1 | noise: (#5102) | NONE | **NONE** | 0 / 0 / 0 / 0 |
| kiro-cli-3.10.1-3.10.2 | noise: (#5143) | NONE | **NONE** | 0 / 0 / 0 / 0 |
| kiro-cli-3.10.2-3.10.3 | noise?: marked audited, no basis | NONE | **NONE** | 0 / 0 / 0 / 0 |
| kiro-cli-3.10.3-3.11.0 | REAL (must-catch): org field "Enter your work email or start URL" (M-4647) | MAJOR | **MAJOR** | 0 / 1 / 1 / 0 |
| agy-1.5.26-1.5.27 | noise: (#5016) | MINOR | **LOOK** | 0 / 0 / 0 / 0 |
| agy-1.5.27-1.5.28 | noise: (#5102) | MAJOR | **MAJOR** | 1 / 1 / 0 / 1 |
| agy-1.5.28-1.5.29 | noise: false positives (#5143) | MAJOR | **LOOK** | 0 / 0 / 0 / 1 |
| agy-1.5.29-1.5.30 | noise: (#5189) | MINOR | **MAJOR** | 0 / 1 / 0 / 0 |
| agy-1.5.30-1.5.31 | REAL: timer panel hid the input box (#5346) | MAJOR | **MAJOR** | 0 / 2 / 0 / 1 |
| agy-1.5.31-1.5.32 | REAL: "Yes, allow once" rows (#5383, M-4646) | MAJOR | **MAJOR** | 0 / 3 / 0 / 0 |
| muse-old-new#1209 | REAL: request_user_input question read as idle (#5017) | MAJOR | **MAJOR** | 0 / 6 / 1 / 5 |
| muse-old-new#1216 | pending: Muse Code 1.5.0 (M-4648, open) | MAJOR | **MAJOR** | 0 / 1 / 0 / 7 |
| grok-1.0.106-1.0.112 | REAL: memory panel left prompt visible (#5233) | MAJOR | **MAJOR** | 0 / 1 / 0 / 8 |

**Recall.** All 10 pairs with a real change stay MAJOR, and so do the three 12-16 pairs still under audit. kiro-cli 3.10.3 →
3.11.0 (the must-catch: the organization field now reads "Enter your work email or start URL", and AgEnD matched
"Enter Start URL") is MAJOR on its reworded-literal variant. Before this change, "Enter Start URL" was not in the manifest
at all: `src/structured-signin.ts` was missing from `sources.json`.

**Noise.** Of the 12 no-change pairs, 6 were MAJOR before and 4 are now. Three of those four are MAJOR because a detector
literal really dropped to 0 in that release (`a remote cloud agent`, `Visit https://chatgpt.com/settings/usage for
up-to-date`, `no previous`), which the rule keeps MAJOR on purpose. The fourth (agy 1.5.30) is the known false alarm of a
lower-case glue: `press Enter to install` + `procmem profile…`, which the bytes cannot tell apart from a changed word.

**12-16, the five that started this.** claude 2.1.348: `Change effort level` gone (M-4644). codex 0.178.0: four literals gone,
including the update picker's release-notes URLs (M-4645). kiro-cli 3.11.0: the reworded start-URL field (M-4647). agy
1.5.32: new `Yes, allow once` / `Yes, allow for this task` rows (M-4646). Muse Code 1.5.0: a new `press Enter to open it
again` browser-approval hint (M-4648). Each MAJOR now names the change its audit is about.
