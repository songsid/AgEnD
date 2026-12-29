/**
 * #1853 follow-up (the user's real run on a shared office IP, 2026-10-20): `wsl --update` hit GitHub's rate limit, and
 * the install stopped. GitHub gives unauthenticated requests 60 an hour per IP (403/429 beyond), so many people behind
 * one address exhaust it; `wsl --update` itself uses the Microsoft Store unless `--web-download` asks for GitHub
 * (learn.microsoft.com/windows/wsl/basic-commands). The installer now:
 * This update raises the minimum to 3.0.1 and keeps the Store and --web-download first. The final two paths use the GitHub
 * latest-release redirect and a pinned, hash-checked backup MSI. The installed version still comes from the file.
 * The stage is the installer's own Invoke-WslUpdateStage, run in one pwsh batch with its steps stubbed. Real WSL, Store
 * and GitHub are the user's Windows checklist.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBatch, caseOut, psq, runBatch, type BatchResults, type PsCase } from "./support/installer-ps-batch-b.js";

const INSTALLER = join(import.meta.dirname, "..", "website", "public", "install-agend.ps1");
const text = readFileSync(INSTALLER, "utf8");
const code = text.split("\n").filter(l => !/^\s*#/.test(l)).join("\n");

describe("the WSL update stage (static)", () => {
  it("stage 1 runs Invoke-WslUpdateStage and acts only on reboot and failure; the Store is asked before GitHub", () => {
    expect(code).toMatch(/switch \(Invoke-WslUpdateStage\) \{\n\s+'reboot' \{ Request-Reboot [^\n]+\}\n\s+'verify-reboot' \{ Mark-Stage "1b"; Request-Reboot [^\n]+\}\n\s+'failed' \{ Set-InstallFailure 'download'; Read-Host "按 Enter 結束"; exit 1 \}\n\s+\}/);
    const fn = code.slice(code.indexOf("function Invoke-WslUpdateStage"));
    expect(fn.indexOf('-Arguments @("--update")')).toBeLessThan(fn.indexOf('-Arguments @("--update", "--web-download")'));
    expect(code).not.toMatch(/Get-InstalledWslVersion[^\n]*wsl(\.exe)? --version/);   // the version is read from the file
    expect(fn).not.toContain("api.github.com/repos/microsoft/WSL");
  });
});

const pwsh = spawnSync("pwsh", ["-NoProfile", "-c", "1"], { encoding: "utf8" }).status === 0;

/**
 * One Invoke-WslUpdateStage run. `versions`: what the installed wsl.exe's file version reads, in turn (null: no
 * Store/MSI WSL at all). `codes` and `lines` are the watched update commands' exit codes and output.
 */
interface StageOpts {
  versions: (string | null)[];
  codes?: number[];
  lines?: string[];
  arch?: "x64" | "arm64";
  redirect?: string;
  lookupError?: string;
  githubDownloadError?: boolean;
  backupDownloadError?: boolean;
  hashMismatch?: boolean;
  signature?: { status: string; subject: string } | "throws";
  msi?: number;
  msiLaunchError?: boolean;
  verify?: number;
}

