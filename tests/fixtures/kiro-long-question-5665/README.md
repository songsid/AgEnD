# kiro V3 questions with more than 20 options (M-5665)

Real screens of kiro-cli 3.3.0 and 3.14.0, 120 columns, from one run of `scripts/manual/kiro-long-question-m5665/run.py` on 2026-12-26. kiro ran offline on its built-in mock agent, whose test socket injects each question, with a scratch home and no account. The screens are unedited `capture-pane -p` output.

| file | shows |
|---|---|
| `*-suboptions-25-rows-36` | a page of 25 sub-options in a 36-row window, AgEnD's default: it fits |
| `*-options-25-rows-36` | 25 options in the same window: kiro draws an empty row between options, so the question's header and its first options are off the screen |
| `*-options-25-rows-120` | the same question after the window was made 120 rows |
| `*-options-45-rows-120` | 45 options in 120 rows |

`result.json`: each question was answered through AgEnD's chat pages and answer code, and kiro's transcript then showed the picked option. 10 of 10 picks were right: number 23 of 25 sub-options, 21 and 25 of 25 options, 37 and 45 of 45.

The "• Cancelled" row in the older part of a screen is the mock agent's own turn ending; it follows every answered question there, as in `../kiro-remote-card-2675/e2e-2.34.0.txt`. A question that is really cancelled shows no `› <answer>` row.

**Known limit:** a list that doesn't fit the window (about 15 options or more in 36 rows) can't be read. AgEnD makes the window taller for it: see `../kiro-question-window-5671`.
