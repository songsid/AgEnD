# A kiro question that doesn't fit the window (M-5671)

From one run of `scripts/manual/kiro-long-question-m5665/run.py` with `MODE=window` on 2026-12-26: real kiro-cli 3.3.0 and 3.14.0, offline on kiro's own mock agent, in a 36-row window that AgEnD's real daemon scan watched. Unedited `capture-pane -p` output, except that the work folder's path reads `~/work`.

| file | shows |
|---|---|
| `*-opts25-back` | after a question with 25 options was answered with number 23: the window is back at 36 rows and kiro is idle |
| `*-opts70-tall` | 70 options in the 120-row window: the question's header is still off the screen, so a person is told |

`result.json`: all 8 cases passed. 25 and 45 options were read in full and answered (23 and 45), 25 options were cancelled in the terminal, and 70 options were reported to a person. The window was back at 36 rows after each.
