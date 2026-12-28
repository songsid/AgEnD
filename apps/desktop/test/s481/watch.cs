// S-481: the watcher of the measurement (measure.mjs). It stays for one case and writes down which programs START
// while it watches: their names, the name of the program that started each, and whether each is under the Claude Code
// that the measurement started: yes, no or not known. Never a command line.
//
//   watch.exe <file that will hold the root's process number> <file whose appearing ends the watch> <result file>
//
// It is started BEFORE Claude Code, so that nothing is missed, and learns the root's number from a file. It says
// that it is ready by making "<result file>.ready".
//
// At the end it may end programs, and only these: ones it saw start, proven to be under the root, each through the
// handle it has held since it first saw that program. A number is never looked up a second time: while a handle is
// held, Windows gives the number to no other program. A program that cannot be proven to be the measurement's own
// is left alone, whatever its name.
//
// Two answers are kept apart. "Under the root: yes" is for the report and goes by the lists: short-lived helpers are
// rarely seen twice, and the finding needs their names. PROVEN is for ending, and asks more: the program itself and
// every program above it, up to and including the root, has a handle held here and was seen again, with the same
// number, name and parent, in a list made while that handle was held. A handle opened a moment after a list may
// belong to another program that got the number in between; one such link anywhere above, and nothing below it is ended.
//
// The root is not known by its number alone either. A program that ends at once frees its number, and Windows may
// give it to another before the next list. So the entry with the root's number is the root only when it was started
// by the measurement itself, which is this watcher's own parent and lives for the whole watch, and when its start
// time, read through the handle held here, is after the watch began. Otherwise there is no root: nothing is ended,
// "under the root" is "not known" for everything, and the result says the root was not seen.
// Compiled on the runner with the .NET Framework's own csc.exe, so it is written in the C# that compiler knows.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Watch
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct PROCESSENTRY32
    {
        public uint dwSize; public uint cntUsage; public uint th32ProcessID; public IntPtr th32DefaultHeapID; public uint th32ModuleID;
        public uint cntThreads; public uint th32ParentProcessID; public int pcPriClassBase; public uint dwFlags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExeFile;
    }
    [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint processId);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32FirstW(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool Process32NextW(IntPtr snapshot, ref PROCESSENTRY32 entry);
    [DllImport("kernel32.dll", SetLastError = true)] static extern bool CloseHandle(IntPtr handle);

    class Seen
    {
        public uint Id; public uint ParentId; public string RawName = ""; public string Name = ""; public string ParentName = "";
        /** The program that started it was there when this one was first seen. */
        public bool ParentThere;
        /** "yes", "no" or "not known"; "" while it is being worked out. */
        public string Under = "not known";
        /** The object whose handle has been held since the program was first seen; null when Windows gave none. */
        public Process Held;
        public DateTime Start; public bool StartKnown;
        /** A later list, made while the handle was held, showed the same number with the same name and the same parent. */
        public bool Confirmed;
        public bool RunningAtTheEnd; public bool EndedHere;
    }

    static string Plain(string text)
    {
        StringBuilder kept = new StringBuilder();
        foreach (char c in text ?? "")
        {
            if (kept.Length >= 40) break;
            kept.Append((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-' ? c : '?');
        }
        return kept.ToString();
    }

    /** Every program there is right now: its number, its parent's number, its name. Null when the list could not be made. */
    static Dictionary<uint, KeyValuePair<uint, string>> Programs()
    {
        Dictionary<uint, KeyValuePair<uint, string>> all = new Dictionary<uint, KeyValuePair<uint, string>>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1)) return null;
        try
        {
            PROCESSENTRY32 entry = new PROCESSENTRY32();
            entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
            if (!Process32FirstW(snapshot, ref entry)) return null;
            do { all[entry.th32ProcessID] = new KeyValuePair<uint, string>(entry.th32ParentProcessID, entry.szExeFile); } while (Process32NextW(snapshot, ref entry));
        }
        finally { CloseHandle(snapshot); }
        return all;
    }

    /** The entry that is the root (see the top of this file), or null: there is no root. */
    static Seen RootOf(Dictionary<uint, Seen> byId, uint rootNumber, uint ownParent, DateTime began)
    {
        Seen entry;
        if (rootNumber == 0 || ownParent == 0 || !byId.TryGetValue(rootNumber, out entry)) return null;
        return entry.Held != null && entry.StartKnown && entry.ParentId == ownParent && entry.Start >= began ? entry : null;
    }

    /** Under the root: the root itself, and whatever was started by a program already known to be under it, not before that program. */
    static void Decide(List<Seen> seen, Dictionary<uint, Seen> byId, Seen root)
    {
        foreach (Seen entry in seen) entry.Under = root == null ? "not known" : "";
        if (root == null) return;
        bool changed = true;
        while (changed)
        {
            changed = false;
            foreach (Seen entry in seen)
            {
                if (entry.Under != "") continue;
                Seen parent;
                if (entry == root) entry.Under = "yes";
                else if (!byId.TryGetValue(entry.ParentId, out parent) || parent == entry) entry.Under = entry.ParentThere ? "no" : "not known";
                else if (parent.Under == "") continue;
                else if (parent.Under == "yes") entry.Under = parent.StartKnown && entry.StartKnown && parent.Start <= entry.Start ? "yes" : "not known";
                else entry.Under = parent.Under;
                changed = true;
            }
        }
        // Two that name each other as parent cannot be decided: not known.
        foreach (Seen entry in seen) if (entry.Under == "") entry.Under = "not known";
    }

    /** For ending only: this program and every one above it, the root included, is held, was seen again while held, and did not start before its parent. */
    static bool Proven(Seen entry, Dictionary<uint, Seen> byId, Seen root)
    {
        if (root == null) return false;
        Seen at = entry;
        for (int steps = 0; steps < 64; steps++)
        {
            if (at.Held == null || !at.Confirmed || !at.StartKnown) return false;
            if (at == root) return true;
            Seen parent;
            if (!byId.TryGetValue(at.ParentId, out parent) || parent == at) return false;
            if (!parent.StartKnown || parent.Start > at.Start) return false;
            at = parent;
        }
        return false;
    }

    static int Main(string[] args)
    {
        if (args.Length != 3) return 2;
        string rootFile = args[0], stopFile = args[1], resultFile = args[2];
        int own = Process.GetCurrentProcess().Id, failedLooks = 0, looks = 0;
        uint rootNumber = 0, ownParent = 0;
        Seen root = null;
        DateTime began = DateTime.Now;
        Dictionary<uint, KeyValuePair<uint, string>> first = Programs();
        if (first == null) return 4;
        // This watcher's own parent is the measurement, which also starts the root.
        KeyValuePair<uint, string> self;
        if (first.TryGetValue((uint)own, out self)) ownParent = self.Key;
        List<Seen> seen = new List<Seen>();
        Dictionary<uint, Seen> byId = new Dictionary<uint, Seen>();
        File.WriteAllText(resultFile + ".ready", "ready");
        Stopwatch clock = Stopwatch.StartNew();
        bool lastLook = false;
        // 90 seconds at the very most, whatever the stop file does: this program never stays behind.
        while (true)
        {
            if (File.Exists(stopFile) || clock.ElapsedMilliseconds > 90000) lastLook = true;
            if (rootNumber == 0 && File.Exists(rootFile))
            {
                uint read;
                try { if (uint.TryParse(File.ReadAllText(rootFile).Trim(), out read)) rootNumber = read; } catch (Exception) { }
            }
            Dictionary<uint, KeyValuePair<uint, string>> now = Programs();
            looks++;
            if (now == null) failedLooks++;
            else
            {
                // First the ones already held: this list was made while their handles were held, so the number is theirs.
                foreach (Seen entry in seen)
                {
                    KeyValuePair<uint, string> listed;
                    if (!entry.Confirmed && entry.Held != null && now.TryGetValue(entry.Id, out listed) && listed.Key == entry.ParentId && listed.Value == entry.RawName) entry.Confirmed = true;
                }
                foreach (KeyValuePair<uint, KeyValuePair<uint, string>> one in now)
                {
                    // There before the watch began: the same number with the same name and the same parent as then.
                    KeyValuePair<uint, string> was;
                    if (first.TryGetValue(one.Key, out was) && was.Key == one.Value.Key && was.Value == one.Value.Value) continue;
                    if (one.Key == (uint)own || one.Key == 0) continue;
                    // Seen already. A number held here cannot have gone to another program; one that could not be held
                    // may have, and then the name or the parent differs and it is listed as the new program it is.
                    Seen had;
                    if (byId.TryGetValue(one.Key, out had) && (had.Held != null || (had.ParentId == one.Value.Key && had.RawName == one.Value.Value))) continue;
                    Seen entry = new Seen();
                    entry.Id = one.Key; entry.ParentId = one.Value.Key; entry.RawName = one.Value.Value; entry.Name = Plain(one.Value.Value);
                    KeyValuePair<uint, string> parent;
                    entry.ParentThere = now.TryGetValue(entry.ParentId, out parent);
                    entry.ParentName = entry.ParentThere ? Plain(parent.Value) : "ended";
                    try
                    {
                        Process held = Process.GetProcessById((int)one.Key);
                        // Asking for the handle makes the object open one and keep it; everything later goes through it.
                        if (held.Handle != IntPtr.Zero) { entry.Held = held; entry.Start = held.StartTime; entry.StartKnown = true; }
                    }
                    catch (Exception) { /* no handle: the program is listed, and never ended here */ }
                    seen.Add(entry);
                    byId[entry.Id] = entry;
                }
                root = RootOf(byId, rootNumber, ownParent, began);
                Decide(seen, byId, root);
            }
            if (lastLook) break;
            Thread.Sleep(15);
        }
        // What is still running of the programs PROVEN to be under the root (see the top of this file) is ended, each
        // through the handle held since it was first seen. The root itself was ended by the measurement before this,
        // with its whole tree.
        int endedHere = 0, leftAlone = 0;
        foreach (Seen entry in seen)
        {
            if (entry.Held == null || entry == root) continue;
            try
            {
                if (entry.Held.HasExited) continue;
                entry.RunningAtTheEnd = true;
                bool ours = entry.Under == "yes" && Proven(entry, byId, root) && entry.Start >= began.AddSeconds(-2);
                if (ours) { entry.Held.Kill(); entry.EndedHere = true; endedHere++; }
                else if (entry.Under != "no") leftAlone++;
            }
            catch (Exception) { }
        }
        StringBuilder json = new StringBuilder();
        json.Append("{\"rootKnown\":").Append(rootNumber != 0 ? "true" : "false");
        json.Append(",\"rootSeen\":").Append(root != null ? "true" : "false");
        json.Append(",\"looks\":").Append(looks).Append(",\"looksThatFailed\":").Append(failedLooks);
        json.Append(",\"endedHere\":").Append(endedHere).Append(",\"notKnownAndLeftRunning\":").Append(leftAlone);
        json.Append(",\"started\":[");
        bool firstOne = true;
        int written = 0;
        foreach (Seen entry in seen)
        {
            if (entry == root) continue;
            if (written++ >= 200) break;
            json.Append(firstOne ? "" : ",");
            firstOne = false;
            json.Append("{\"name\":\"").Append(entry.Name).Append("\",\"startedBy\":\"").Append(entry.ParentName).Append("\",\"underClaudeCode\":\"").Append(entry.Under).Append("\"");
            json.Append(",\"handleHeld\":").Append(entry.Held != null ? "true" : "false");
            json.Append(",\"runningAtTheEnd\":").Append(entry.RunningAtTheEnd ? "true" : "false");
            json.Append(",\"endedHere\":").Append(entry.EndedHere ? "true" : "false").Append("}");
        }
        json.Append("]}");
        File.WriteAllText(resultFile + ".part", json.ToString(), new UTF8Encoding(false));
        File.Move(resultFile + ".part", resultFile);
        return 0;
    }
}
