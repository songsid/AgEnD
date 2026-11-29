# M-3930: kiro-cli 3.7.0 / 3.7.1 and Antigravity (agy) 1.5.19 mirrored into the shipped audited ledger

kiro-cli 3.7.0 and agy 1.5.19 were marked audited on the maintainer's ledger by the 2026-11-28 upstream watch (decision ffb8104e), kiro-cli 3.7.1 by the 2026-11-29 watch. This folder holds the evidence that the ledger entry in `src/cli-audited.ts` rests on. It is a mirror of an existing audit, not a new interactive audit.

## Static precheck (`scripts/manual/cli-upstream-precheck/precheck.py`, sources manifest of that date)

| CLI | Old → new | Verdict | What changed |
|---|---|---|---|
| kiro-cli | 3.6.2 → 3.7.0 | MINOR, hard=0, hinted=0 | No literal missing or new. Two existing literals appear once more: `not available` (42 → 43, the error pattern) and `kiro-cli logout` (1 → 2, the login pre-command). Neither changes what AgEnD matches. |
| kiro-cli | 3.7.0 → 3.7.1 | NONE, hard=0, hinted=0 | Nothing missing, changed or new. |
| agy | 1.5.18 → 1.5.19 | MINOR, hard=0, hinted=0 | No literal missing, changed or new. One prompt-like string away from known literals was renamed: the approval panel's trailing label `…metric` became `…KeyTranscript` (the new transcript mode). |

Full outputs: [kiro-cli-precheck.txt](kiro-cli-precheck.txt) (3.7.0), [kiro-cli-3.7.1-precheck.txt](kiro-cli-3.7.1-precheck.txt) and [agy-precheck.txt](agy-precheck.txt). The scratch folder is shown as `<scratch>`. The checked artifacts are the vendors' Linux x64 downloads; their SHA-256 sums are in [artifacts.sha256](artifacts.sha256).

## agy 1.5.19 transcript mode (M-3914)

agy 1.5.19 opens a transcript mode on Esc Esc at an empty prompt. AgEnD's agy cancel key is a single Escape. An isolated check of the official 1.5.19 build looked at whether two cancels could leave agy in transcript mode and swallow the next injected message. The check used a private tmux server, a scratch HOME and gateway mode with a loopback stub, so no account was involved.

- **Tested:** two cancels on an idle empty prompt, at gaps of 0 to 1.0 s, inline and full-screen, after interrupted and completed turns.
- **Result:** transcript mode and the rewind picker never opened. The next injected message landed and was answered.
- **Caveat:** the gesture is gated on a server flag (`transcriptModeEnabled`), so behaviour when signed in is not verified. If a message is ever reported swallowed after Stop, check transcript mode first.

## Windows install pin: Antigravity 1.5.19

`src/runtime-cli-install.ts` pins the file a paired Windows PC installs first, and the ledger test requires that pin to be the newest audited release.

- **Where the file came from:** the vendor's Windows manifest already names 1.5.20 (not audited), so the 1.5.19 file was taken from 1.5.19's own versioned build path. That is the build id of the audited Linux 1.5.19 download recorded on the maintainer's ledger (`1.5.19-4821414830800896`).
- **Size and hash:** the file is 246379312 bytes, which equals the bucket's stored length. Its SHA-512 is `122ce5ed90a0f0ec…70983ce1b8` (in full in the pin).
- **Signature:** `Get-AuthenticodeSignature` says **Valid**, `CN=Google LLC, O=Google LLC`, which is the signer the install enforces. The Windows binary was not executed.

## Not changed

kiro-cli has no Windows install pin, and no detector code changes.
