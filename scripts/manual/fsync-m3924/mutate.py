#!/usr/bin/env python3
"""Run named, one-worker negative controls; restore exact source bytes even after a failed control."""
import json
import pathlib
import re
import subprocess
import sys

root = pathlib.Path(__file__).resolve().parents[3]
out = root / ".artifacts/m3924-mutants"
out.mkdir(parents=True, exist_ok=True)
async_file = "src/atomic-write-async.ts"
notice_file = "src/parked-notices.ts"
telegram_file = "src/channel/adapters/telegram.ts"
cases = [
    ("required-file-sync", async_file, "await sync(file);", "/* missing required sync */", "tests/atomic-write-async-m3924.test.ts", "a failed file sync"),
    ("sync-before-publication", async_file, "await sync(file);", "await rename(temp, path); await sync(file);", "tests/atomic-write-async-m3924.test.ts", "a failed file sync"),
    ("directory-completion", async_file, "await sync(directory);", "/* missing directory sync */", "tests/atomic-write-async-m3924.test.ts", "keeps old bytes"),
    ("fifo", async_file, "this.tail.then(() => atomicWriteFile", "Promise.resolve().then(() => atomicWriteFile", "tests/atomic-write-async-m3924.test.ts", "a failed middle snapshot"),
    ("failure-does-not-poison", async_file, "this.tail = result.catch(() => {});", "this.tail = result;", "tests/atomic-write-async-m3924.test.ts", "failure rejects its caller"),
    ("close-drain", async_file, "return this.drain();", "return Promise.resolve();", "tests/atomic-write-async-m3924.test.ts", "orders complete writes"),
    ("notice-error-propagation", notice_file, "throw err; // Memory stays dirty", "/* swallowed */ // Memory stays dirty", "tests/async-persistence-callers-m3924.test.ts", "notice persistence failure"),
    ("notice-dirty-retry", notice_file, "if (this.durableRevision < this.requestedRevision) await this.persist();", "/* missing dirty retry */", "tests/async-persistence-callers-m3924.test.ts", "notice persistence failure"),
    ("shutdown-budget", async_file, "timer = setTimeout(() => reject", "if (false) timer = setTimeout(() => reject", "tests/async-persistence-callers-m3924.test.ts", "blocked Telegram flush times out"),
    ("sync-attribution", "src/atomic-write.ts", "return measureSyncWork(writeLabel(path), () => writeFileSyncBody(path, data, opts));", "return writeFileSyncBody(path, data, opts);", "tests/atomic-write-attribution-m3924.test.ts", "labels a slow remaining"),
    ("continue-teardown", "src/fleet-manager.ts", 'await this.parkedNoticesStore?.dispose().catch(err => {\n      this.logger.warn({ err }, "Parked-dialog notice shutdown is unconfirmed; continuing fleet teardown");\n    });', "await this.parkedNoticesStore?.dispose();", "tests/parked-notice-shutdown-m3978.test.ts", "unconfirmed notice drain"),
    ("restart-after-real-drain", telegram_file, "await (this.receiveDrain ?? this.receiveStop);", "await this.receiveStop;", "tests/async-persistence-callers-m3924.test.ts", "blocked Telegram flush times out"),
    ("no-premature-reuse", telegram_file, 'if (this.receiveDrain && !this.receiveDrainComplete) throw new Error("Telegram\'s previous stop is still draining");', "/* removed live-drain fence */", "tests/async-persistence-callers-m3924.test.ts", "blocked Telegram flush times out"),
    ("temp-ownership", async_file, "if (created) await unlink(temp)", "await unlink(temp)", "tests/atomic-write-async-m3924.test.ts", "a failed exclusive create"),
    ("no-premature-notice-retirement", notice_file, "this.disposed = true;", "this.disposed = true; this.writerRetired = true;", "tests/parked-notice-shutdown-m3978.test.ts", "same-process restart replaces"),
    ("renew-retired-notice-writer", "src/fleet-manager.ts", "if (!this.shuttingDown && this.parkedNoticesStore?.retired()) this.parkedNoticesStore = null;", "/* never renew retired store */", "tests/parked-notice-shutdown-m3978.test.ts", "same-process restart replaces"),
    ("allow-final-notice-retirement", "src/fleet-manager.ts", "const notices = this.shuttingDown ? this.parkedNoticesStore : this.parkedNotices;", "if (this.shuttingDown) return; const notices = this.parkedNotices;", "tests/parked-notice-shutdown-m3978.test.ts", "owned daemon stop can retire"),
]
selected = set(sys.argv[1:])
if selected:
    cases = [case for case in cases if case[0] in selected]
    assert len(cases) == len(selected), "unknown control name"
results = []
for name, source, old, new, test, title in cases:
    path = root / source
    original = path.read_bytes()
    try:
        text = original.decode()
        assert old in text, (name, "source pattern absent")
        path.write_text(text.replace(old, new, 1))
        run = subprocess.run(["npx", "vitest", "run", "--maxWorkers=1", test, "-t", title], cwd=root, text=True,
                             stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
        (out / (name + ".log")).write_text(run.stdout)
        assertion_failed = bool(re.search(r"Tests\s+\d+ failed|×", run.stdout))
        invalid = bool(re.search(r"Transform failed|SyntaxError:|Failed to load url|No test files found", run.stdout))
        killed = run.returncode != 0 and assertion_failed and not invalid
        results.append({"name": name, "exitCode": run.returncode, "runtimeFailure": assertion_failed, "killed": killed})
        print(json.dumps(results[-1]), flush=True)
        if not killed:
            break
    finally:
        path.write_bytes(original)
previous = json.loads((out / "results.json").read_text()) if selected and (out / "results.json").exists() else []
combined = {row["name"]: row for row in previous + results}
(out / "results.json").write_text(json.dumps(list(combined.values()), indent=2) + "\n")
assert results and len(results) == len(cases), "not every control ran"
sys.exit(0 if all(row["killed"] for row in results) else 1)
