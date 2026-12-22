#!/bin/bash
# M-5025: runs capture.py in a loopback-only network namespace as the ordinary user, and lists the host's /tmp kiro*
# entries before and after (kiro's own temp files go to the scratch TMPDIR; this proves none reached /tmp).
set -u
: "${AUDIT_DIR:?}" "${KIRO_BINARY:?}"
case "$AUDIT_DIR" in /tmp|/tmp/*) echo "AUDIT_DIR must be outside /tmp" >&2; exit 2;; esac
before=$(ls -d /tmp/kiro* /tmp/.kiro* 2>/dev/null | sort)
# SCRIPT=resume.py runs the narrow resume-by-id rerun (needs RUN2); the default is the full capture.
unshare -cn python3 "$(dirname "$0")/${SCRIPT:-capture.py}"; rc=$?
after=$(ls -d /tmp/kiro* /tmp/.kiro* 2>/dev/null | sort)
if [ "$before" = "$after" ]; then echo "host /tmp kiro entries: unchanged"; else echo "host /tmp kiro entries CHANGED:"; diff <(echo "$before") <(echo "$after"); fi
exit $rc
