param([Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Scope)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'local-pane-control.ps1')
. (Join-Path $PSScriptRoot 'local-pane-legacy.ps1')

function Read-LocalPaneBoot {
 $boot = [string](Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 10).LastBootUpTime.ToUniversalTime().Ticks
 if ($boot -cnotmatch '^\d{17,20}$') { throw 'local_pane_legacy_exit_unconfirmed' }
 return $boot
}

$payload = ([Console]::ReadLine() | ConvertFrom-Json).workspaces
if ($payload -isnot [array] -or $payload.Count -gt 1024 -or @($payload | Where-Object { $_ -isnot [string] }).Count) {
 throw 'Invalid local pane workspace inventory'
}

$selection = Open-LocalPaneControl $Scope
$legacyLock = $null
try {
 foreach ($workspace in $payload) {
  if ([AgEnD.LocalPanePaths]::WorkspaceOverlaps($selection.Profile,$selection.Root,$workspace)) {
   throw 'local_pane_workspace_overlap'
  }
 }
 $previous = Read-LocalPaneSelection $selection
 if ($previous -and $previous.phase -ceq 'spawning') { throw 'local_pane_layout_transition_unconfirmed' }
 if ($previous -and $previous.layout -ceq 'private') {
  [Console]::WriteLine('{"phase":"done","state":"private"}')
  return
 }

 $legacyRoot = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
 if (-not $legacyRoot -or [AgEnD.LocalPanePaths]::CanonicalDirectory($legacyRoot) -cne
     [AgEnD.LocalPanePaths]::CanonicalDirectory($env:LOCALAPPDATA)) { throw 'local_pane_legacy_exit_unconfirmed' }
 $legacy = Join-Path $legacyRoot ('AgEnD\pane-adapter\' + $Scope.Substring(0,16) + '\state\pane-host')
 $boot = Read-LocalPaneBoot
 $restart = $false
 if ($previous -and $previous.phase -ceq 'selecting') {
  # The durable selecting record held ordinary startup across the restart.
  if ($previous.boot -ceq $boot) {
   [Console]::WriteLine('{"phase":"done","state":"restart-required"}')
   return
  }
 } else {
  try { Assert-LocalPaneLegacyProcessesGone $Scope }
  catch {
   if ($_.Exception.Message -cne 'local_pane_legacy_exit_unconfirmed') { throw }
   $restart = $true
  }
  $verifiedLegacy = $true
  try { & $LocalPanePrivacyScript -Directory $legacy -RuntimeProfile -LocalPanePreflight }
  catch { $verifiedLegacy = $false }
  if ($verifiedLegacy -and -not $restart) {
   foreach ($file in @('runtime.lock','host.json')) {
    if ([AgEnD.LocalPanePaths]::KnownPathExists((Join-Path $legacy $file))) { throw 'local_pane_legacy_exit_unconfirmed' }
   }
  } elseif (-not $restart) {
   try { $legacyLock = [AgEnD.LocalPanePaths]::OpenExistingLegacyLock($legacy) }
   catch {
    # No proof can be imported from an unsafe legacy namespace. Record this
    # boot in the verified tree and wait for approved reboot or a later proof.
    $restart = $true
   }
  }
 }

 [Console]::WriteLine('{"phase":"prepared"}')
 if ([Console]::ReadLine() -cne 'commit') { throw 'local_pane_selection_cancelled' }
 if (-not $restart -and -not ($previous -and $previous.phase -ceq 'selecting')) {
  Assert-LocalPaneLegacyProcessesGone $Scope
 }
 $record = [pscustomobject]@{
  version=1; scope=$Scope; root=$selection.RootIdentity; generation=[Guid]::NewGuid().ToString('N')
  layout='private'; phase='stable'
 }
 if ($restart) {
  $record.layout = 'legacy'
  $record.phase = 'selecting'
  $record | Add-Member -NotePropertyName boot -NotePropertyValue $boot
 }
 Write-LocalPaneSelection $selection $record
 $state = if ($restart) { 'restart-required' } else { 'private' }
 [Console]::WriteLine(('{"phase":"done","state":"' + $state + '"}'))
} finally {
 if ($legacyLock) { $legacyLock.Dispose() }
 $selection.Lock.Dispose()
}
