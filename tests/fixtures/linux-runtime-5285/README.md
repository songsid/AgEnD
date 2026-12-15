# Linux Runtime one-turn recordings

Captured on Linux x64 in a network-isolated container with empty homes and mock Responses and Messages APIs on loopback. Both CLIs received “Answer OK.” on stdin and returned a single “OK”. The files are the unedited stdout from Codex 0.177.4 (`exec --json`) and Claude Code 2.1.346 (`--print --verbose --output-format stream-json`). The Codex mock model has no metadata. Its warning is part of the recording. IDs, paths and usage figures belong to the isolated run.

The executable test double replays these files. Only fault and cancellation cases alter, interrupt or augment the stream. Login status is simulated separately. No CLI installation or account is required to run the tests.