const STAGES: [string, StageOpts][] = [
  ["update-2.6.1", { versions: ["2.6.1.0", "3.0.1.0"], codes: [0] }],
  ["update-3.0.0", { versions: ["3.0.0.0", "3.0.1.0"], codes: [0] }],
  ["skip-3.0.1", { versions: ["3.0.1.0"] }],
  ["skip-newer", { versions: ["3.1.0.0"] }],
  ["old-1.2.5", { versions: ["1.2.5.0", "3.0.1.0"], codes: [0] }],
  ["none-store-ok", { versions: [null, "3.0.1.0"], codes: [0] }],
  ["store-fails-web-ok", { versions: [null, "3.0.1.0"], codes: [1, 0] }],
  ["store-stale", { versions: ["2.6.1.0", "2.6.1.0", "3.0.1.0"], codes: [0, 0] }],
  ["both-stale", { versions: ["2.6.1.0"], codes: [0, 0] }],
  ["usable", { versions: ["1.2.5.0", "3.0.1.0"], codes: [1, 1] }],
  ["rate-limit-wsl", { versions: [null], codes: [1, 1], lines: ["Error: API rate limit exceeded for 118.0.0.1. (403)"] }],
  ["msi-rate-limited", { versions: [null], codes: [1, 1], lookupError: "The remote server returned an error: (403) Forbidden.", backupDownloadError: true }],
  ["msi-timeout", { versions: [null], codes: [1, 1], lookupError: "The operation has timed out.", backupDownloadError: true }],
  ["msi-ok", { versions: [null], codes: [1, 1] }],
  ["msi-reboot", { versions: [null], codes: [1, 1], msi: 3010 }],
  ["msi-launch-error", { versions: [null], codes: [1, 1], msiLaunchError: true }],
  ["msi-verify", { versions: [null], codes: [1, 1], verify: 1 }],
  ["version-1.9.9", { versions: ["1.9.9.0", "3.0.1.0"], codes: [0] }],
  ["version-garbage", { versions: ["garbage", "3.0.1.0"], codes: [0] }],
  ["backup-x64", { versions: [null], codes: [1, 1], githubDownloadError: true }],
  ["backup-arm64", { versions: [null], codes: [1, 1], arch: "arm64", redirect: "https://github.com/microsoft/WSL/releases/tag/3.0.5", githubDownloadError: true }],
  ["bad-redirect", { versions: [null], codes: [1, 1], redirect: "https://example.invalid/microsoft/WSL/releases/tag/3.0.5" }],
  ["stale-redirect", { versions: [null], codes: [1, 1], redirect: "/microsoft/WSL/releases/tag/3.0.0" }],
  ["hash-mismatch", { versions: ["3.0.0.0"], codes: [1, 1], githubDownloadError: true, hashMismatch: true }],
  ["invalid-github-signature", { versions: [null], codes: [1, 1], signature: { status: "HashMismatch", subject: "O=Microsoft Corporation" } }],
  ["wrong-backup-signer", { versions: [null], codes: [1, 1], githubDownloadError: true, signature: { status: "Valid", subject: "CN=Microsoft Corporation, O=Microsoft Corporation Example, C=US" } }],
  ["quoted-backup-signer", { versions: [null], codes: [1, 1], githubDownloadError: true, signature: { status: "Valid", subject: 'CN="Example, O=Microsoft Corporation, Example", O=Example' } }],
  ["signature-command-fails", { versions: [null], codes: [1, 1], signature: "throws" }],
];

