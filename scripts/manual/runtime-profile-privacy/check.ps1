param(
 [Parameter(Mandatory=$true)][string]$PrivacyScript,
 [Parameter(Mandatory=$true)][string]$ScratchParent,
 [string]$SharedScratchParent
)
# Run only in an owned Windows scratch directory. No CLI, account, connection or live Runtime is used.
$ErrorActionPreference = 'Stop'
$script = (Get-Item -LiteralPath $PrivacyScript).FullName
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
if ([IO.DriveInfo]::new([IO.Path]::GetPathRoot([IO.Path]::GetFullPath($ScratchParent))).DriveFormat -ne 'NTFS') { throw 'This proof requires owned NTFS scratch' }
# Hosted scratch prerequisites are logged separately from the product's bounded, path-free refusal.
for ($ancestor = Get-Item -LiteralPath $ScratchParent -Force; $ancestor; $ancestor = $ancestor.Parent) {
 $security = $ancestor.GetAccessControl()
 Write-Host ("Scratch ancestor " + $ancestor.FullName + " owner=" + $security.GetOwner([Security.Principal.SecurityIdentifier]).Value)
 foreach ($rule in $security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
  Write-Host ("  " + $rule.IdentityReference.Value + " " + $rule.AccessControlType + " " + $rule.FileSystemRights + " " + $rule.InheritanceFlags + " " + $rule.PropagationFlags)
 }
}
$work = Join-Path $ScratchParent ('agend-n7-' + [Guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($work) | Out-Null
$cases = 0; $negative = $null
function Assert($value,[string]$reason) { if (-not $value) { throw $reason } }
function Sddl($path) { return (Get-Item -LiteralPath $path).GetAccessControl().GetSecurityDescriptorSddlForm('Access,Owner,Group') }
function Refused($path) {
 $failed = $false
 try { & $script -Directory $path -RuntimeProfile } catch { $failed = $true }
 Assert $failed 'A shared profile was admitted'
}
try {
 # A shared parent is deliberate: its ACL must never be rewritten by the profile gate.
 $parent = Join-Path $work 'shared-parent'; [IO.Directory]::CreateDirectory($parent) | Out-Null
 $acl = [Security.AccessControl.DirectorySecurity]::new(); $acl.SetAccessRuleProtection($true,$false)
 foreach ($sid in @($user,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'),[Security.Principal.SecurityIdentifier]::new('S-1-1-0'))) {
  $rights = if ($sid.Value -eq 'S-1-1-0') { 'ReadAndExecute' } else { 'FullControl' }; $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$rights,'ContainerInherit,ObjectInherit','None','Allow'))
 }
 ([IO.DirectoryInfo]::new($parent)).SetAccessControl($acl); $parentBefore = Sddl $parent
 $fresh = Join-Path $parent 'fresh'
 & $script -Directory $fresh -RuntimeProfile
 $private = (Get-Item -LiteralPath $fresh).GetAccessControl()
 Assert $private.AreAccessRulesProtected 'New profile still inherits the shared ACL'
 $rules = @($private.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
 Assert ($rules.Count -eq 2) 'New profile did not retain exactly the user and SYSTEM grants'
 foreach ($rule in $rules) { Assert ($rule.IdentityReference.Value -in @($user.Value,'S-1-5-18')) 'New profile grants another principal' }
 Assert ((Sddl $parent) -ceq $parentBefore) 'A parent ACL was changed'; $cases++
 # Reusing the private directory is read-only.
 [IO.File]::WriteAllText((Join-Path $fresh 'connection.json'),'synthetic fixture, not a credential')
 $fileOwner = (Get-Item -LiteralPath (Join-Path $fresh 'connection.json')).GetAccessControl().GetOwner([Security.Principal.SecurityIdentifier]).Value
 Assert ($fileOwner -in @($user.Value,'S-1-5-18','S-1-5-32-544')) 'Synthetic state has an untrusted owner'
 Write-Host ("Private synthetic state owner=" + $fileOwner)
 Assert ([IO.File]::ReadAllText((Join-Path $fresh 'connection.json')) -ceq 'synthetic fixture, not a credential') 'The current user cannot read the private result'
 $before = Sddl $fresh; & $script -Directory $fresh -RuntimeProfile
 Assert ((Sddl $fresh) -ceq $before) 'An existing private ACL was rewritten'; $cases++
 # An existing shared directory, even empty, refuses instead of silently changing its ACL.
 $shared = Join-Path $parent 'existing-shared'; [IO.Directory]::CreateDirectory($shared) | Out-Null
 $before = Sddl $shared; Refused $shared
 Assert ((Sddl $shared) -ceq $before) 'An existing shared ACL was rewritten'; $cases++
 [IO.File]::WriteAllText((Join-Path $shared 'unrelated.txt'),'keep')
 Refused $shared
 Assert ([IO.File]::ReadAllText((Join-Path $shared 'unrelated.txt')) -ceq 'keep') 'Unrelated contents changed'; $cases++
 # A protected parent cannot hide an explicit broad file ACL (bypass-traverse case).
 $file = Join-Path $fresh 'connection.json'; $acl = (Get-Item -LiteralPath $file).GetAccessControl()
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),'Read','Allow'))
 ([IO.FileInfo]::new($file)).SetAccessControl($acl); $before = Sddl $file; Refused $fresh
 Assert ((Sddl $file) -ceq $before) 'An existing child ACL was rewritten'; $cases++
 $unsafe = Join-Path $work 'replaceable-parent'; [IO.Directory]::CreateDirectory($unsafe) | Out-Null
 $acl = (Get-Item -LiteralPath $unsafe).GetAccessControl()
 $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-1-0'),'DeleteSubdirectoriesAndFiles','Allow'))
 ([IO.DirectoryInfo]::new($unsafe)).SetAccessControl($acl); $before = Sddl $unsafe
 Refused (Join-Path $unsafe 'new-profile')
 Assert (-not (Test-Path -LiteralPath (Join-Path $unsafe 'new-profile'))) 'A profile was created under a replaceable parent'
 Assert ((Sddl $unsafe) -ceq $before) 'An unsafe ancestor ACL was rewritten'; $cases++
 # Model root ACEs on owned directories, never on the runner's actual drive roots.
 $rootFixtures = @(
  @{name='system-root-style'; ace='(A;OICI;0x1200a9;;;BU)(A;CI;0x4;;;BU)(A;CIIO;0x2;;;BU)'; mask=0},
  @{name='data-root-modify'; ace='(A;OICI;0x1301bf;;;AU)'; mask=65810},
  @{name='managed-root-create-file'; ace='(A;;0x2;;;AU)'; mask=2},
  @{name='managed-root-create-folder'; ace='(A;;0x4;;;AU)'; mask=0},
  @{name='managed-root-write-attributes'; ace='(A;;0x100;;;AU)'; mask=256},
  @{name='managed-root-write-dac'; ace='(A;;0x40000;;;AU)'; mask=262144},
  @{name='managed-root-write-owner'; ace='(A;;0x80000;;;AU)'; mask=524288}
 )
 foreach ($fixture in $rootFixtures) {
  $rootFixture = Join-Path $work $fixture.name
  [IO.Directory]::CreateDirectory($rootFixture) | Out-Null
  $fixtureAcl = [Security.AccessControl.DirectorySecurity]::new()
  $fixtureAcl.SetSecurityDescriptorSddlForm(('O:' + $user.Value + 'D:P(A;;FA;;;' + $user.Value + ')(A;;FA;;;SY)' + $fixture.ace))
  ([IO.DirectoryInfo]::new($rootFixture)).SetAccessControl($fixtureAcl)
  $before = Sddl $rootFixture
  $fixtureProfile = Join-Path $rootFixture 'profile'
  if ($fixture.mask -eq 0) {
   & $script -Directory $fixtureProfile -RuntimeProfile
   Assert (Test-Path -LiteralPath $fixtureProfile -PathType Container) "Fixture $($fixture.name) did not admit the profile"
  } else {
   # Test the actual subprocess protocol the CLI parses.
   $result = & {
    $ErrorActionPreference = 'Continue'
    $priorNativeExitCode = $global:LASTEXITCODE
    try {
     $output = & powershell.exe -NoProfile -NonInteractive -File $script -Directory $fixtureProfile -RuntimeProfile 2>$null
     @{output=$output; exitCode=$LASTEXITCODE}
    } finally {
     # Actions exits with the shell's last native status. Keep the expected failure local to this assertion.
     $global:LASTEXITCODE = $priorNativeExitCode
    }
   }
   Assert ($result.exitCode -eq 1) "Fixture $($fixture.name) unexpectedly passed"
   Assert (($result.output -join "`n") -cmatch "^AGEND_RUNTIME_ANCESTOR_ACL 1 $($fixture.mask) [A-Za-z0-9+/=]+$") "Fixture $($fixture.name) reported the wrong ancestor or rights"
   Assert (-not (Test-Path -LiteralPath $fixtureProfile)) "Fixture $($fixture.name) created a profile before refusal"
  }
  Assert ((Sddl $rootFixture) -ceq $before) "Fixture $($fixture.name) changed an ancestor ACL"
  $cases++
 }
 foreach ($generic in @('GA','GW')) {
  $unsafeGeneric = Join-Path $work ('generic-' + $generic); [IO.Directory]::CreateDirectory($unsafeGeneric) | Out-Null
  $genericAcl = [Security.AccessControl.DirectorySecurity]::new()
  $genericAcl.SetSecurityDescriptorSddlForm(('O:' + $user.Value + 'D:P(A;;FA;;;' + $user.Value + ')(A;;FA;;;SY)(A;;' + $generic + ';;;WD)'))
  ([IO.DirectoryInfo]::new($unsafeGeneric)).SetAccessControl($genericAcl); $before = Sddl $unsafeGeneric
  Refused (Join-Path $unsafeGeneric 'new-profile')
  Assert (-not (Test-Path -LiteralPath (Join-Path $unsafeGeneric 'new-profile'))) 'A generic-write/all ancestor was admitted'
  Assert ((Sddl $unsafeGeneric) -ceq $before) 'A generic ancestor ACL changed'; $cases++
 }
 # Use fixture SIDs with the reported ACE shapes. Only the named group is resolvable.
 $codexGrants = @(
  @{sid='S-1-5-32-545'; rights='0x1301bf'},
  @{sid='S-1-15-3-10001-10002-10003'; rights='FA'},
  @{sid='S-1-5-21-10001-10002-10003-1234'; rights='0x1301bf'},
  @{sid='S-1-5-21-20001-20002-20003-1234'; rights='0x1301bf'}
 )
 $scratchLocal = Join-Path $work 'scratch-local'; [IO.Directory]::CreateDirectory($scratchLocal) | Out-Null
 foreach ($grant in $codexGrants) {
  $fixtureAcl = [Security.AccessControl.DirectorySecurity]::new()
  $fixtureAcl.SetSecurityDescriptorSddlForm(('O:' + $user.Value + 'D:P(A;OICI;FA;;;' + $user.Value + ')(A;OICI;FA;;;SY)(A;OICI;' + $grant.rights + ';;;' + $grant.sid + ')'))
  ([IO.DirectoryInfo]::new($scratchLocal)).SetAccessControl($fixtureAcl)
  $before = Sddl $scratchLocal
  $proposed = Join-Path $scratchLocal 'agend-personal-runtime'
  $inherited = Join-Path $scratchLocal 'existing'
  [IO.Directory]::CreateDirectory($inherited) | Out-Null
  Assert (@((Get-Item -LiteralPath $inherited).GetAccessControl().GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object {
    $_.IsInherited -and $_.IdentityReference.Value -eq $grant.sid
  }).Count -eq 1) 'Fixture did not inherit the intended ACE'
  $expected = $grant.sid
  try { $expected = [Security.Principal.SecurityIdentifier]::new($grant.sid).Translate([Security.Principal.NTAccount]).Value } catch { }
  $reported = $null
  try { & $script -Directory $proposed -RuntimeProfile -Installer } catch { $reported = $_.Exception.Data['AgEnDAclPrincipal'] }
  Assert ($reported -ceq $expected) 'Installer did not name the blocking account or SID'
  Refused $inherited
  Assert (-not (Test-Path -LiteralPath $proposed)) 'Installer created a profile before proving the namespace'
  Assert ((Sddl $scratchLocal) -ceq $before) 'Installer changed the fixture parent ACL'
  Remove-Item -LiteralPath $inherited
  $cases++
 }
 $combinedAcl = [Security.AccessControl.DirectorySecurity]::new()
 $combinedGrants = ($codexGrants | ForEach-Object { '(A;OICI;' + $_.rights + ';;;' + $_.sid + ')' }) -join ''
 $combinedAcl.SetSecurityDescriptorSddlForm(('O:' + $user.Value + 'D:P(A;OICI;FA;;;' + $user.Value + ')(A;OICI;FA;;;SY)' + $combinedGrants))
 ([IO.DirectoryInfo]::new($scratchLocal)).SetAccessControl($combinedAcl)
 $before = Sddl $scratchLocal
 $combined = Join-Path $scratchLocal 'agend-personal-runtime'
 Refused $combined
 Assert (-not (Test-Path -LiteralPath $combined)) 'Combined ACL fixture created an unsafe profile'
 Assert ((Sddl $scratchLocal) -ceq $before) 'Combined fixture parent ACL changed'
 $cases++
 $alternate = Join-Path $work 'private-install'
 & $script -Directory $alternate -RuntimeProfile -Installer
 $alternateAcl = (Get-Item -LiteralPath $alternate).GetAccessControl()
 Assert ($alternateAcl.AreAccessRulesProtected -and @($alternateAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])).Count -eq 2) 'Alternate install did not get a private DACL'
 if (Get-Command pwsh.exe -ErrorAction SilentlyContinue) {
  $corePath = Join-Path $work 'private-install-core'
  & pwsh.exe -NoProfile -NonInteractive -File $script -Directory $corePath -RuntimeProfile -Installer
  Assert ($LASTEXITCODE -eq 0 -and (Get-Item -LiteralPath $corePath).GetAccessControl().AreAccessRulesProtected) 'PowerShell 7 did not create a protected directory'
  & pwsh.exe -NoProfile -NonInteractive -File $script -Directory $corePath -RuntimeProfile -Installer
  Assert ($LASTEXITCODE -eq 0) 'PowerShell 7 could not reuse a private directory'
  $coreDenied = Join-Path $scratchLocal 'refused-core'
  $coreBefore = Sddl $scratchLocal
  $output = & {
   $ErrorActionPreference = 'Continue'
   & pwsh.exe -NoProfile -NonInteractive -File $script -Directory $coreDenied -RuntimeProfile -Installer 2>&1
  }
  Assert ($LASTEXITCODE -eq 1 -and ($output -join ' ') -match 'ancestor can be replaced') 'PowerShell 7 did not report the unsafe ancestor'
  Assert (-not (Test-Path -LiteralPath $coreDenied) -and (Sddl $scratchLocal) -ceq $coreBefore) 'PowerShell 7 altered the refused hierarchy'
  $cases++
 }
 Write-Host 'Protected install and four inherited ACL shapes passed'
 $cases++
 # Exercise the shipped path selector with the real privacy check in the installer scope.
 $installerSource = [IO.Path]::GetFullPath((Join-Path ([IO.Path]::GetDirectoryName($script)) '..\runtime-install\install.ps1'))
 $ast = [System.Management.Automation.Language.Parser]::ParseFile($installerSource,[ref]$null,[ref]$null)
 $selector = $ast.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and
     $node.Name -in 'Get-PersonalInstallPath','Test-PersonalInstallOwner','Select-PersonalInstall'},$true)
 Assert (@($selector).Count -eq 3) 'Personal installer path functions missing'
 foreach ($fn in $selector) { . ([ScriptBlock]::Create($fn.Extent.Text)) }
 function Initialize-PersonalInstall([string]$Root) { & $script -Directory $Root -RuntimeProfile -Installer }
 function Model-SetupGrant([string]$path) {
  $acl = [Security.AccessControl.DirectorySecurity]::new()
  $acl.SetSecurityDescriptorSddlForm(('O:' + $user.Value + 'D:P(A;OICI;FA;;;' + $user.Value + ')(A;OICI;FA;;;SY)(A;OICI;0x1301bf;;;BU)'))
  ([IO.DirectoryInfo]::new($path)).SetAccessControl($acl)
  $rules = @((Get-Item -LiteralPath $path).GetAccessControl().GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  Assert (@($rules | Where-Object { $_.IdentityReference.Value -eq 'S-1-5-32-545' -and
     ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]::Delete) }).Count -gt 0) 'Fixture group grant was not applied'
 }
 $fixtureHome = Join-Path $work 'test-user'
 $fixtureLocal = Join-Path $fixtureHome 'AppData\Local'
 $fixtureDefault = Join-Path $fixtureLocal 'agend-personal-runtime'
 $fixtureAlternate = [IO.Path]::GetFullPath((Join-Path $work 'AgEnD-Runtime-synthetic-user'))
 [IO.Directory]::CreateDirectory($fixtureDefault) | Out-Null
 [IO.File]::WriteAllText((Join-Path $fixtureDefault 'old-state.txt'),'old fixture')
 Model-SetupGrant $fixtureLocal
 $localBefore = Sddl $fixtureLocal
 $defaultBefore = Sddl $fixtureDefault
 Refused $fixtureDefault
 $first = Select-PersonalInstall '' $fixtureLocal $fixtureHome $fixtureAlternate
 Write-Host ('Path selection fixture: returned=' + ($first | ConvertTo-Json -Compress) + ', expected=' + $fixtureAlternate)
 Assert ($first.root -ieq $fixtureAlternate -and $first.created) 'A refused default did not fall back outside the profile'
 Assert ((Get-Item -LiteralPath $fixtureAlternate).GetAccessControl().AreAccessRulesProtected) 'Fallback install inherited parent ACLs'
 Assert ((Sddl $fixtureLocal) -ceq $localBefore -and (Sddl $fixtureDefault) -ceq $defaultBefore) 'Fallback edited a refused ACL'
 Assert (-not (Test-Path -LiteralPath (Join-Path $fixtureAlternate 'old-state.txt'))) 'Fallback copied refused state'
 Assert ([IO.File]::ReadAllText((Join-Path $fixtureDefault 'old-state.txt')) -ceq 'old fixture') 'Fallback changed refused state'
 $cases++
 # Supply a separate safe primary to model a corrected location without editing the rejected ACL.
 $verifiedLocal = Join-Path $fixtureHome 'SafeLocalAppData'
 [IO.Directory]::CreateDirectory($verifiedLocal) | Out-Null
 $verifiedPrimary = Join-Path $verifiedLocal 'agend-personal-runtime'
 & $script -Directory $verifiedPrimary -RuntimeProfile -Installer
 $again = Select-PersonalInstall '' $verifiedLocal $fixtureHome $fixtureAlternate
 Assert ($again.root -ieq $fixtureAlternate -and -not $again.created) 'Renewal forgot the alternate after the primary became safe'
 $cases++
 Model-SetupGrant $fixtureAlternate
 $afterRefresh = Sddl $fixtureAlternate
 $principal = $null
 try { $null = Select-PersonalInstall '' $verifiedLocal $fixtureHome $fixtureAlternate } catch { $principal = $_.Exception.Data['AgEnDAclPrincipal'] }
 Assert ($principal -ceq [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545').Translate([Security.Principal.NTAccount]).Value) 'Later setup grant was not reported at the remembered alternate'
 Refused (Join-Path $fixtureAlternate 'connect\fixture\profile')
 Assert ((Sddl $fixtureAlternate) -ceq $afterRefresh) 'Renewal or reconnect changed a new grant'
 $cases++
 $bothHome = Join-Path $work 'both-refused'
 $bothLocal = Join-Path $bothHome 'AppData\Local'
 [IO.Directory]::CreateDirectory($bothLocal) | Out-Null
 Model-SetupGrant $bothHome
 $alternateParent = Join-Path $work 'refused-alternate-parent'
 [IO.Directory]::CreateDirectory($alternateParent) | Out-Null
 Model-SetupGrant $alternateParent
 $bothAlternate = Join-Path $alternateParent 'AgEnD-Runtime-synthetic-user'
 $alternateBefore = Sddl $alternateParent
 $bothBefore = Sddl $bothHome
 $denied = $false
 try { $null = Select-PersonalInstall '' $bothLocal $bothHome $bothAlternate } catch { $denied = [bool]$_.Exception.Data['AgEnDAclPrincipal'] }
 Assert ($denied -and -not (Test-Path -LiteralPath (Join-Path $bothLocal 'agend-personal-runtime')) -and
     -not (Test-Path -LiteralPath $bothAlternate)) 'Two unsafe paths did not fail closed'
 Assert ((Sddl $bothHome) -ceq $bothBefore -and (Sddl $alternateParent) -ceq $alternateBefore) 'Failed selection changed a parent ACL'
 $cases++
 $cleanHome = Join-Path $work 'clean-user'
 $cleanLocal = Join-Path $cleanHome 'AppData\Local'
 [IO.Directory]::CreateDirectory($cleanLocal) | Out-Null
 $cleanExpected = [IO.Path]::GetFullPath((Join-Path $cleanLocal 'agend-personal-runtime'))
 $clean = Select-PersonalInstall '' $cleanLocal $cleanHome ''
 Write-Host ('Safe primary fixture: returned=' + ($clean | ConvertTo-Json -Compress) + ', expected=' + $cleanExpected)
 Assert ($clean.root -ieq $cleanExpected -and $clean.created) 'A safe default should win on first install'
 $reserved = Join-Path $work 'AgEnD-Runtime-reserved-by-another-account'
 [IO.Directory]::CreateDirectory($reserved) | Out-Null
 $savedNativeExit = $global:LASTEXITCODE
 try {
  & icacls.exe $reserved /setowner '*S-1-5-32-545' | Out-Null
  Assert ($LASTEXITCODE -eq 0) 'Could not set the other owner in the scratch fixture'
 } finally { $global:LASTEXITCODE = $savedNativeExit }
 $reservedBefore = Sddl $reserved
 $primary = Select-PersonalInstall '' $cleanLocal $cleanHome $reserved
 Assert ($primary.root -ieq $clean.root -and -not $primary.created) 'A differently owned alternate blocked the safe primary'
 Assert ((Sddl $reserved) -ceq $reservedBefore) 'The other account directory ACL changed'
 $cases++
 Write-Host 'Personal install selection, alternate reuse, foreign-owner skip and later grant refusal passed'
 $cases++
 if ($SharedScratchParent) {
  # Hosted RUNNER_TEMP is genuinely shared; refusal here is a separate negative, not the positive fixture's precondition.
  $negative = Join-Path $SharedScratchParent ('agend-n7-shared-' + [Guid]::NewGuid().ToString('N'))
  $before = Sddl $SharedScratchParent; Refused $negative
  Assert (-not (Test-Path -LiteralPath $negative)) 'A profile was created under the shared hosted namespace'
  Assert ((Sddl $SharedScratchParent) -ceq $before) 'The hosted shared parent ACL changed'; $cases++
 }
 if ($SharedScratchParent -and $env:GITHUB_ACTIONS -eq 'true') {
  & (Join-Path $PSScriptRoot 'check-volume-root.ps1') -PrivacyScript $script -Work $work
 }
 Assert ((Sddl $parent) -ceq $parentBefore) 'Parent ACL changed after a refusal'
 @{cases=$cases;result='pass';scope='owned NTFS ACL only; no provider or Runtime'} | ConvertTo-Json -Compress
} finally {
 # Only the GUID directory created above is removed.
 if (Test-Path -LiteralPath $work) { Remove-Item -LiteralPath $work -Recurse -Force }
 if ($negative -and (Test-Path -LiteralPath $negative)) { Remove-Item -LiteralPath $negative -Recurse -Force }
}
