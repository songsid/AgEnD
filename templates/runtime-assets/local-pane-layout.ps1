param(
 [Parameter(Mandatory=$true)][ValidatePattern('^[a-f0-9]{64}$')][string]$Scope,
 [Parameter(Mandatory=$true)][ValidateSet('Read','ReserveStart','ValidateStart','MountStart')][string]$Action,
 [ValidatePattern('^[a-f0-9]{32}$')][string]$Generation,
 [ValidatePattern('^[a-f0-9]{32}$')][string]$Operation
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
. (Join-Path $PSScriptRoot 'local-pane-control.ps1')

$selection = Open-LocalPaneControl $Scope
try {
 Invoke-LocalPaneLayout $selection $Action $Generation $Operation
} finally { $selection.Lock.Dispose() }
