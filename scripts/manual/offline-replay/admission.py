"""The recorder can submit once at a reviewed empty composer. No detector inputs."""
from compare import normalize

# Synthetic turns use the same text. The stub selects the response by journey.
INPUT = {"high": "replay marker", "resume": "replay marker", "permission": "replay marker",
         "quota": "replay marker", "retry": "replay marker",
         "effort": "/effort low", "invalid-effort": "/effort bogus"}


def submit(journey, frames, reviewed, current, emit, *, cli="muse", settled=None):
    if journey not in INPUT or not frames or not reviewed:
        return False
    # Compare the whole observed prefix, not just the last frame. A temporary
    # prompt which disappeared on its own is still a new flow.
    ids = {}
    for f in frames:
        if f.get("step") != "launch":
            return False
        if f["pane"].strip() and normalize(f["pane"], ids) not in reviewed:
            return False
    last = frames[-1]
    if not last["pane"].strip() or last["until"] - last["ms"] < 400:
        return False
    if settled is not None and normalize(last["pane"], ids) not in settled:
        return False
    if current() != last["pane"]:
        return False
    emit("replay marker" if cli == "codex" else INPUT[journey])
    return True
