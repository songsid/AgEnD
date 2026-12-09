# Windows-local durable root selection. Callers hold the returned handle for the
# whole read/check/write transaction and may never infer a fallback from errors.
. (Join-Path $PSScriptRoot 'local-pane-paths.ps1')
$LocalPanePrivacyScript = Join-Path $PSScriptRoot 'runtime-pane-private.ps1'

function Open-LocalPaneControl([string]$Scope) {
 if ($Scope -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid local pane scope' }
 $tokenProfile = [AgEnD.LocalPanePaths]::CurrentProfile()
 $root = Join-Path $tokenProfile 'AgEnD-Pane'
 $controlRoot = Join-Path $root 'control'
 $control = Join-Path $controlRoot $Scope
 # The Runtime guard creates missing directories with private ACLs and verifies
 # existing ones without rewriting them. A refused root never means legacy.
 & $LocalPanePrivacyScript -Directory $control -RuntimeProfile
 & $LocalPanePrivacyScript -Directory $controlRoot -RuntimeProfile
 $profilePath = [AgEnD.LocalPanePaths]::ExistingDirectory($tokenProfile)
 $rootPath = [AgEnD.LocalPanePaths]::ExistingDirectory($root)
 $controlPath = [AgEnD.LocalPanePaths]::ExistingDirectory($control)
 if (-not $profilePath -or -not $rootPath -or -not $controlPath -or
     -not $rootPath.StartsWith(($profilePath + '\'),[StringComparison]::OrdinalIgnoreCase) -or
     -not $controlPath.StartsWith(($rootPath + '\'),[StringComparison]::OrdinalIgnoreCase)) {
  throw 'Local pane control path identity is unconfirmed'
 }
 $rootIdentity = [AgEnD.LocalPanePaths]::IdentityOfExistingDirectory($root)
 $controlIdentity = [AgEnD.LocalPanePaths]::IdentityOfExistingDirectory($control)
 $lockIdentity = [AgEnD.LocalPanePaths]::IdentityOfExistingDirectory($controlRoot)
 $lockPath = Join-Path $controlRoot 'selector.lock'
 $lock = [IO.File]::Open($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
 try {
  Assert-LocalPaneControlIdentity $controlRoot $lockIdentity
  Assert-LocalPaneControlIdentity $control $controlIdentity
  return @{
   Scope = $Scope; Root = $root; RootIdentity = $rootIdentity; Profile = $tokenProfile
   Control = $control; ControlIdentity = $controlIdentity; Lock = $lock
  }
 } catch { $lock.Dispose(); throw }
}

function Assert-LocalPaneControlIdentity([string]$Path,[string]$Identity) {
 if ([AgEnD.LocalPanePaths]::IdentityOfExistingDirectory($Path) -cne $Identity) {
  throw 'Local pane control path changed'
 }
}

function Assert-LocalPaneSelectionRecord($Control,$Record) {
 if ($Record -isnot [pscustomobject]) { throw 'Invalid local pane selection' }
 $fields = @($Record.PSObject.Properties.Name | Sort-Object -CaseSensitive)
 $expected = 'generation,layout,phase,root,scope,version'
 if ($Record.phase -ceq 'spawning') { $expected = 'generation,layout,operation,phase,root,scope,version' }
 if ($Record.phase -ceq 'selecting') { $expected = 'boot,generation,layout,phase,root,scope,version' }
 if (($fields -join ',') -cne $expected -or
     $Record.version -isnot [ValueType] -or $Record.version -ne 1 -or
     $Record.scope -isnot [string] -or $Record.scope -cne $Control.Scope -or
     $Record.root -isnot [string] -or $Record.root -cne $Control.RootIdentity -or
     $Record.generation -isnot [string] -or $Record.generation -cnotmatch '^[a-f0-9]{32}$' -or
     $Record.layout -cnotin @('legacy','private') -or $Record.phase -cnotin @('stable','selecting','spawning') -or
     ($Record.phase -ceq 'selecting' -and ($Record.layout -cne 'legacy' -or $Record.boot -isnot [string] -or $Record.boot -cnotmatch '^\d{17,20}$')) -or
     ($Record.phase -ceq 'spawning' -and ($Record.operation -isnot [string] -or $Record.operation -cnotmatch '^[a-f0-9]{32}$'))) {
  throw 'Invalid local pane selection'
 }
}

function Read-LocalPaneSelection($Control) {
 Assert-LocalPaneControlIdentity $Control.Control $Control.ControlIdentity
 $path = Join-Path $Control.Control 'selection.json'
 try {
  $stream = [IO.File]::Open($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
 } catch [IO.FileNotFoundException] {
  Assert-LocalPaneControlIdentity $Control.Control $Control.ControlIdentity
  return $null
 }
 try {
  if ($stream.Length -lt 1 -or $stream.Length -gt 4096) { throw 'Invalid local pane selection size' }
  $reader = [IO.StreamReader]::new($stream,[Text.UTF8Encoding]::new($false,$true),$false)
  try { $record = $reader.ReadToEnd() | ConvertFrom-Json }
  finally { $reader.Dispose() }
 } finally { $stream.Dispose() }
 Assert-LocalPaneSelectionRecord $Control $record
 return $record
}

function Write-LocalPaneSelection($Control,$Record) {
 Assert-LocalPaneSelectionRecord $Control $Record
 Assert-LocalPaneControlIdentity $Control.Control $Control.ControlIdentity
 $destination = Join-Path $Control.Control 'selection.json'
 $temporary = Join-Path $Control.Control ('selection-' + [guid]::NewGuid().ToString('N') + '.tmp')
 $bytes = [Text.UTF8Encoding]::new($false,$true).GetBytes(($Record | ConvertTo-Json -Compress))
 try {
  $stream = [IO.File]::Open($temporary,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
  try { $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) }
  finally { $stream.Dispose() }
  Assert-LocalPaneControlIdentity $Control.Control $Control.ControlIdentity
  if ([IO.File]::Exists($destination)) { [IO.File]::Replace($temporary,$destination,$null) }
  else { [IO.File]::Move($temporary,$destination) }
 } finally { [IO.File]::Delete($temporary) }
}


# The caller holds the verified control handle during this state transition.
function Invoke-LocalPaneLayout($Selection,[string]$Action,[string]$Generation,[string]$Operation) {
 $record = Read-LocalPaneSelection $selection
 $state = Join-Path (Join-Path (Join-Path $selection.Root 's') $selection.Scope) 'state'
 switch ($Action) {
  'Read' {
   if ($record -and $record.phase -cne 'stable') { throw 'local_pane_layout_transition_unconfirmed' }
  }
  'ReserveStart' {
   if (-not $record -or $record.layout -cne 'private' -or $record.phase -cne 'stable' -or
       $record.generation -cne $Generation -or -not $Operation) { throw 'local_pane_layout_transition_unconfirmed' }
   # A concurrent host can finish mounting after the caller saw no descriptor.
   # Recheck its exact namespace under the same reservation lock.
   $paneHost = Join-Path $state 'pane-host'
   & $LocalPanePrivacyScript -Directory $paneHost -RuntimeProfile
   foreach ($file in @('host.json','runtime.lock')) {
    if ([AgEnD.LocalPanePaths]::KnownPathExists((Join-Path $paneHost $file))) {
     throw 'local_pane_layout_transition_unconfirmed'
    }
   }
   $record.phase = 'spawning'
   $record | Add-Member -NotePropertyName operation -NotePropertyValue $Operation
   Write-LocalPaneSelection $selection $record
  }
  { $_ -in @('ValidateStart','MountStart') } {
   if (-not $record -or $record.layout -cne 'private' -or $record.phase -cne 'spawning' -or
       $record.generation -cne $Generation -or $record.operation -cne $Operation) { throw 'local_pane_layout_transition_unconfirmed' }
   if ($Action -eq 'MountStart') {
    $record.phase = 'stable'
    $record.PSObject.Properties.Remove('operation')
    Write-LocalPaneSelection $selection $record
   }
  }
 }

 if (-not $record -or $record.layout -ceq 'legacy') {
  [Console]::WriteLine('{"layout":"legacy"}')
 } else {
  @{layout='private'; generation=$record.generation; state=$state} | ConvertTo-Json -Compress
 }
 }