function stageCase(batch: string, name: string, o: StageOpts): PsCase {
  const ps = (v: string | null) => (v === null ? "$null" : psq(v));
  const arch = o.arch ?? "x64";
  const hash = arch === "x64" ? "2313efc5873e3f8552f42e77f950fabd913c0289078fa89d2100f3421a525eaa"
    : "0596d4e3f4df1d7c78eed39ac83576863a9fd663c90fac35f76ba7d2c8d79157";
  const signature = o.signature === "throws"
    ? "throw 'Signature check failed'"
    : `@{ Status = ${psq(o.signature?.status ?? "Valid")}; SignerCertificate = @{ Subject = ${psq(o.signature?.subject ?? "CN=Microsoft Corporation, O=Microsoft Corporation, L=Redmond, C=US")} } }`;
  return {
    name,
    body: `$env:ProgramFiles = ${psq(join(batch, name, "pf"))}; $env:TEMP = ${psq(join(batch, name))}
$script:versions = [System.Collections.ArrayList]@(${o.versions.map(ps).join(",")})
$script:codes = [System.Collections.ArrayList]@(${(o.codes ?? []).join(",")})
$script:log = @()
function Get-FileVersionString([string]$path) { $v = $script:versions[0]; if ($script:versions.Count -gt 1) { $script:versions.RemoveAt(0) }; return $v }
function Invoke-Watched { param($Label, $Usually, $File, [string[]]$Arguments, $UpperMinutes, $Encoding, $OnLine, $TimeoutSeconds, $NoProgressSeconds)
  if ($File -eq 'msiexec.exe') {
    if ($Arguments[0] -ne '/i' -or -not (Test-Path -LiteralPath $Arguments[1])) { throw 'MSI was not downloaded' }
    $script:log += 'msiexec'
    ${o.msiLaunchError ? "throw 'MSI failed to start'" : ""}
    return ${o.msi ?? 0}
  }
  $script:log += ($File + ' ' + ($Arguments -join ' '))
  if ($OnLine) { foreach ($l in @(${(o.lines ?? []).map(l => psq(l)).join(",")})) { & $OnLine $l } }
  $c = $script:codes[0]; $script:codes.RemoveAt(0); return $c }
function Get-WindowsArch { '${arch}' }
function Invoke-RestMethod { throw 'GitHub API must not be called' }
function New-InstallDownloadRequest([string]$Uri) {
  $script:log += ('lookup ' + $Uri)
  $request = [PSCustomObject]@{ Method = ''; Timeout = 0; AllowAutoRedirect = $true }
  $request | Add-Member ScriptMethod GetResponse {
    if ($this.Method -ne 'HEAD' -or $this.Timeout -ne 30000 -or $this.AllowAutoRedirect) { throw 'unexpected lookup' }
    ${o.lookupError ? `throw ${psq(o.lookupError)}` : ""}
    $response = [PSCustomObject]@{ StatusCode = 302; Headers = @{ Location = ${psq(o.redirect ?? "/microsoft/WSL/releases/tag/3.1.7")} } }
    $response | Add-Member ScriptMethod Dispose {}
    return $response
  }
  return $request
}
function Invoke-InstallDownload([string]$Uri, [string]$OutFile, [int]$TimeoutSec) {
  $script:log += ('download ' + $Uri)
  if ($Uri -like 'https://github.com/*') { ${o.githubDownloadError ? "throw 'asset unavailable'" : ""} }
  elseif ($Uri -like 'https://storage.songagend.org/*') { ${o.backupDownloadError ? "throw 'backup unavailable'" : ""} }
  else { throw 'unexpected download destination' }
  [IO.File]::WriteAllText($OutFile, 'fixture')
}
function Get-FileHash([string]$LiteralPath, [string]$Algorithm) {
  if (-not (Test-Path -LiteralPath $LiteralPath)) { throw 'hash before download' }
  $script:log += ('verify ' + $Algorithm)
  ${o.hashMismatch ? "Microsoft.PowerShell.Utility\\Get-FileHash -LiteralPath $LiteralPath -Algorithm $Algorithm" : `@{ Hash = '${hash.toUpperCase()}' }`}
}
function Get-AuthenticodeSignature([string]$LiteralPath, $ErrorAction) {
  if (-not (Test-Path -LiteralPath $LiteralPath)) { throw 'signature before download' }
  $script:log += 'verify Authenticode'
  ${signature}
}
function Invoke-BoundedWsl { return @{Code=${o.verify ?? 0};Text=''} }
$r = Invoke-WslUpdateStage
if (Get-ChildItem -LiteralPath $env:TEMP -Filter 'agend-wsl-*.msi') { throw 'MSI left behind' }
Write-Output ("RESULT=" + $r + " LOG=" + ($script:log -join ' | '))`,
  };
}

