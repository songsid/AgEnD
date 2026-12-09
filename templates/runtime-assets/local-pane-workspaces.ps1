$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'local-pane-paths.ps1')
$workspaces = ([Console]::ReadLine() | ConvertFrom-Json).workspaces
if ($workspaces -isnot [array] -or $workspaces.Count -gt 1024) { throw 'local_pane_workspace_unconfirmed' }
$tokenProfile = [AgEnD.LocalPanePaths]::CurrentProfile()
$root = Join-Path $tokenProfile 'AgEnD-Pane'
foreach ($workspace in $workspaces) {
 if ($workspace -isnot [string] -or [AgEnD.LocalPanePaths]::WorkspaceOverlaps($tokenProfile,$root,$workspace)) {
  throw 'local_pane_workspace_overlap'
 }
}
[Console]::WriteLine('local_pane_workspaces_ok')
