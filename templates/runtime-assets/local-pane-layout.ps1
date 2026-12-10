param(
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Scope,
 [Parameter(Mandatory=$true)][ValidateSet('Read','ReserveStart','ValidateStart','MountStart','ReleaseStart')][string]$Action,
 [ValidatePattern('^[a-f0-9]{32}$')][string]$Generation,
 [ValidatePattern('^[a-f0-9]{32}$')][string]$Operation,
 [ValidateRange(0,2147483647)][int]$ChildPid = 0
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'local-pane-control.ps1')

$selection = Open-LocalPaneControl $Scope
try {
 Invoke-LocalPaneLayout $selection $Action $Generation $Operation $ChildPid
} finally { $selection.Lock.Dispose() }
