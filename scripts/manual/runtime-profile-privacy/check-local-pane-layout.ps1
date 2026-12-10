param(
 [Parameter(Mandatory=$true)][string]$PrivacyScript,
 [Parameter(Mandatory=$true)][string]$ScratchProfile,
 [Parameter(Mandatory=$true)][string]$ShortProfile
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'The layout fixture requires a hosted Windows runner' }
. (Join-Path (Split-Path -Parent $PrivacyScript) 'local-pane-control.ps1')
$root = Join-Path $ScratchProfile ('AgEnD-Pane-' + $PSVersionTable.PSEdition)
$control = Join-Path $root 'control'
& $PrivacyScript -Directory $control -RuntimeProfile -LocalPanePreflight
& $PrivacyScript -Directory $control -RuntimeProfile

function Assert-LayoutFixture($Value,[string]$Message) {
 if (-not $Value) { throw $Message }
}
function Assert-LayoutHeld([scriptblock]$Action,[string]$Message) {
 $held = $false
 try { & $Action | Out-Null }
 catch {
  if ($_.Exception.Message -cne 'local_pane_layout_transition_unconfirmed') { throw }
  $held = $true
 }
 Assert-LayoutFixture $held $Message
}
foreach ($workspace in @($ScratchProfile,$ScratchProfile.ToUpperInvariant(),$ShortProfile,(Split-Path -Parent $ScratchProfile),$root,(Join-Path $root 'Missing'))) {
 Assert-LayoutFixture ([AgEnD.LocalPanePaths]::WorkspaceOverlaps($ScratchProfile,$root,$workspace)) 'A workspace overlapping the pane root was admitted'
}
foreach ($workspace in @("$ScratchProfile.","$ScratchProfile ",("\\?\" + $ScratchProfile))) {
 $held = $false
 try { [void][AgEnD.LocalPanePaths]::WorkspaceOverlaps($ScratchProfile,$root,$workspace) } catch { $held = $true }
 Assert-LayoutFixture $held 'An ambiguous workspace spelling was admitted'
}
Assert-LayoutFixture (-not [AgEnD.LocalPanePaths]::WorkspaceOverlaps($ScratchProfile,$root,("$root-sibling"))) 'A sibling workspace falsely overlapped'

$script:fixtureBoot = '1' * 64
function Read-LocalPaneBoot { return $script:fixtureBoot }

$scope = 'a' * 64
$generation = 'b' * 32
$first = 'c' * 32
$second = 'd' * 32
$selection = @{
 Scope=$scope; Root=$root; RootIdentity=[AgEnD.LocalPanePaths]::IdentityOfExistingDirectory($root)
 Control=$control; ControlIdentity=[AgEnD.LocalPanePaths]::IdentityOfExistingDirectory($control)
}
$lock = [IO.File]::Open((Join-Path $control 'selector.lock'),[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
 Assert-LayoutFixture ($null -eq (Read-LocalPaneSelection $selection)) 'A fresh control root was not empty'
 $record = [pscustomobject]@{
  version=1; scope=$scope; root=$selection.RootIdentity; generation=$generation; layout='private'; phase='stable'
 }
 Write-LocalPaneSelection $selection $record
 $reserved = Invoke-LocalPaneLayout $selection 'ReserveStart' $generation $first | ConvertFrom-Json
 Assert-LayoutFixture ($reserved.generation -ceq $generation) 'The first reservation was lost'
 Assert-LayoutHeld { Invoke-LocalPaneLayout $selection 'ReserveStart' $generation $second } 'A second startup won the same reservation'
 Assert-LayoutHeld { Invoke-LocalPaneLayout $selection 'ValidateStart' $generation $second } 'A different nonce mounted the reserved host'
 Assert-LayoutHeld { Invoke-LocalPaneLayout $selection 'Read' } 'Discovery treated a spawning host as ready'
 Invoke-LocalPaneLayout $selection 'ValidateStart' $generation $first | Out-Null
 $paneHost = Join-Path $reserved.state 'pane-host'
 $runtimeLockPath = Join-Path $paneHost 'runtime.lock'
 Assert-LayoutFixture (-not [IO.File]::Exists($runtimeLockPath)) 'The empty fixture acquired a lock unexpectedly'
 [IO.File]::WriteAllText($runtimeLockPath,(@{pid=321;systemBootId=$fixtureBoot} | ConvertTo-Json -Compress))
 Invoke-LocalPaneLayout $selection 'ReleaseStart' $generation $second 321 | Out-Null
 Assert-LayoutHeld { Invoke-LocalPaneLayout $selection 'Read' } 'A different operation released the reservation'
 Assert-LayoutHeld { Invoke-LocalPaneLayout $selection 'ReleaseStart' $generation $first 123 } 'A different child released the reservation'
 Invoke-LocalPaneLayout $selection 'ReleaseStart' $generation $first 321 | Out-Null
 Assert-LayoutFixture (-not [IO.File]::Exists($runtimeLockPath)) 'The exited child lock was retained after exact release'
 Invoke-LocalPaneLayout $selection 'ReserveStart' $generation $second | Out-Null
 [IO.File]::WriteAllText($runtimeLockPath,(@{pid=456;systemBootId=$fixtureBoot} | ConvertTo-Json -Compress))
 $script:fixtureBoot = '2' * 64
 Invoke-LocalPaneLayout $selection 'Read' | Out-Null
 Invoke-LocalPaneLayout $selection 'ReserveStart' $generation $first | Out-Null
 Assert-LayoutFixture ([IO.File]::Exists($runtimeLockPath)) 'Reservation recovery removed a previous-boot artifact'
 [IO.File]::WriteAllText($runtimeLockPath,(@{pid=654;systemBootId=$fixtureBoot} | ConvertTo-Json -Compress))
 Invoke-LocalPaneLayout $selection 'MountStart' $generation $first | Out-Null
 Assert-LayoutHeld { Invoke-LocalPaneLayout $selection 'ReserveStart' $generation $second } 'A second startup ignored the mounted host lock'
 Assert-LayoutFixture ((Read-LocalPaneSelection $selection).phase -ceq 'stable') 'The exact mount did not publish a stable root'
} finally { $lock.Dispose() }
Write-Host "PowerShell $($PSVersionTable.PSVersion) local pane path and reservation cases passed"
