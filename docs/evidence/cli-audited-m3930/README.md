# M-3930: kiro-cli 3.7.0 / 3.7.1 and Antigravity (agy) 1.5.19 / 1.5.20 mirrored into the shipped audited ledger

kiro-cli 3.7.0 and agy 1.5.19 were marked audited on the maintainer's ledger by the 2026-11-28 upstream watch (decision ffb8104e), kiro-cli 3.7.1 and agy 1.5.20 by the 2026-11-29 watch. This folder holds the evidence that the ledger entry in `src/cli-audited.ts` rests on. It is a mirror of an existing audit, not a new interactive audit.

## Static precheck (`scripts/manual/cli-upstream-precheck/precheck.py`, sources manifest of that date)

| CLI | Old → new | Verdict | What changed |
|---|---|---|---|
| kiro-cli | 3.6.2 → 3.7.0 | MINOR, hard=0, hinted=0 | No literal missing or new. Two existing literals appear once more: `not available` (42 → 43, the error pattern) and `kiro-cli logout` (1 → 2, the login pre-command). Neither changes what AgEnD matches. |
| kiro-cli | 3.7.0 → 3.7.1 | NONE, hard=0, hinted=0 | Nothing missing, changed or new. |
| agy | 1.5.18 → 1.5.19 | MINOR, hard=0, hinted=0 | No literal missing, changed or new. One prompt-like string away from known literals was renamed: the approval panel's trailing label `…metric` became `…KeyTranscript` (the new transcript mode). |
| agy | 1.5.19 → 1.5.20 | MINOR, hard=0, hinted=0 | No literal missing or changed. Three new prompt-like strings away from known literals; one is the new error-retry prompt (`Press enter to retry your last message, or esc to dismiss`), which AgEnD now holds for a person and never answers (M-3933, #4618). |

Full outputs: [kiro-cli-precheck.txt](kiro-cli-precheck.txt) (3.7.0), [kiro-cli-3.7.1-precheck.txt](kiro-cli-3.7.1-precheck.txt) [agy-precheck.txt](agy-precheck.txt) (1.5.19) and [agy-1.5.20-precheck.txt](agy-1.5.20-precheck.txt). The scratch folder is shown as `<scratch>`. The checked artifacts are the vendors' Linux x64 downloads; their SHA-256 sums are in [artifacts.sha256](artifacts.sha256).

## agy 1.5.19 transcript mode (M-3914)

agy 1.5.19 opens a transcript mode on Esc Esc at an empty prompt. AgEnD's agy cancel key is a single Escape. An isolated check of the official 1.5.19 build looked at whether two cancels could leave agy in transcript mode and swallow the next injected message. The check used a private tmux server, a scratch HOME and gateway mode with a loopback stub, so no account was involved.

- **Tested:** two cancels on an idle empty prompt, at gaps of 0 to 1.0 s, inline and full-screen, after interrupted and completed turns.
- **Result:** transcript mode and the rewind picker never opened. The next injected message landed and was answered.
- **Caveat:** the gesture is gated on a server flag (`transcriptModeEnabled`), so behaviour when signed in is not verified. If a message is ever reported swallowed after Stop, check transcript mode first.

## Windows install pin: Antigravity 1.5.20

`src/runtime-cli-install.ts` pins the file a paired Windows PC installs first, and the ledger test requires that pin to be the newest audited release.

- **Where the file came from:** the vendor's Windows manifest (`windows_amd64.json`, read 2026-11-29) names 1.5.20, its file and its SHA-512.
- **Size and hash:** the downloaded file is 246657264 bytes, which equals the bucket's stored length. Its SHA-512 equals the manifest's (`6211afaf…95d0ad3fc5`, in full in the pin).
- **Signature:** `Get-AuthenticodeSignature` says **Valid**, `CN=Google LLC, O=Google LLC`, which is the signer the install enforces. The Windows binary was not executed.
- **Before 1.5.20:** this PR first pinned 1.5.19 from its own build path (246379312 bytes, Authenticode Valid Google LLC), while the manifest already named 1.5.20.

## Not changed

kiro-cli has no Windows install pin, and no detector code changes.
