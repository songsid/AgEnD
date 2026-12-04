param([Parameter(Mandatory=$true)][string]$Directory, [switch]$RuntimeProfile, [switch]$Installer)
$ErrorActionPreference = 'Stop'
# Existing Runtime profiles are verification-only: a parent DACL rewrite can alter unrelated descendants.
# The creation overload supplies the private DACL to newly created directories, not after their creation.
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
function New-PrivateAcl {
 $value = New-Object Security.AccessControl.DirectorySecurity
 $value.SetAccessRuleProtection($true,$false)
 $value.SetOwner($user)
 foreach ($sid in @($user,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
  $value.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
 }
 return $value
}
if ($RuntimeProfile) {
 $allowed = @($user.Value,'S-1-5-18','S-1-5-32-544') # Local administrators already control this Windows user; ordinary users are never allowed.
 $watch = [Diagnostics.Stopwatch]::StartNew()
 function Real-Entry($entry) {
  if ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Runtime profile contains a reparse point' }
 }
 function Refuse-Principal([string]$sid,[string]$message,[int]$distance = -1,[int]$mask = 0) {
  $name = $sid
  try {
   $resolved = [Security.Principal.SecurityIdentifier]::new($sid).Translate([Security.Principal.NTAccount]).Value
   if ($resolved.Length -le 256 -and $resolved -notmatch '[\p{C}]') { $name = $resolved }
  } catch { }
  if ($Installer) {
   $failure = [InvalidOperationException]::new($message)
   $failure.Data['AgEnDAclPrincipal'] = $name
   throw $failure
  }
  $encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($name))
  if ($distance -ge 0 -and $mask -gt 0) {
   [Console]::Out.WriteLine(('AGEND_RUNTIME_ANCESTOR_ACL {0} {1} {2}' -f $distance,$mask,$encoded))
  } else {
   [Console]::Out.WriteLine(('AGEND_RUNTIME_PROFILE_PRINCIPAL {0}' -f $encoded))
  }
  throw $message
 }
 function Private-Entry($entry) {
  Real-Entry $entry
  $security = $entry.GetAccessControl([Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner)
  $owner = $security.GetOwner([Security.Principal.SecurityIdentifier]).Value
  # Elevated Windows writes may use the Administrators default owner. That principal is already trusted by the DACL policy.
  if ($owner -notin $allowed) { Refuse-Principal $owner 'Runtime profile has a different owner' }
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(),0)
  if (-not ($raw.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclPresent) -or $null -eq $raw.DiscretionaryAcl) { throw 'Runtime profile has no private DACL' }
  foreach ($rule in $security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
   if ($rule.AccessControlType -eq [Security.AccessControl.AccessControlType]::Allow -and $rule.IdentityReference.Value -notin $allowed) { Refuse-Principal $rule.IdentityReference.Value 'Runtime profile is shared with another Windows principal' }
  }
 }
 # A checked private leaf is insufficient if another account can replace an ancestor after this check.
 $ancestorAllowed = @($allowed)
 try { $ancestorAllowed += ([Security.Principal.NTAccount]::new('NT SERVICE','TrustedInstaller')).Translate([Security.Principal.SecurityIdentifier]).Value } catch { }
 $namespaceWrite = [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::Delete -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership -bor [Security.AccessControl.FileSystemRights]::WriteData -bor [Security.AccessControl.FileSystemRights]::WriteAttributes -bor [Security.AccessControl.FileSystemRights]::WriteExtendedAttributes -bor 0x50000000 # Unmapped GENERIC_ALL / GENERIC_WRITE are mutable too.
 # On an ordinary directory, WriteData and WriteAttributes can affect reparse points.
 # A verified volume root with a checked, existing child has no replaceable parent
 # entry and cannot become a reparse point while nonempty. Keep all other checks.
 $rootControl = [Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor [Security.AccessControl.FileSystemRights]::ChangePermissions -bor [Security.AccessControl.FileSystemRights]::TakeOwnership -bor 0x50000000

 function Get-VerifiedVolumeDevice([string]$rootPath,[string]$existingPath,$rootAcl) {
  if ($rootPath -cnotmatch '^[a-zA-Z]:\\$' -or $existingPath -eq $rootPath) { return $null }
  if (-not ('AgEnD.RuntimeNtfsVolume' -as [type])) {
   Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace AgEnD {
 public static class RuntimeNtfsVolume {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  private static extern uint GetDriveTypeW(string root);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  private static extern uint QueryDosDeviceW(string drive, StringBuilder target, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  private static extern bool GetVolumePathNameW(string path, StringBuilder root, uint size);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
      IntPtr security, uint disposition, uint flags, IntPtr template);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  private static extern bool GetVolumeInformationByHandleW(SafeFileHandle handle, IntPtr name, uint nameSize,
      out uint serial, out uint maxComponentSize, out uint flags, StringBuilder fileSystem, uint fileSystemSize);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
  private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint size, uint flags);

  private static SafeFileHandle OpenDirectory(string path) {
   // FILE_READ_ATTRIBUTES, share read/write/delete, OPEN_EXISTING, FILE_FLAG_BACKUP_SEMANTICS.
   return CreateFileW(path, 0x80, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
  }

  private static string FinalDevicePath(SafeFileHandle handle) {
   var output = new StringBuilder(32768);
   // FILE_NAME_NORMALIZED | VOLUME_NAME_NT
   uint length = GetFinalPathNameByHandleW(handle, output, (uint)output.Capacity, 2);
   return length > 0 && length < (uint)output.Capacity ? output.ToString() : null;
  }

  public static string VerifyRoot(string root, string existing) {
   var mappedRoot = new StringBuilder(32768);
   if (GetDriveTypeW(root) != 3 ||
       !GetVolumePathNameW(existing, mappedRoot, (uint)mappedRoot.Capacity) ||
       !String.Equals(root, mappedRoot.ToString(), StringComparison.OrdinalIgnoreCase)) return null;
   var target = new StringBuilder(32768);
   if (QueryDosDeviceW(root.Substring(0, 2), target, (uint)target.Capacity) == 0) return null;
   string device = target.ToString().Split('\0')[0];
   if (!Regex.IsMatch(device, @"\A\\Device\\HarddiskVolume[0-9]+\z", RegexOptions.IgnoreCase)) return null;
   using (var handle = OpenDirectory(root)) {
    uint serial, maxComponentSize, flags;
    var fileSystem = new StringBuilder(32);
    if (handle.IsInvalid ||
        !GetVolumeInformationByHandleW(handle, IntPtr.Zero, 0, out serial, out maxComponentSize,
                                       out flags, fileSystem, (uint)fileSystem.Capacity) ||
        !String.Equals(fileSystem.ToString(), "NTFS", StringComparison.OrdinalIgnoreCase)) return null;
    string path = FinalDevicePath(handle);
    if (!String.Equals(path, device, StringComparison.OrdinalIgnoreCase) &&
        !String.Equals(path, device + @"\", StringComparison.OrdinalIgnoreCase)) return null;
   }
   return MatchesPath(device, existing) ? device : null;
  }

  // Returns the disallowed rights, or -1 if the raw ACL cannot prove the exception.
  public static int RootAclBlock(RawAcl acl, string[] trusted, int namespaceWrite, out string principal) {
   principal = null;
   bool sawModify = false;
   foreach (GenericAce entry in acl) {
    if (entry.AceType != AceType.AccessAllowed && entry.AceType != AceType.AccessDenied) return -1;
    if (entry.AceType == AceType.AccessDenied || (entry.AceFlags & AceFlags.InheritOnly) != 0) continue;
    var ace = entry as CommonAce;
    if (ace == null) return -1;
    if (Array.IndexOf(trusted, ace.SecurityIdentifier.Value) >= 0) continue;
    int matched = ace.AccessMask & namespaceWrite;
    if (matched == 0) continue;
    // NTFS maps GenericWrite to concrete Write rights. None of its subsets qualify.
    if ((ace.AccessMask & ~(int)FileSystemRights.Synchronize) != (int)FileSystemRights.Modify) {
     principal = ace.SecurityIdentifier.Value;
     return matched;
    }
    sawModify = true;
   }
   return sawModify ? 0 : -1;
  }

  public static bool MatchesPath(string device, string path) {
   using (var handle = OpenDirectory(path)) {
    if (handle.IsInvalid) return false;
    string resolved = FinalDevicePath(handle);
    return resolved != null && resolved.StartsWith(device + @"\", StringComparison.OrdinalIgnoreCase) &&
           String.Equals(path.Substring(2), resolved.Substring(device.Length), StringComparison.Ordinal);
   }
  }
 }
}
'@
  }
  [string]$principal = ''
  $rootBlock = [AgEnD.RuntimeNtfsVolume]::RootAclBlock($rootAcl,[string[]]$ancestorAllowed,[int]$namespaceWrite,[ref]$principal)
  if ($rootBlock -ne 0) { return @{ blocked = $rootBlock; principal = $principal } }
  return @{ device = [AgEnD.RuntimeNtfsVolume]::VerifyRoot($rootPath,$existingPath) }
 }
 function Stable-Ancestor($entry,[int]$distance,[string]$existingPath) {
  Real-Entry $entry
  $security = $entry.GetAccessControl([Security.AccessControl.AccessControlSections]::Access -bor [Security.AccessControl.AccessControlSections]::Owner)
  $owner = $security.GetOwner([Security.Principal.SecurityIdentifier]).Value
  if ($owner -notin $ancestorAllowed) { Refuse-Principal $owner 'Runtime profile ancestor has an untrusted owner' }
  $raw = [Security.AccessControl.RawSecurityDescriptor]::new($security.GetSecurityDescriptorBinaryForm(),0)
  if (-not ($raw.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclPresent) -or $null -eq $raw.DiscretionaryAcl) { throw 'Runtime profile ancestor has no private namespace ACL' }
  $blockedMask = $null
  $blockedSid = $null
  foreach ($rule in $security.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
   if ($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
       ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -or
       $rule.IdentityReference.Value -in $ancestorAllowed) { continue }
   $matched = $rule.FileSystemRights -band $namespaceWrite
   if ($matched) { $blockedMask = $matched; $blockedSid = $rule.IdentityReference.Value; break }
  }
  if ($null -eq $blockedMask) { return }
  if ($null -eq $entry.Parent -and $owner -ne $user.Value) {
   try { $proof = Get-VerifiedVolumeDevice $entry.FullName $existingPath $raw.DiscretionaryAcl } catch { $proof = $null }
   if ($proof.device) { return $proof.device }
   if ($proof.blocked -gt 0) { $blockedMask = $proof.blocked; $blockedSid = $proof.principal }
  }
  # The caller derives the path from the checked distance. Only the account name is encoded.
  Refuse-Principal $blockedSid 'Runtime profile ancestor can be replaced by another principal' $distance ([int]$blockedMask)
 }
 $full = [IO.Path]::GetFullPath($Directory)
 $missing = [Collections.Generic.Stack[string]]::new()
 for ($path = $full; -not (Test-Path -LiteralPath $path); $path = [IO.Path]::GetDirectoryName($path)) {
  if (-not $path) { throw 'Runtime profile has no real parent' }
  $missing.Push($path)
 }
 $distance = $missing.Count
 $verifiedDevice = $null
 for ($walk = Get-Item -LiteralPath $path -Force; $walk; $walk = $walk.Parent) {
  if ($walk -isnot [IO.DirectoryInfo]) { throw 'Runtime profile parent is not a directory' }
  $device = Stable-Ancestor $walk $distance $path
  if ($device) { $verifiedDevice = $device }
  $distance++
 }
 while ($missing.Count -gt 0) {
  $created = [IO.DirectoryInfo]::new($missing.Pop())
  $created.Create((New-PrivateAcl))
  $entry = Get-Item -LiteralPath $created.FullName -Force
  Private-Entry $entry
  $createdAcl = $entry.GetAccessControl()
  $createdRules = @($createdAcl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
  if (-not $createdAcl.AreAccessRulesProtected -or
      $createdAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $user.Value -or
      $createdRules.Count -ne 2 -or
      @($createdRules.IdentityReference.Value | Sort-Object -Unique).Count -ne 2 -or
      @($createdRules | Where-Object { $_.IdentityReference.Value -notin @($user.Value,'S-1-5-18') -or
          $_.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow -or
          $_.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl }).Count -ne 0) {
   throw 'New Runtime profile did not receive its private ACL'
  }
 }
 if ($verifiedDevice -and -not [AgEnD.RuntimeNtfsVolume]::MatchesPath($verifiedDevice,$full)) {
  throw 'Runtime profile path did not match its verified NTFS volume'
 }
 $root = Get-Item -LiteralPath $full -Force
 if (-not $root.PSIsContainer) { throw 'Runtime profile is not a directory' }
 $pending = [Collections.Generic.Stack[object]]::new(); $pending.Push($root); $count = 0
 while ($pending.Count -gt 0) {
  $entry = $pending.Pop(); $count++
  if ($count -gt 20000 -or $watch.ElapsedMilliseconds -gt 25000) { throw 'Runtime profile privacy check exceeded its limit' }
  Private-Entry $entry
  if ($entry.Attributes -band [IO.FileAttributes]::Directory) {
   foreach ($child in $entry.EnumerateFileSystemInfos()) {
    if ($count + $pending.Count -ge 20000 -or $watch.ElapsedMilliseconds -gt 25000) { throw 'Runtime profile privacy check exceeded its limit' }
    $pending.Push($child)
   }
  }
 }
 return
}
$entry = Get-Item -LiteralPath $Directory -Force
if (-not $entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Pane profile must be a real directory' }
$user = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = New-PrivateAcl
$ownedDirectory = [IO.DirectoryInfo]::new($Directory)
if ($ownedDirectory.GetAccessControl([Security.AccessControl.AccessControlSections]::Owner).GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $user.Value) { throw 'Pane profile has a different owner' }
$ownedDirectory.SetAccessControl($acl)
