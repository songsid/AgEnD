"""M-5025 (Prism on #5716): the id from kiro's `/session-id` answer, exactly as kiro prints it (`sess_` kept).

3.13.0 prints `• Session ID: <id> Resume with: kiro-cli --resume-id <id>` on one row (cut with "…"); 2.34.0 printed
`• Session ID: <id>` on its own row. The id is the first field after "Session ID:", never a bare UUID found elsewhere.
"""
import re

SESSION_ID = re.compile(r"^• Session ID: ([A-Za-z0-9][A-Za-z0-9_.-]{0,199})(?: Resume with: .*)?$", re.M)


def session_id_from(pane: str):
    """The last `• Session ID:` answer on the pane, or None (also for `none`)."""
    ids = [m.group(1) for m in SESSION_ID.finditer(pane.replace("\r", ""))]
    return ids[-1] if ids and ids[-1] != "none" else None
