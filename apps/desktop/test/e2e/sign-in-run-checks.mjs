// The judging parts of the Windows run's sign-in step (S-481, windows-run.mjs), as plain functions, so that they can
// be tried on made-up answers (test/unit/sign-in-run-checks.test.ts). Nothing here starts or reads anything.
//
// One rule runs through all of it: a list of programs that did not come whole is "not known" (null), never "nothing
// there". A check that needs the list fails on null.

/**
 * The PowerShell text that lists every program that runs right now, one row each: `flags|number|made|name`.
 * `flags`: "n" its command line names one of the texts in the variable E2E_NEEDLES (split at `|`; the test folder
 * under both of its spellings), "a" it holds an address at a host this run uses (Claude's two, and the made-up
 * one), "u" its command line cannot be read or is empty, "s" it is this look itself. A time that Windows does not
 * give is written as 0.
 * A COMMAND LINE NEVER LEAVES POWERSHELL: a browser's holds the sign-in address it was started with.
 * PowerShell stops at any error, and the last line is the end line.
 */
export const LOOK_COMMAND = "$ErrorActionPreference = 'Stop'; $needles = @($env:E2E_NEEDLES.ToLower().Split('|') | Where-Object { $_ }); $hosts = @('claude.com/', 'claude.ai/', 'example.invalid/'); foreach ($p in @(Get-CimInstance Win32_Process)) { $flags = ''; if ($p.ProcessId -eq $PID) { $flags = 's' } elseif ([string]::IsNullOrWhiteSpace($p.CommandLine)) { $flags = 'u' } else { $line = $p.CommandLine.ToLower(); if (@($needles | Where-Object { $line.Contains($_) }).Count -gt 0) { $flags += 'n' }; if (@($hosts | Where-Object { $line.Contains($_) }).Count -gt 0) { $flags += 'a' } }; $born = if ($p.CreationDate) { $p.CreationDate.ToFileTimeUtc() } else { 0 }; ($flags + '|' + $p.ProcessId + '|' + $born + '|' + $p.Name) }; 'end of list'";

/**
 * The rows of one look as `{ flags, pid, born, name }`, or null. The list proves itself or is no list: PowerShell
 * ended with 0, the last line is the end line, every row is well formed, and exactly one row is the look's own
 * powershell.exe. `born` stays text: it is only ever compared.
 */
export function readLook(status, stdout) {
  const lines = String(stdout ?? "").split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (status !== 0 || lines.pop() !== "end of list") return null;
  const rows = lines.map(line => /^(s|u|n?a?)\|(\d+)\|(\d+)\|(.+)$/.exec(line));
  if (rows.some(row => row === null)) return null;
  const seen = rows.map(([, flags, pid, born, name]) => ({ flags, pid: Number(pid), born, name: name.toLowerCase() }));
  const self = seen.filter(row => row.flags === "s");
  return self.length === 1 && self[0].name === "powershell.exe" ? seen : null;
}

export const BROWSERS = ["msedge.exe", "chrome.exe", "firefox.exe", "brave.exe"];
/** The browsers of a look that hold such an address. Null when there is no list, or when a browser's command line cannot be read: not known. */
export const addressed = seen => (seen === null || seen.some(row => BROWSERS.includes(row.name) && row.flags === "u") ? null : seen.filter(row => BROWSERS.includes(row.name) && row.flags.includes("a")));
/** For a check's details: the names, or the words "not known". */
export const namesOf = rows => (rows === null ? "not known" : rows.map(row => row.name));
/**
 * Of `rows`, those that are in the later look `seen` as the same process: the same number, made at the same time,
 * under the same name. A row whose time is not known (0) is never the same as anything: two unknown times are not
 * one time. Null when there is no later list.
 */
export const stillThere = (rows, seen) => (seen === null ? null : rows.filter(row => !/^0*$/.test(row.born) && seen.some(now => now.pid === row.pid && now.born === row.born && now.name === row.name)));

/**
 * A sign-in address, or a value of one, in what is kept: the run starts a real sign-in in the folder, and its logs
 * are copied. At Claude's hosts: an address with `oauth`, `authorize` or a query in it, or with a part of 16 or more
 * letters, digits, - or _ (a short sign-in address may be nothing but such a part); the same hosts written
 * percent-encoded, as inside another address; and a value after one of three names of the query.
 * Not: any address at all, or a value after `code=`. These logs hold the fleet's own address and words like "exit code=0".
 */
const HOSTS = "(?:[a-z0-9-]+\\.)*(?:claude\\.ai|claude\\.com|anthropic\\.com)";
const SIGN_IN_ADDRESS = [new RegExp(`https://${HOSTS}/[^\\s"'<>]*(?:oauth|authorize|\\?|[A-Za-z0-9_-]{16,})`, "i"), new RegExp(`https%3A%2F%2F${HOSTS}`, "i"), /[?&](?:code_challenge|client_id|state)=[A-Za-z0-9_.~%-]{8,}/i];
/** `bytes` hold one, read as UTF-8 or as UTF-16 (at either byte). */
export const holdsSignInAddress = bytes => [bytes.toString("latin1"), bytes.toString("utf16le"), bytes.subarray(1).toString("utf16le")].some(text => SIGN_IN_ADDRESS.some(pattern => pattern.test(text)));
