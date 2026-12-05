/**
 * The commands Settings -> Runtime -> Connect a computer offers to copy. Pure functions, no DOM and no network, so the page and the tests
 * build exactly the same text.
 *
 * A command only ever contains: the origin the administrator reviewed in step 1 (inert host and port characters, https or loopback
 * http), and, for the install command, the SHA-256 of install.ps1 that the AgEnD server itself reported to this signed-in page. No
 * pairing code, credential or flag the page did not choose is ever put in one. The ONE exception is the install command that carries a
 * one-time enrollment token (`runtimeEnrollCommand`): that token is a short-lived (15 minutes), single-use authorisation made by this page for
 * exactly that command; the token and the server fingerprint are checked for their shape here and are inert (single-quoted) characters only.
 */
const ENROLL_TOKEN = /^agend_enroll_[A-Za-z0-9_-]{43}$/, SERVER_FINGERPRINT = /^[a-f0-9]{64}$/;

/** The origin, only when it is composed of inert hostname/port characters; "" otherwise. Nothing else is placed in a copyable shell command. */
export function safeRuntimeOrigin(server) {
  try {
    const url = new URL(server);
    const local = ["localhost","127.0.0.1","[::1]"].includes(url.hostname);
    if (!/^([a-z0-9.-]+|\[[a-f0-9:]+\])$/i.test(url.hostname) || url.username || url.password || url.search || url.hash || url.pathname !== "/"
      || !(url.protocol === "https:" || url.protocol === "http:" && local)) return "";
    return url.origin;
  } catch { return ""; }
}
/** ZIP flow: run from the extracted folder. */
export function runtimeConnectCommand(server) {
  const origin = safeRuntimeOrigin(server);
  return origin ? `.\\agend-runtime.cmd connect --server "${origin}"` : "";
}
/**
 * Windows one-line install. The script and its bundle come from the same server over the same TLS channel, so a hash inside the script
 * cannot vouch for the script. This page is the trust anchor: the command downloads install.ps1, hashes the bytes it received, compares
 * the result with the SHA-256 shown here and runs the text (iex) only when they are equal. A copy that was modified, or fetched from
 * another server, is refused before anything of it runs, whatever the TLS trust decision was. The address is handed to the script by
 * `$agend`: the script reads it from nowhere else. It never skips certificate validation, and says not to.
 *
 * The rule for every step is that NO FAILURE MAY REACH `iex`. In PowerShell a failing method call is only statement-terminating: the
 * statement is skipped and the next one runs. So `if (<check that can fail>) { throw }; iex $s` is fail-OPEN (in ConstrainedLanguage
 * `[Security.Cryptography.SHA256]::Create()` is refused, the `if` is skipped, and the unverified script runs). Here:
 *   - `$s` and `$h` are reset to $null first, so a failed download or a failed hash leaves nothing from an earlier command to act on;
 *   - the hash is computed into `$h` in a statement of its own, so a failure there leaves `$h` null;
 *   - the condition is only `$s -and $h -eq '<hex>'` (no method call that could throw), and `iex` is inside the branch it passes: when
 *     anything above failed, `$h` is null, the condition is false, and the else branch says why and throws. (The message is written with
 *     Write-Host first because under `$ErrorActionPreference = 'SilentlyContinue'` a bare `throw` is swallowed and prints nothing; the
 *     script still does not run, as `iex` is not in that branch.)
 *   - the first statement (TLS 1.2, which Windows PowerShell 5.1 may not offer by default) touches nothing the check depends on: if it
 *     fails, the rest still runs and the rest still refuses.
 * This differs from the shape in the upstream design review (`if (-not $s -or <hash> -ne …) { throw }; iex $s`) for exactly that reason.
 *
 * The script itself decides what happens after the install: in an interactive console it goes on to connect this computer in the same
 * window; anywhere else (a redirected stdin or stdout, -NonInteractive, an AI agent, CI) it only installs and prints the connect command.
 * Nothing about that decision is in this command, so the hash pin covers all of it. The pairing code is never part of a command.
 */
