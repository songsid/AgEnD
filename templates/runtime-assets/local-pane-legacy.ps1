# Read-only evidence for an unsafe legacy directory. Use only while the
# coordinator holds its supported-legacy-launch transition fence.
function Assert-LocalPaneLegacyProcessesGone([string]$Scope) {
 if ($Scope -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid local pane scope' }
 $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
 $short = $Scope.Substring(0,16)
 try { $processes = @(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe' OR Name = 'powershell.exe' OR Name = 'pwsh.exe'" -OperationTimeoutSec 10 -ErrorAction Stop) }
 catch {
  [Console]::Error.WriteLine("Local pane migration held: process inventory unavailable")
  throw 'local_pane_legacy_exit_unconfirmed'
 }
 foreach ($process in $processes) {
  if ($process.ProcessId -eq $PID) { continue }
  $command = ([string]$process.CommandLine).Replace('/','\')
  $image = ([string]$process.ExecutablePath).Replace('/','\')
  $combined = "$image $command"
  $reason = if ($combined -match ('(?i)\\AgEnD\\pane-adapter\\' + $short + '\\')) { 'legacy state path' }
    elseif ($combined -match ('(?i)\\AgEnD\\p\\' + $short + '\\')) { 'legacy staged path' }
    elseif ($combined -match '(?i)runtime-pane-(?:service|stdio|job-owner|worker)\.js|runtime-pane-job\.ps1') { 'unattributed pane process' }
    else { $null }
  # A readable, unrelated command needs no SID lookup. For an unreadable one,
  # do not infer absence from a missing command line or a failed owner query.
  if (-not $reason -and $command) { continue }
  try { $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -OperationTimeoutSec 5 -ErrorAction Stop }
  catch {
   [Console]::Error.WriteLine("Local pane migration held: PID $($process.ProcessId), owner lookup failed")
   throw 'local_pane_legacy_exit_unconfirmed'
  }
  if ($owner.ReturnValue -ne 0 -or -not $owner.Sid) {
   [Console]::Error.WriteLine("Local pane migration held: PID $($process.ProcessId), owner unavailable")
   throw 'local_pane_legacy_exit_unconfirmed'
  }
  if ($owner.Sid -ceq $sid) {
   if (-not $reason) { $reason = 'command line unavailable' }
   [Console]::Error.WriteLine("Local pane migration held: PID $($process.ProcessId), $reason")
   if ($command) { throw 'local_pane_legacy_busy' }
   throw 'local_pane_legacy_exit_unconfirmed'
  }
 }
}
