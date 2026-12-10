param([Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Scope)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'local-pane-control.ps1')
. (Join-Path $PSScriptRoot 'local-pane-legacy.ps1')

$payload = ([Console]::ReadLine() | ConvertFrom-Json).workspaces
if ($payload -isnot [array] -or $payload.Count -gt 1024 -or @($payload | Where-Object { $_ -isnot [string] }).Count) {
 throw 'Invalid local pane workspace inventory'
}

$selection = Open-LocalPaneControl $Scope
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

 $boot = Read-LocalPaneBoot
 $bootChanged = $previous -and $previous.phase -ceq 'selecting' -and $previous.boot -cne $boot
 if ($previous -and $previous.phase -ceq 'selecting' -and -not $bootChanged) {
  [Console]::WriteLine('{"phase":"done","state":"restart-required"}')
  return
 }
 $restart = $false
 try { Assert-LocalPaneLegacyProcessesGone $Scope }
 catch {
  if ($_.Exception.Message -cne 'local_pane_legacy_exit_unconfirmed') { throw }
  $restart = -not $bootChanged
 }

 [Console]::WriteLine('{"phase":"prepared"}')
 if ([Console]::ReadLine() -cne 'commit') { throw 'local_pane_selection_cancelled' }
 if (-not $restart) {
  try { Assert-LocalPaneLegacyProcessesGone $Scope }
  catch {
   if (-not $bootChanged -or $_.Exception.Message -cne 'local_pane_legacy_exit_unconfirmed') { throw }
  }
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
 $selection.Lock.Dispose()
}
