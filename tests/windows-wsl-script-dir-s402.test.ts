/**
 * S-402 (M-4545 P1-2 item 2): install-agend.ps1 must stage root WSL step scripts in a fresh
 * per-run GUID folder under ProgramData (created new, never reusing a pre-created shared folder)
 * and remove that folder when the run ends (while preserving an unconfirmed PENDING_WSL_CANCEL
 * receipt until Assert-NoPendingWslCancellation confirms closure).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildBatch, caseOut, psq, runBatch, type BatchResults, type PsCase } from "./support/installer-ps-batch-b.js";
import { extractInstallerPrelude, extractPsFunction } from "./support/installer-ps-extract.js";

const installer = resolve("website/public/install-agend.ps1");
const source = readFileSync(installer, "utf8");
const pwsh = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "1"], { timeout: 60_000 }).status === 0;

function header(batch: string): string {
  return `$UBUNTU_DISTRO = 'AgEnD'; $AGEND_USER = 'root'; $ProgressFile = ''
$INSTALL_LOG_MAX_BYTES = 5MB
function Read-Host { throw 'No terminal prompt allowed' }
function wsl { throw 'Unstubbed WSL forbidden' }
function ConvertTo-WslScriptPath([string]$File, [string]$Distro = $UBUNTU_DISTRO) { return ('/mnt/c/' + [IO.Path]::GetFileName($File)) }
function Use-Case([string]$name) {
  $d = Join-Path ${psq(batch)} $name
  New-Item -ItemType Directory -Path $d -Force | Out-Null
  $env:ProgramData = $d
  $script:WslScriptDir = $null
  $script:InstallLog = Join-Path $d 'install.log'; $script:InstallLogFull = $false
  return $d
}`;
}

function cases(batch: string): PsCase[] {
  return [
    {
      name: "guid-dir-ignores-shared",
      body: `$d = Use-Case 'guid-dir-ignores-shared'
$shared = Join-Path $d 'AgEnD-install'
New-Item -ItemType Directory -Path $shared -Force | Out-Null
$canary = Join-Path $shared 'attacker.sh'
[IO.File]::WriteAllText($canary, 'echo pwn')
$f1, $w1 = New-WslScriptFile 'echo one'
$f2, $w2 = New-WslScriptFile 'echo two'
$dir1 = Split-Path -Parent $f1
$dir2 = Split-Path -Parent $f2
Remove-WslScriptDir
@{ dir1 = $dir1; dir2 = $dir2; same = ($dir1 -eq $dir2); dirGone = (-not (Test-Path -LiteralPath $dir1)); canaryIntact = (Test-Path -LiteralPath $canary) } | ConvertTo-Json -Compress`,
    },
    {
      name: "refuses-precreated-collision",
      body: `$d = Use-Case 'refuses-precreated-collision'
$fixed = 'AgEnD-install-11111111111111111111111111111111'
$pre = Join-Path $d $fixed
New-Item -ItemType Directory -Path $pre -Force | Out-Null
function New-WslScriptDirName { return $fixed }
$err = $null
try { $null = New-WslScriptFile 'echo never' } catch { $err = $_.Exception.Message }
@{ err = $err; count = @(Get-ChildItem -LiteralPath $pre -Force).Count } | ConvertTo-Json -Compress`,
    },
    {
      name: "two-runs-distinct-dirs",
      body: `$d = Use-Case 'two-runs-distinct-dirs'
$f1, $null = New-WslScriptFile 'echo run1'
$dir1 = Split-Path -Parent $f1
Remove-WslScriptDir
$f2, $null = New-WslScriptFile 'echo run2'
$dir2 = Split-Path -Parent $f2
$dir1GoneBefore = -not (Test-Path -LiteralPath $dir1)
Remove-WslScriptDir
@{ dir1 = $dir1; dir2 = $dir2; distinct = ($dir1 -ne $dir2); dir1Gone = $dir1GoneBefore; dir2Gone = (-not (Test-Path -LiteralPath $dir2)) } | ConvertTo-Json -Compress`,
    },
    {
      name: "pending-cancel-preserved-then-cleaned",
      body: `$d = Use-Case 'pending-cancel-preserved-then-cleaned'
$ProgressFile = Join-Path $d 'progress'
$f1, $null = New-WslScriptFile 'echo long-step'
$dir1 = Split-Path -Parent $f1
$cancel = "$f1.cancel"
[IO.File]::WriteAllText($cancel, 'cancel')
[IO.File]::WriteAllText("$cancel.boot", '11111111-1111-1111-1111-111111111111')
@('STAGE_1_DONE', "PENDING_WSL_CANCEL=$cancel") | Set-Content -LiteralPath $ProgressFile
Remove-WslScriptDir
$keptWhilePending = (Test-Path -LiteralPath $dir1) -and (Test-Path -LiteralPath $cancel)
# Next run confirms closure via .done receipt and cleans up both receipt files and the prior per-run folder.
[IO.File]::WriteAllText("$cancel.done", 'complete')
Assert-NoPendingWslCancellation
@{ keptWhilePending = $keptWhilePending; cleanedAfterConfirm = (-not (Test-Path -LiteralPath $dir1)); progress = [IO.File]::ReadAllText($ProgressFile).Trim() } | ConvertTo-Json -Compress`,
    },
  ];
}

describe("S-402 static checks", () => {
  it("never stages scripts in the reused shared AgEnD-install directory and wires Remove-WslScriptDir on exit", () => {
    const getDirFn = extractPsFunction(source, "Get-WslScriptDir");
    const newFileFn = extractPsFunction(source, "New-WslScriptFile");
    expect(source).not.toContain("Join-Path $env:ProgramData 'AgEnD-install'");
    expect(getDirFn).toContain("New-Item -ItemType Directory -Path $dir -ErrorAction Stop");
    expect(getDirFn).not.toMatch(/New-Item\s+-ItemType\s+Directory\b[^\n]*-Force/);
    expect(newFileFn).toContain("$dir = Get-WslScriptDir");
    expect(newFileFn).not.toMatch(/New-Item\s+-ItemType\s+Directory/);
    expect(source).toContain("function Remove-WslScriptDir");
    expect(source).toMatch(/\}\s*finally\s*\{\s*Remove-WslScriptDir\s*\}\s*$/);
  });
});

describe.skipIf(!pwsh)("S-402 with pwsh: per-run GUID staging folder", () => {
  let batch = "";
  let results: BatchResults = {};

  beforeAll(() => {
    batch = mkdtempSync(join(tmpdir(), "agend-s402-"));
    results = runBatch(batch, buildBatch(source, header(batch), cases(batch)), {
      HOME: batch, USERPROFILE: batch, TMPDIR: batch,
    }, 20_000);
  });
  afterAll(() => { if (batch) rmSync(batch, { recursive: true, force: true }); });

  it("parses the full website/public/install-agend.ps1 with zero PowerShell syntax errors", () => {
    const r = spawnSync("pwsh", [
      "-NoProfile", "-NonInteractive", "-Command",
      `$t = $null; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile(${psq(installer)}, [ref]$t, [ref]$e); if ($e.Count -gt 0) { $e | ForEach-Object { Write-Error $_.Message }; exit 1 }; Write-Output 'PARSE_OK'`,
    ], { encoding: "utf8", timeout: 20_000 });
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout.trim()).toBe("PARSE_OK");
  });

  it("creates one per-run GUID folder, ignores pre-created AgEnD-install, and removes it on cleanup", () => {
    const out = JSON.parse(caseOut(results, "guid-dir-ignores-shared"));
    expect(out.dir1).toMatch(/[\\/]AgEnD-install-[a-f0-9]{32}$/);
    expect(out.same).toBe(true);
    expect(out.dirGone).toBe(true);
    expect(out.canaryIntact).toBe(true);
  });

  it("refuses to reuse a pre-created folder matching the generated GUID name", () => {
    const out = JSON.parse(caseOut(results, "refuses-precreated-collision"));
    expect(out.err).toContain("Refusing to reuse existing installer step directory");
    expect(out.count).toBe(0);
  });

  it("allocates distinct GUID folders across separate runs and removes each", () => {
    const out = JSON.parse(caseOut(results, "two-runs-distinct-dirs"));
    expect(out.dir1).toMatch(/[\\/]AgEnD-install-[a-f0-9]{32}$/);
    expect(out.dir2).toMatch(/[\\/]AgEnD-install-[a-f0-9]{32}$/);
    expect(out.distinct).toBe(true);
    expect(out.dir1Gone).toBe(true);
    expect(out.dir2Gone).toBe(true);
  });

  it("preserves an unconfirmed PENDING_WSL_CANCEL folder until Assert-NoPendingWslCancellation confirms closure", () => {
    const out = JSON.parse(caseOut(results, "pending-cancel-preserved-then-cleaned"));
    expect(out.keptWhilePending).toBe(true);
    expect(out.cleanedAfterConfirm).toBe(true);
    expect(out.progress).toBe("STAGE_1_DONE");
  });

  it.each([
    ["normal", "Write-Output 'DONE'", 0],
    ["exit-0", "exit 0", 0],
    ["exit-1", "exit 1", 1],
    ["throw", "throw 'boom'", 1],
  ] as const)("removes the per-run folder on script exit (%s)", (mode, action, expectedCode) => {
    const runDir = join(batch, `exit-${mode}`);
    mkdirSync(runDir, { recursive: true });
    const scriptPath = join(runDir, "run.ps1");
    const prelude = extractInstallerPrelude(source);
    writeFileSync(scriptPath, [
      "$ErrorActionPreference = 'Stop'",
      prelude,
      "$UBUNTU_DISTRO = 'AgEnD'; $ProgressFile = ''",
      "function ConvertTo-WslScriptPath([string]$File, [string]$Distro = $UBUNTU_DISTRO) { return ('/mnt/c/' + [IO.Path]::GetFileName($File)) }",
      "trap { exit 1 }",
      "try {",
      "  $f, $null = New-WslScriptFile 'echo hi'",
      "  Write-Output ('CREATED=' + (Split-Path -Parent $f))",
      "  Remove-Item -LiteralPath $f -Force",
      `  ${action}`,
      "} finally {",
      "  Remove-WslScriptDir",
      "}",
    ].join("\n"));
    const r = spawnSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", scriptPath], {
      encoding: "utf8",
      timeout: 20_000,
      env: { ...process.env, ProgramData: runDir, HOME: runDir, USERPROFILE: runDir, TMPDIR: runDir },
    });
    expect(r.status, r.stderr).toBe(expectedCode);
    const created = /CREATED=(.+)/.exec(r.stdout)?.[1]?.trim();
    expect(created).toMatch(/[\\/]AgEnD-install-[a-f0-9]{32}$/);
    expect(existsSync(created!)).toBe(false);
    expect(readdirSync(runDir).filter(n => n.startsWith("AgEnD-install"))).toEqual([]);
  });
});
