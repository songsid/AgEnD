# Shared Windows identity and path checks for selecting a local pane state root.
# Import this only from the trusted coordinator or bundle, never from a workspace.
if (-not ('AgEnD.LocalPanePaths' -as [type])) {
 Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;

namespace AgEnD {
 public static class LocalPanePaths {
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  private static extern SafeFileHandle CreateFileW(string path, uint access, uint share,
   IntPtr security, uint disposition, uint flags, IntPtr template);

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  private static extern uint GetFileAttributesW(string path);

  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  private static extern uint GetFinalPathNameByHandleW(SafeFileHandle handle, StringBuilder path, uint capacity, uint flags);

  [StructLayout(LayoutKind.Sequential)]
  private struct FileInformation {
   internal uint Attributes;
   internal System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
   internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
  }

  [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);

  [DllImport("userenv.dll", CharSet=CharSet.Unicode, ExactSpelling=true, SetLastError=true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool GetUserProfileDirectoryW(IntPtr token, StringBuilder path, ref uint capacity);

  [StructLayout(LayoutKind.Sequential)]
  private struct FileAttributeTagInfo {
   internal uint Attributes;
   internal uint ReparseTag;
  }

  [DllImport("kernel32.dll", ExactSpelling=true, SetLastError=true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool GetFileInformationByHandleEx(SafeFileHandle handle, int informationClass,
   out FileAttributeTagInfo information, uint size);

  private const uint DirectoryAttribute = 0x10;
  private const uint ReparseAttribute = 0x400;

  public static string CurrentProfile() {
   var path = new StringBuilder(1024);
   uint capacity = (uint)path.Capacity;
   using (var identity = WindowsIdentity.GetCurrent()) {
    if (!GetUserProfileDirectoryW(identity.Token, path, ref capacity))
     throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot resolve the Windows token profile");
   }
   var profile = path.ToString();
   var environment = Environment.GetEnvironmentVariable("USERPROFILE");
   var canonical = CanonicalDirectory(profile);
   if (CanonicalDirectory(environment) != canonical || ResolveExisting(profile) != canonical
       || ResolveExisting(environment) != canonical)
    throw new InvalidOperationException("Windows environment and token profiles differ");
   return profile;
  }

  // Resolve existing components by handle, so long names, drive aliases and case
  // compare on the same volume. Admit a missing tail only under a real ancestor.
  public static string CanonicalDirectory(string path) {
   return CanonicalDirectory(path, false);
  }

  public static string ExistingDirectory(string path) {
   return CanonicalDirectory(path, true);
  }

  private static string CanonicalDirectory(string path, bool existingOnly) {
   if (String.IsNullOrEmpty(path) || path.Length > 1024 || !Regex.IsMatch(path, "^[A-Za-z]:[\\\\/]"))
    throw new InvalidOperationException("Windows directory must use an absolute drive path");
   var normalized = path.Replace('/', '\\');
   var segments = normalized.Substring(3).TrimEnd('\\').Split(new[] { '\\' }, StringSplitOptions.RemoveEmptyEntries);
   string current = normalized.Substring(0, 3);
   var missing = new List<string>();
   string resolved = ResolveExisting(current);
   if (resolved == null) throw new InvalidOperationException("Windows directory drive is unavailable");
   foreach (var segment in segments) {
    if (segment.Length > 255 || segment.EndsWith(".", StringComparison.Ordinal) || segment.EndsWith(" ", StringComparison.Ordinal)
        || segment.IndexOfAny(Path.GetInvalidFileNameChars()) >= 0)
     throw new InvalidOperationException("Windows directory has an ambiguous component");
    if (missing.Count == 0) {
     current = Path.Combine(current, segment);
     var existing = ResolveExisting(current);
     if (existing != null) { resolved = existing; continue; }
    }
    missing.Add(segment);
   }
   if (existingOnly && missing.Count != 0) return null;
   foreach (var segment in missing) resolved = resolved.TrimEnd('\\') + "\\" + segment;
   return resolved;
  }

  public static string IdentityOfExistingDirectory(string path) {
   var canonical = ExistingDirectory(path);
   if (canonical == null) throw new InvalidOperationException("Windows directory identity is unavailable");
   return ResolveExisting(path, true);
  }

  private static string ResolveExisting(string path, bool includeIdentity = false) {
   using (var handle = CreateFileW(path, 0x80, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero)) {
    if (handle.IsInvalid) {
     int code = Marshal.GetLastWin32Error();
     if (code == 2 || code == 3) return null;
     throw new Win32Exception(code, "Windows directory identity is unavailable");
    }
    FileAttributeTagInfo attributes;
    if (!GetFileInformationByHandleEx(handle, 9, out attributes, (uint)Marshal.SizeOf(typeof(FileAttributeTagInfo))))
     throw new Win32Exception(Marshal.GetLastWin32Error(), "Windows directory attributes are unavailable");
    if ((attributes.Attributes & DirectoryAttribute) == 0 || (attributes.Attributes & ReparseAttribute) != 0)
     throw new InvalidOperationException("Windows directory is not a real directory");
    // VOLUME_NAME_GUID plus FILE_NAME_NORMALIZED. Use the same form for every input.
    var output = new StringBuilder(32768);
    uint size = GetFinalPathNameByHandleW(handle, output, (uint)output.Capacity, 1);
    if (size == 0) throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot canonicalize the Windows directory");
    var canonical = output.ToString();
    if (size >= (uint)output.Capacity || !canonical.StartsWith(@"\\?\Volume{", StringComparison.OrdinalIgnoreCase))
     throw new InvalidOperationException("Windows directory volume is unconfirmed");
    if (!includeIdentity) return canonical.TrimEnd('\\');
    FileInformation information;
    if (!GetFileInformationByHandle(handle, out information))
     throw new Win32Exception(Marshal.GetLastWin32Error(), "Cannot identify the Windows directory");
    return String.Format("{0}|{1:x8}:{2:x8}{3:x8}", canonical.TrimEnd('\\'),
     information.Volume, information.IndexHigh, information.IndexLow);
   }
  }

  public static bool KnownPathExists(string path) {
   if (GetFileAttributesW(path) != UInt32.MaxValue) return true;
   int code = Marshal.GetLastWin32Error();
   if (code == 2 || code == 3) return false;
   throw new Win32Exception(code, "Windows path presence is unconfirmed");
  }

  // Corroborates process inventory. The old lock is never created, parsed, or removed.
  public static SafeFileHandle OpenExistingLegacyLock(string hostDirectory) {
   if (ExistingDirectory(hostDirectory) == null)
    throw new InvalidOperationException("Legacy pane host directory is absent");
   var path = Path.Combine(hostDirectory, "runtime.lock");
   var handle = CreateFileW(path, 0x80, 0, IntPtr.Zero, 3, 0x00200000, IntPtr.Zero);
   if (handle.IsInvalid) {
    int code = Marshal.GetLastWin32Error();
    handle.Dispose();
    throw new Win32Exception(code, "Legacy pane lock is unavailable");
   }
   try {
    FileAttributeTagInfo information;
    if (!GetFileInformationByHandleEx(handle, 9, out information, (uint)Marshal.SizeOf(typeof(FileAttributeTagInfo))))
     throw new Win32Exception(Marshal.GetLastWin32Error(), "Legacy pane lock identity is unavailable");
    if ((information.Attributes & (DirectoryAttribute | ReparseAttribute)) != 0)
     throw new InvalidOperationException("Legacy pane lock is not a regular file");
    return handle;
   } catch { handle.Dispose(); throw; }
  }

  private static bool Contains(string parent, string child) {
   return String.Equals(parent, child, StringComparison.OrdinalIgnoreCase)
      || child.StartsWith(parent + "\\", StringComparison.OrdinalIgnoreCase);
  }

  public static bool WorkspaceOverlaps(string profile, string paneRoot, string workspace) {
   var home = CanonicalDirectory(profile);
   var root = CanonicalDirectory(paneRoot);
   var work = CanonicalDirectory(workspace);
   if (!Contains(home, root) || String.Equals(home, root, StringComparison.OrdinalIgnoreCase))
    throw new InvalidOperationException("Local pane root does not belong to the Windows profile");
   return Contains(work, home) || Contains(root, work) || Contains(work, root);
  }
 }
}
'@
}