export function runtimeInstallCommand(server, scriptSha256, mode = "") {
  const origin = safeRuntimeOrigin(server);
  if (!origin || typeof scriptSha256 !== "string" || !/^[a-f0-9]{64}$/.test(scriptSha256)) return "";
  const failed = mode === "personal"
    ? "An error about a certificate or trust means this computer doesn't trust this Hub yet. Ask your Hub administrator. Don't change security settings to get past it. If this was not a certificate error, get a new command and try again."
    : "install.ps1 could not be verified against the hash on the AgEnD page (a certificate or download error above is the usual cause: trust this AgEnD certificate, or use the ZIP; otherwise reload the page and copy the command again)";
  return `[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; `
    + `$agend = '${origin}'; $s = $null; $h = $null; `
    + `$s = (iwr "$agend/runtime/install.ps1" -UseBasicParsing).Content; `
    + `$h = (-join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($s)) | % { $_.ToString('x2') })); `
    + `if ($s -and $h -eq '${scriptSha256}') { iex $s } `
    + `else { Write-Host '${failed.replaceAll("'", "''")}' -ForegroundColor Red; throw 'install.ps1 was not run' }`;
}
/**
 * The install command with a ONE-TIME enrollment token inside: pasted on ANY computer, or handed to an AI agent running there, it installs the
 * Runtime and connects it with no pairing code and no approval step. The token (and the server fingerprint the Runtime must see before it sends it) are
 * set in two variables that install.ps1 reads and clears at once; `try/finally` clears them again even when the command is refused before install.ps1
 * runs (a thrown error would otherwise skip a trailing clear and leave the token in the PowerShell session). install.ps1 hands the token to the Runtime on
 * its standard input; it is never a command-line argument. The token works once, for 15 minutes, and is revoked from this page; anyone who gets this text
 * while it is valid can connect THEIR computer as your Runtime, so treat it like a password: do not paste it into chats or tickets.
 */
export function runtimeEnrollCommand(server, scriptSha256, token, fingerprint, mode = "") {
  const body = runtimeInstallCommand(server, scriptSha256, mode);
  if (!body || typeof token !== "string" || !ENROLL_TOKEN.test(token) || typeof fingerprint !== "string" || !SERVER_FINGERPRINT.test(fingerprint)) return "";
  // `$LASTEXITCODE` is reset first (a stale value from an earlier command must not look like a failure) and checked last: `powershell -Command` returns 1 only when
  // its last statement failed, so an AI agent or CI step sees a non-zero exit status when the install or the connection did not succeed. Silent and harmless at a prompt.
  return `$global:LASTEXITCODE = 0; $agendEnroll = '${token}'; $agendFingerprint = '${fingerprint}'; try { ${body} } finally { $agendEnroll = $null; $agendFingerprint = $null }; `
    + `if ($LASTEXITCODE) { Write-Error 'The AgEnD Runtime was not installed or did not connect (the message above says why).' -ErrorAction SilentlyContinue }`;
}
/** Ask on the Windows computer and keep the selected location in the local process only. */
export function runtimePersonalFolderEnrollCommand(server, scriptSha256, token, fingerprint, prompt) {
  const body = runtimeEnrollCommand(server, scriptSha256, token, fingerprint, "personal");
  if (!body) return "";
  const path = "$env:AGEND_PERSONAL_RUNTIME_INSTALL_DIR";
  return `& { $folder = $null; $folder = Read-Host -Prompt '${prompt.replaceAll("'", "''")}'; `
    + `if ([string]::IsNullOrWhiteSpace($folder)) { return }; $previous = ${path}; `
    + `try { ${path} = $folder; if (${path} -ceq $folder) { ${body} } else { throw 'Runtime install folder was not set' } } `
    + `finally { ${path} = $previous } }`;
}
/** After the install script: agend-runtime is on the user's PATH. The pairing code is typed into the terminal, never here. */
export function runtimeWindowsConnectCommand(server) {
  const origin = safeRuntimeOrigin(server);
  return origin ? `agend-runtime connect --server "${origin}"` : "";
}
/**
 * The same pinned command, for a person or an agent that wants the install only. `$agendNoConnect = 1` is read by the script (and by nothing
 * else) before it decides whether to connect, and is cleared again afterwards so it does not stay set in that PowerShell window and quietly
 * turn the next, normal command into an install-only one. (If the command is refused before it runs, the clearing is skipped with it; the
 * script says how to clear the variable whenever it is the reason nothing was connected.)
 */
export function runtimeInstallOnlyCommand(server, scriptSha256) {
  const command = runtimeInstallCommand(server, scriptSha256);
  return command ? `$agendNoConnect = 1; ${command}; $agendNoConnect = $null` : "";
}
