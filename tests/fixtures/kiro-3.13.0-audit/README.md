# kiro-cli 3.13.0 live captures (2026-12-22, M-5025)

Real Linux x86_64 release, from the daily upstream watch's download:
- release tar `kirocli-x86_64-linux.tar.gz`, SHA256 `d7a4507e621ed295be888c23b51107d1d2f1ec8e5e1b221a59fad7c3e987ac15`;
- binary `kirocli/bin/kiro-cli`, SHA256 `60a276bb3fb1e9d402c479f9da4db32503baa23054a8683600cf4e79b2ae2ef1`; `BUILD-INFO` says 3.13.0, hash `cb33c72f`.

**How they were captured** (`scripts/manual/kiro3-session-audit/`, run 2 of two, each on a coordinator GO under `agend-lock rig`):
- a loopback-only network namespace (`unshare -cn`), the ordinary uid;
- a fresh scratch HOME per session outside /tmp, TMPDIR and the private tmux socket there too, `KIRO_NO_AUTO_UPDATE=1`;
- no account: the only token was a never-valid dummy written into the scratch `data.sqlite3` (expires 2099), so Kiro could not reach a model and the turn ended on its offline error;
- the host's /tmp unchanged (checked before and after).

Paths are written as `/home/user/project` (the work folder) and `/home/user` (the scratch home).

Keys pressed: Enter on "Trust, continue"; Down, then Enter on 3.13.0's new trust-all-tools warning (onto "Yes, I accept", as AgEnD's handler answers it — never "Yes, and don't ask again"); "hello" + Enter; `/session-id` + Enter; `/quit` + Enter; then a relaunch with `--resume-id`.

**Which id the resume used (Prism on #5716):** run 2's script took the last bare UUID on the pane, so it relaunched with
`--resume-id 2332a55b-…` / `20c53ed4-…`, **without** kiro's `sess_` prefix (kiro accepted it: the conversation came
back). These frames were not re-captured with the full id. The script now takes the id exactly as kiro prints it
(`session_id.py`, `sess_` kept), which is what AgEnD pins and resumes with.

| file | shows |
|---|---|
| `login-wall-{120,80}` | `chat --v3` with no token: "You are not logged in. Login now?" |
| `trust-{120,80}` | "Trust this workspace?" / Trust, continue / Don't trust, exit |
| `trust-all-{120,80}` | **new in 3.13.0**: "Warning: Kiro is running in trust all tools mode" / No, exit / Yes, I accept / Yes, and don't ask again |
| `trust-all-{120,80}-down` | the same, cursor on "Yes, I accept" |
| `idle-{120,80}` | the V3 composer `›  ask a question or describe a task ↵` under "Trust All Tools active, confirmations are off" |
| `busy-{120,80}` | the turn running (`esc to cancel`) |
| `after-turn-{120,80}` | "Kiro could not load the available models." and the ready composer |
| `session-id-{120,80}` | **changed in 3.13.0**: `/session-id`'s answer on ONE row, `• Session ID: sess_<uuid> Resume with: kiro-cli --resume-id sess_…`, cut with "…" (2.34.0 painted two rows) |
| `resume-{120,80}-settled` | `--resume-id <bare uuid>` (see above): the earlier "hello" back above the ready composer |
| `chat-help.txt` | `kiro-cli chat --help` (every launch flag AgEnD uses) |

The session store is unchanged in layout: `~/.kiro/sessions/<bucket>/sess_<uuid>/{session.json,messages.jsonl}`, which `kiro-kas-store.ts` reads. A `--resume-id` of an unknown id offline shows Kiro's "Something went wrong with the cloud session service" and initializes fresh; not captured as a fixture (the cloud service is unreachable here).
