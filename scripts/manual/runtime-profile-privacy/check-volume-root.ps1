[CmdletBinding(DefaultParameterSetName='Volume')]
param(
 [Parameter(Mandatory=$true)][string]$PrivacyScript,
 [Parameter(Mandatory=$true, ParameterSetName='Volume')][string]$Work,
 [Parameter(Mandatory=$true, ParameterSetName='DirectChild')][string]$DirectChild
)
# Only the hosted Windows job calls this. Format only the partition of our disposable image.
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'The volume fixture requires a hosted Windows runner' }
if ($PSCmdlet.ParameterSetName -eq 'DirectChild') {
 # Compile the native helper before the installer call's budget starts.
 # Preflight runs the real ancestor checks and leaves the child absent.
 $warmup = [Diagnostics.Stopwatch]::StartNew()
 & $PrivacyScript -Directory $DirectChild -RuntimeProfile -LocalPanePreflight
 if (-not ('AgEnD.RuntimeNtfsVolume' -as [type])) { throw 'Volume preflight did not load the native verifier' }
 if (Test-Path -LiteralPath $DirectChild) { throw 'Volume preflight created the direct child' }
 Write-Host "PowerShell $($PSVersionTable.PSVersion) volume preflight: $($warmup.ElapsedMilliseconds) ms"
 $installer = [Diagnostics.Stopwatch]::StartNew()
 & $PrivacyScript -Directory $DirectChild -RuntimeProfile -Installer
 Write-Host "PowerShell $($PSVersionTable.PSVersion) volume installer: $($installer.ElapsedMilliseconds) ms"
 return
}
$image = Join-Path $Work 'runtime-root.vhd'
$commands = Join-Path $Work 'create-vhd.txt'
$admin = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$cases = 0
$substLetter = $null
$aliasCreated = $false
function Assert-RootFixture($value,[string]$message) { if (-not $value) { throw $message } }
function Sddl-RootFixture($path) {
 return ([IO.DirectoryInfo]::new($path)).GetAccessControl().GetSecurityDescriptorSddlForm('Access,Owner,Group')
}
function Set-FixtureAcl($path,[string]$extra,[Security.Principal.SecurityIdentifier]$owner = $admin) {
 $acl = [Security.AccessControl.DirectorySecurity]::new()
 $acl.SetSecurityDescriptorSddlForm(('O:' + $owner.Value + 'D:P(A;OICI;FA;;;BA)(A;OICI;FA;;;SY)(A;OICI;FA;;;' + $user.Value + ')' + $extra))
 ([IO.DirectoryInfo]::new($path)).SetAccessControl($acl)
}
function Assert-ProfileRefused([string]$fixturePath,[string]$expected,[string]$marker) {
 $outcome = & {
  $ErrorActionPreference = 'Continue'
  $priorNativeExitCode = $global:LASTEXITCODE
  try {
   $output = & powershell.exe -NoProfile -NonInteractive -File $PrivacyScript -Directory $fixturePath -RuntimeProfile 2>&1
   @{exitCode=$LASTEXITCODE; output=($output -join [Environment]::NewLine)}
  } finally { $global:LASTEXITCODE = $priorNativeExitCode }
 }
 Write-Host "Volume fixture $fixturePath expected $expected; exit=$($outcome.exitCode)"
 Assert-RootFixture ($outcome.exitCode -eq 1 -and $outcome.output -like $expected) "Wrong refusal for volume fixture: $($outcome.output)"
 if ($marker) {
  Assert-RootFixture (@($outcome.output -split '\r?\n' | Where-Object { $_ -cmatch ('^' + [regex]::Escape($marker) + ' [A-Za-z0-9+/=]+$') }).Count -eq 1) 'Unexpected ancestor or rights in fixture refusal'
 }
 Assert-RootFixture (-not (Test-Path -LiteralPath $fixturePath)) 'A refused fixture created a Runtime profile'
}
Assert-RootFixture (-not (Test-Path -LiteralPath $image)) 'The scratch image already exists'
Assert-RootFixture ($image -match '^[ -!#-~]+$') 'DiskPart requires a plain ASCII scratch path'
try {
 @("create vdisk file=`"$image`" maximum=64 type=expandable", "select vdisk file=`"$image`"", 'attach vdisk') |
  Set-Content -LiteralPath $commands -Encoding ASCII
 & diskpart.exe /s $commands | Out-Null
 Assert-RootFixture ($LASTEXITCODE -eq 0) 'Could not create and attach the scratch VHD'
 $attached = Get-DiskImage -ImagePath $image
 $disks = @($attached | Get-Disk)
 Assert-RootFixture ($attached.Attached -and $disks.Count -eq 1) 'Cannot identify the owned scratch disk'
 $disk = $disks[0]
 Assert-RootFixture (-not $disk.IsBoot -and -not $disk.IsSystem -and $disk.PartitionStyle -eq 'RAW' -and
                     [string]$disk.BusType -eq 'File Backed Virtual' -and $disk.Size -le 64MB) 'Scratch disk identity did not match'
 Initialize-Disk -InputObject $disk -PartitionStyle MBR | Out-Null
 $partition = New-Partition -DiskNumber $disk.Number -UseMaximumSize -AssignDriveLetter
 Assert-RootFixture ($partition.DriveLetter -match '^[D-Z]$' -and $partition.DiskNumber -eq $disk.Number) 'No isolated drive letter assigned'
 Format-Volume -Partition $partition -FileSystem NTFS -NewFileSystemLabel 'AgEnD-ACL-Fixture' -Confirm:$false | Out-Null
 $root = "$($partition.DriveLetter):\"
 $protectedChild = Join-Path $root 'Protected'
 $inheritingChild = Join-Path $root 'Inheriting'
 $rootModify = '(A;;0x1301bf;;;AU)'
 Set-FixtureAcl $root ($rootModify + '(A;OICIIO;0x1301bf;;;AU)')
 [IO.Directory]::CreateDirectory($protectedChild) | Out-Null
 Set-FixtureAcl $protectedChild ''
 [IO.Directory]::CreateDirectory($inheritingChild) | Out-Null
 $rootBefore = Sddl-RootFixture $root
 $childBefore = Sddl-RootFixture $protectedChild
 $safe = Join-Path $protectedChild 'Runtime'
 try {
  & $PrivacyScript -Directory $safe -RuntimeProfile
  & $PrivacyScript -Directory $safe -RuntimeProfile
 } catch {
  Write-Host $_.ScriptStackTrace
  throw
 }
 Assert-RootFixture (Test-Path -LiteralPath $safe -PathType Container) 'The verified root-only Modify fixture did not admit the protected path'
 Assert-RootFixture ((Sddl-RootFixture $protectedChild) -ceq $childBefore) 'The protected child DACL changed'
 Assert-RootFixture ((Sddl-RootFixture $root) -ceq $rootBefore) 'The admitted root DACL changed'
 $cases++
 Write-Host 'Volume fixture protected child admitted for creation and reuse; DACLs unchanged'

 $inherited = (Get-Item -LiteralPath $inheritingChild).GetAccessControl().GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
 Assert-RootFixture (@($inherited | Where-Object {
  $_.IdentityReference.Value -eq 'S-1-5-11' -and $_.IsInherited -and
  ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Delete)
 }).Count -gt 0) 'The child did not inherit Modify'
 $inheritingBefore = Sddl-RootFixture $inheritingChild
 Assert-ProfileRefused (Join-Path $inheritingChild 'Runtime') '*ancestor can be replaced*' 'AGEND_RUNTIME_ANCESTOR_ACL 1 65810'
 Assert-RootFixture ((Sddl-RootFixture $inheritingChild) -ceq $inheritingBefore) 'The inheriting child DACL changed'
 $cases++
 foreach ($edition in @('powershell.exe','pwsh.exe')) {
  $direct = Join-Path $root ('MissingFirstChild-' + $edition)
  & $edition -NoProfile -NonInteractive -File $PSCommandPath -PrivacyScript $PrivacyScript -DirectChild $direct
  Assert-RootFixture ($LASTEXITCODE -eq 0) "$edition refused a new direct child on the verified volume"
  $directAcl = ([IO.DirectoryInfo]::new($direct)).GetAccessControl()
  Assert-RootFixture ($directAcl.AreAccessRulesProtected -and
     $directAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $user.Value) "$edition created an unprotected direct child"
  Assert-RootFixture ((Sddl-RootFixture $root) -ceq $rootBefore) "$edition changed the volume root ACL"
  $cases++
 }

 # The paths and short-name change are confined to the verified disposable VHD.
 $fixtureProfile = Join-Path $protectedChild 'Local Pane Fixture Profile'
 [IO.Directory]::CreateDirectory($fixtureProfile) | Out-Null
 & fsutil.exe file setshortname $fixtureProfile 'AGENDP~1' | Out-Null
 Assert-RootFixture ($LASTEXITCODE -eq 0) 'Could not set the short name on the owned fixture directory'
 $shortProfile = Join-Path $protectedChild 'AGENDP~1'
 Assert-RootFixture (Test-Path -LiteralPath $shortProfile -PathType Container) 'The fixture short name does not resolve'
 foreach ($edition in @('powershell.exe','pwsh.exe')) {
  & $edition -NoProfile -NonInteractive -File (Join-Path $PSScriptRoot 'check-local-pane-layout.ps1') -PrivacyScript $PrivacyScript -ScratchProfile $fixtureProfile -ShortProfile $shortProfile
  Assert-RootFixture ($LASTEXITCODE -eq 0) "$edition failed the local pane layout fixture"
 }

 foreach ($right in @('0x40','0x40000','0x80000','GA','GW')) {
  Set-FixtureAcl $root "(A;;$right;;;AU)"
  Write-Host "Volume fixture root right $right"
  $before = Sddl-RootFixture $root
  Assert-ProfileRefused (Join-Path $root 'RefusedDirectChild') '*ancestor can be replaced*'
  Assert-RootFixture ((Sddl-RootFixture $root) -ceq $before) 'A refused root DACL changed'
  $cases++
 }

 Set-FixtureAcl $root $rootModify
 # Users is a synthetic ACL owner in this fixture. Use the system ACL tool with the elevated CI token.
 & icacls.exe $root /setowner '*S-1-5-32-545' | Out-Null
 Assert-RootFixture ($LASTEXITCODE -eq 0) 'Could not set the untrusted fixture owner'
 Assert-ProfileRefused (Join-Path $protectedChild 'RefusedOwner') '*ancestor has an untrusted owner*'
 $cases++
 Set-FixtureAcl $root $rootModify

 $aliasTarget = Join-Path $root 'AliasTarget'
 [IO.Directory]::CreateDirectory($aliasTarget) | Out-Null
 Set-FixtureAcl $aliasTarget $rootModify
 $aliasChild = Join-Path $aliasTarget 'Protected'
 [IO.Directory]::CreateDirectory($aliasChild) | Out-Null
 Set-FixtureAcl $aliasChild ''
 $used = @([IO.DriveInfo]::GetDrives() | ForEach-Object { $_.Name })
 $substLetter = @('Z','Y','X','W','V' | Where-Object { "${_}:\" -notin $used })[0]
 Assert-RootFixture ($substLetter) 'No free drive letter for the isolated SUBST fixture'
 & subst.exe "${substLetter}:" $aliasTarget
 Assert-RootFixture ($LASTEXITCODE -eq 0) 'Could not create the scratch SUBST alias'
 $aliasCreated = $true
 Assert-ProfileRefused "${substLetter}:\RefusedAlias" '*ancestor can be replaced*'
 $cases++
 # Model the observed system-drive grant on this VHD. No direct user or Administrators
 # ACE supplies add-subdirectory. Authenticated Users has only that creation right on the root.
 $systemStyle = [Security.AccessControl.DirectorySecurity]::new()
 $systemStyle.SetSecurityDescriptorSddlForm(('O:' + $admin.Value +
     'D:P(A;OICI;FA;;;SY)(A;;0x1600a9;;;BA)(A;OICI;0x1200a9;;;BU)(A;;0x4;;;AU)(A;OICIIO;0xe0010000;;;AU)'))
 ([IO.DirectoryInfo]::new($root)).SetAccessControl($systemStyle)
 $systemBefore = Sddl-RootFixture $root
 $volumeFallback = Join-Path $root ('AgEnD-Runtime-' + $user.Value)
 & $PrivacyScript -Directory $volumeFallback -RuntimeProfile -Installer
 $created = ([IO.DirectoryInfo]::new($volumeFallback)).GetAccessControl()
 Assert-RootFixture ($created.AreAccessRulesProtected) 'The system-style direct child inherited permissions'
 Assert-RootFixture ($created.GetOwner([Security.Principal.SecurityIdentifier]).Value -eq $user.Value) 'The system-style direct child is not owned by the installer user'
 Assert-RootFixture ((Sddl-RootFixture $root) -ceq $systemBefore) 'The system-style root ACL changed'
 Write-Host 'System-style root allowed protected per-user folder creation via Authenticated Users add-subdirectory'
 $cases++
 @{volumeRootCases=$cases;result='pass';scope='disposable NTFS VHD'} | ConvertTo-Json -Compress
} finally {
 if ($aliasCreated) { & subst.exe "${substLetter}:" /D }
 if (Test-Path -LiteralPath $image) {
  $attached = Get-DiskImage -ImagePath $image
  if ($attached.Attached) { Dismount-DiskImage -ImagePath $image | Out-Null }
  Remove-Item -LiteralPath $image -Force
 }
}