describe.skipIf(!pwsh)("with pwsh: the WSL update stage", { timeout: 90_000 }, () => {
  let batch = "";
  let results: BatchResults = {};
  beforeAll(() => {
    batch = mkdtempSync(join(tmpdir(), "agend-1853upd-"));
    const cases: PsCase[] = [];
    for (const [name, o] of STAGES) {
      const dir = join(batch, name);
      mkdirSync(dir);
      // A Store/MSI WSL is present when any version is read: its wsl.exe sits under %ProgramFiles%\WSL.
      if (o.versions.some(v => v !== null)) {
        mkdirSync(join(dir, "pf", "WSL"), { recursive: true });
        writeFileSync(join(dir, "pf", "WSL", "wsl.exe"), "");
      }
      cases.push(stageCase(batch, name, o));
    }
    for (const status of [302, 308, 403, 429, 500]) {
      cases.push({ name: "redirect-" + status, body: `
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$server = [PowerShell]::Create()
try {
  $listener.Start()
  $uri = "http://127.0.0.1:" + $listener.LocalEndpoint.Port + "/latest"
  $pending = $server.AddScript({
    param($listener, $status)
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $stream.ReadTimeout = 5000
      $reader = [IO.StreamReader]::new($stream)
      if ($reader.ReadLine() -notlike 'HEAD /latest *') { throw 'expected HEAD' }
      while ($reader.ReadLine()) {}
      $reply = [Text.Encoding]::ASCII.GetBytes("HTTP/1.1 $status Redirect\`r\`nLocation: /microsoft/WSL/releases/tag/3.1.7\`r\`nContent-Length: 0\`r\`nConnection: close\`r\`n\`r\`n")
      $stream.Write($reply, 0, $reply.Length)
    } finally { $client.Dispose() }
  }).AddArgument($listener).AddArgument(${status}).BeginInvoke()
  $factory = \${function:New-InstallDownloadRequest}
  function New-InstallDownloadRequest {
    $request = & $factory $uri
    $request.Proxy = $null
    if (${status} -ne 308) { return $request }
    # Exercise the exception response on runtimes that normally return 308 directly.
    Add-Type -TypeDefinition @'
public class RedirectRequest {
  public System.Net.HttpWebRequest Request;
  public string Method { set { Request.Method = value; } }
  public int Timeout { set { Request.Timeout = value; } }
  public bool AllowAutoRedirect { set { Request.AllowAutoRedirect = value; } }
  public System.Net.WebResponse GetResponse() {
    var response = Request.GetResponse();
    throw new System.Net.WebException("redirect", null, System.Net.WebExceptionStatus.ProtocolError, response);
  }
}
'@
    $wrapper = [RedirectRequest]::new()
    $wrapper.Request = $request
    return $wrapper
  }
  try { Get-LatestWslReleaseTag } catch [Net.WebException] {
    # The installer disposes the response before the caller classifies the original error.
    Get-DownloadFailureKind $_
  }
  $server.EndInvoke($pending)
} finally { $listener.Stop(); $server.Dispose() }` });
    }
    results = runBatch(batch, buildBatch(text, "", cases), { TMPDIR: batch }, 60_000);
  });
  afterAll(() => { if (batch) rmSync(batch, { recursive: true, force: true }); });

  const lookup = "lookup https://github.com/microsoft/WSL/releases/latest";
  const source = (tag: string, arch: string) => `download https://github.com/microsoft/WSL/releases/download/${tag}/wsl.${tag}.0.${arch}.msi`;
  const backup = (arch: string) => `download https://storage.songagend.org/installer/wsl/3.0.5/wsl.3.0.5.0.${arch}.msi`;
  const update = "wsl.exe --update | wsl.exe --update --web-download";

  it.each([302, 308])("reads the tag from a real HTTP %i response without following it", status => {
    expect(caseOut(results, "redirect-" + status).trim()).toBe("3.1.7");
  });
  it.each([403, 429, 500])("preserves the real HTTP %i exception for rate-limit reporting", status => {
    expect(caseOut(results, "redirect-" + status).trim()).toBe(status === 500 ? "other" : "ratelimit");
  });
  it("checks the installed version after exit zero from both update paths", () => {
    expect(caseOut(results, "store-stale")).toContain(`RESULT=updated LOG=${update}\n`);
    expect(caseOut(results, "both-stale")).toContain(`RESULT=updated LOG=${update} | ${lookup} | ${source("3.1.7", "x64")} | verify Authenticode | msiexec`);
  });
  it("skips 3.0.1 and newer and explains why", () => {
    for (const [name, version] of [["skip-3.0.1", "3.0.1.0"], ["skip-newer", "3.1.0.0"]]) {
      const out = caseOut(results, name);
      expect(out).toContain(`WSL ${version} 已符合 AgEnD 的最低版本要求（3.0.1），略過更新。`);
      expect(out).toContain("RESULT=skipped LOG=\n");
    }
  });
  it("updates 2.6.x, 3.0.0, older WSL and unknown versions from the Store first", () => {
    for (const version of ["2.6.1", "3.0.0"]) {
      const out = caseOut(results, `update-${version}`);
      expect(out).toContain(`WSL ${version}.0 低於 3.0.1`);
      expect(out).toContain("RESULT=updated LOG=wsl.exe --update\n");
    }
    expect(caseOut(results, "old-1.2.5")).toContain("RESULT=updated LOG=wsl.exe --update\n");
    expect(caseOut(results, "none-store-ok")).toContain("RESULT=updated LOG=wsl.exe --update\n");
  });
  it("the Store fails: GitHub as the fallback; that works: updated", () => {
    expect(caseOut(results, "store-fails-web-ok")).toContain("RESULT=updated LOG=wsl.exe --update | wsl.exe --update --web-download\n");
  });
  it("both fail, but a usable WSL is there now: a warning and on", () => {
    const out = caseOut(results, "usable");
    expect(out).toContain("WSL 更新沒有完成，但這台電腦已經有可以用的 WSL 3.0.1.0，繼續安裝。");
    expect(out).toContain("RESULT=usable LOG=wsl.exe --update | wsl.exe --update --web-download\n");
  });
  it("a rate limit from web-download still tries the GitHub redirect without the API", () => {
    const out = caseOut(results, "rate-limit-wsl");
    expect(out).toContain(`RESULT=updated LOG=${update} | ${lookup} | ${source("3.1.7", "x64")} | verify Authenticode | msiexec\n`);
  });
  it("the MSI fallback refused by GitHub (403) or timing out: the matching plain reason, and failed", () => {
    const limited = caseOut(results, "msi-rate-limited");
    expect(limited).toContain("GitHub 暫時限制了這個網路的下載次數");
    expect(limited).toContain(`RESULT=failed LOG=${update} | ${lookup} | ${backup("x64")}\n`);
    const slow = caseOut(results, "msi-timeout");
    expect(slow).toContain("連不上 GitHub（逾時、連線失敗，或被防火牆擋住）。");
    expect(slow).toContain("RESULT=failed");
  });
  it("builds the official URL from the discovered release and keeps the MSI reboot outcomes", () => {
    expect(caseOut(results, "msi-ok")).toContain(`RESULT=updated LOG=${update} | ${lookup} | ${source("3.1.7", "x64")} | verify Authenticode | msiexec\n`);
    expect(caseOut(results, "msi-reboot")).toContain("RESULT=reboot");
    expect(caseOut(results, "msi-verify")).toContain("RESULT=verify-reboot");
  });
  it("cleans up if Windows cannot start MSI and does not try a second installer", () => {
    const out = caseOut(results, "msi-launch-error");
    expect(out).toContain("Windows 無法啟動 WSL 安裝程式。請再執行一次 AgEnD 安裝程式。");
    expect(out).toContain(`RESULT=failed LOG=${update} | ${lookup} | ${source("3.1.7", "x64")} | verify Authenticode | msiexec\n`);
  });
  it("a malformed or old file version still takes the update path", () => {
    expect(caseOut(results, "version-1.9.9")).toContain("RESULT=updated");
    expect(caseOut(results, "version-garbage")).toContain("RESULT=updated");
  });
  it.each([["x64", "3.1.7"], ["arm64", "3.0.5"]])("verifies the pinned %s backup before MSI install", (arch, tag) => {
    const out = caseOut(results, `backup-${arch}`);
    expect(out).toContain(`RESULT=updated LOG=${update} | ${lookup} | ${source(tag, arch)} | ${backup(arch)} | verify SHA256 | verify Authenticode | msiexec\n`);
  });
  it.each(["bad-redirect", "stale-redirect"])("does not download the invalid GitHub target (%s)", name => {
    expect(caseOut(results, name)).toContain(`RESULT=updated LOG=${update} | ${lookup} | ${backup("x64")} | verify SHA256 | verify Authenticode | msiexec\n`);
  });
  it("refuses and cleans up an unverified backup MSI before executing it", () => {
    const out = caseOut(results, "hash-mismatch");
    expect(out).toContain("備用來源下載的檔案沒有通過驗證，所以沒有用它安裝 WSL。請確認網路連線後，再執行安裝程式。");
    expect(out).toContain(`RESULT=failed LOG=${update} | ${lookup} | ${source("3.1.7", "x64")} | ${backup("x64")} | verify SHA256\n`);
  });
  it.each([
    ["invalid-github-signature", false],
    ["wrong-backup-signer", true],
    ["quoted-backup-signer", true],
    ["signature-command-fails", false],
  ])("refuses and cleans up an MSI without a valid Microsoft signature (%s)", (name, usesBackup) => {
    const out = caseOut(results, name);
    const fallback = usesBackup ? ` | ${backup("x64")} | verify SHA256` : "";
    expect(out).toContain("下載的 WSL 安裝檔沒有微軟的有效簽章，所以沒有安裝。請再執行一次 AgEnD 安裝程式。");
    expect(out).toContain(`RESULT=failed LOG=${update} | ${lookup} | ${source("3.1.7", "x64")}${fallback} | verify Authenticode\n`);
  });
});
