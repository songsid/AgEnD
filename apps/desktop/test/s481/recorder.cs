// S-481: the recorder that stands in for a browser in the measurement (measure.mjs). Claude Code is told, through the
// variable BROWSER, to open its sign-in address with this program. It writes down what it was given in a form that
// holds no address: lengths, yes or no, and words out of fixed lists. A host, a piece of the path or the name of a
// query part is written only when it is one of the words listed here; anything else is written as its length.
// It prints nothing, and it takes no instruction from any variable: its record goes into a file beside itself.
// Compiled on the runner with the .NET Framework's own csc.exe, so it is written in the C# that compiler knows.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

static class Recorder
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

    static readonly string[] HOSTS = { "claude.ai", "claude.com", "platform.claude.com", "console.anthropic.com", "anthropic.com", "www.anthropic.com" };
    static readonly string[] PATH_WORDS = { "oauth", "authorize", "login", "signin", "sign-in", "auth", "cai", "v1", "device", "activate", "callback", "code" };
    static readonly string[] QUERY_NAMES = { "code", "client_id", "response_type", "redirect_uri", "scope", "code_challenge", "code_challenge_method", "state", "login_hint", "login_method", "organization_uuid", "orgUUID", "returnTo", "selectAccount" };

    /** The word itself when it is one of the listed ones, and otherwise only how long it is. */
    static string Listed(string word, string[] list)
    {
        foreach (string known in list) if (string.Equals(word, known, StringComparison.Ordinal)) return known;
        return "(" + word.Length + " characters)";
    }

    /** A program's name: letters, digits and . _ - stay, anything else becomes a question mark; at most 40 characters. */
    static string Name(string text)
    {
        StringBuilder kept = new StringBuilder();
        foreach (char c in text ?? "")
        {
            if (kept.Length >= 40) break;
            kept.Append((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-' ? c : '?');
        }
        return kept.ToString();
    }

    /** The name of the program that started this one: "ended" when it is no longer there, "not known" when the list could not be made. */
    static string ParentName()
    {
        try
        {
            uint own = (uint)Process.GetCurrentProcess().Id, parent = 0;
            Dictionary<uint, string> names = new Dictionary<uint, string>();
            IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
            if (snapshot == IntPtr.Zero || snapshot == new IntPtr(-1)) return "not known";
            try
            {
                PROCESSENTRY32 entry = new PROCESSENTRY32();
                entry.dwSize = (uint)Marshal.SizeOf(typeof(PROCESSENTRY32));
                if (!Process32FirstW(snapshot, ref entry)) return "not known";
                do
                {
                    names[entry.th32ProcessID] = entry.szExeFile;
                    if (entry.th32ProcessID == own) parent = entry.th32ParentProcessID;
                } while (Process32NextW(snapshot, ref entry));
            }
            finally { CloseHandle(snapshot); }
            if (parent == 0) return "not known";
            string name;
            return names.TryGetValue(parent, out name) ? Name(name) : "ended";
        }
        catch (Exception) { return "not known"; }
    }

    static string YesNo(bool value) { return value ? "true" : "false"; }

    static int Main(string[] args)
    {
        try
        {
            bool viaCmd = args.Length > 0 && args[0] == "--via-cmd";
            List<string> given = new List<string>(args);
            if (viaCmd) given.RemoveAt(0);
            string first = given.Count > 0 ? given[0] : "";
            string host = "", path = "";
            bool https = first.StartsWith("https://", StringComparison.Ordinal), parsed = false, stateHasValue = false, challengeHasValue = false;
            List<string> queryNames = new List<string>();
            Uri address;
            if (Uri.TryCreate(first, UriKind.Absolute, out address) && (address.Scheme == "https" || address.Scheme == "http"))
            {
                parsed = true;
                host = Listed(address.Host, HOSTS);
                StringBuilder shown = new StringBuilder();
                foreach (string piece in address.AbsolutePath.Split(new char[] { '/' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    if (shown.Length > 200) break;
                    shown.Append("/").Append(Listed(piece, PATH_WORDS));
                }
                path = shown.Length == 0 ? "/" : shown.ToString();
                string query = address.Query.StartsWith("?", StringComparison.Ordinal) ? address.Query.Substring(1) : address.Query;
                foreach (string part in query.Split(new char[] { '&' }, StringSplitOptions.RemoveEmptyEntries))
                {
                    int at = part.IndexOf('=');
                    string name = at < 0 ? part : part.Substring(0, at);
                    bool hasValue = at >= 0 && at < part.Length - 1;
                    if (queryNames.Count < 30) queryNames.Add(Listed(name, QUERY_NAMES));
                    if (name == "state") stateHasValue = hasValue;
                    if (name == "code_challenge") challengeHasValue = hasValue;
                }
            }
            string[] three = new string[] { "APPDATA", "LOCALAPPDATA", "TEMP" };
            StringBuilder json = new StringBuilder();
            json.Append("{");
            json.Append("\"viaCmd\":").Append(YesNo(viaCmd));
            json.Append(",\"arguments\":").Append(given.Count);
            json.Append(",\"firstLength\":").Append(first.Length);
            json.Append(",\"firstIsHttps\":").Append(YesNo(https));
            json.Append(",\"firstIsAnAddress\":").Append(YesNo(parsed));
            json.Append(",\"firstHasAQuote\":").Append(YesNo(first.IndexOf('"') >= 0));
            json.Append(",\"host\":\"").Append(host).Append("\"");
            json.Append(",\"path\":\"").Append(path).Append("\"");
            json.Append(",\"queryNames\":[");
            for (int i = 0; i < queryNames.Count; i++) json.Append(i == 0 ? "" : ",").Append("\"").Append(queryNames[i]).Append("\"");
            json.Append("]");
            json.Append(",\"stateHasValue\":").Append(YesNo(stateHasValue));
            json.Append(",\"codeChallengeHasValue\":").Append(YesNo(challengeHasValue));
            foreach (string name in three)
            {
                string value = Environment.GetEnvironmentVariable(name) ?? "";
                json.Append(",\"").Append(name).Append("\":\"").Append(value == "" ? "not set" : value.IndexOf("s481-case", StringComparison.OrdinalIgnoreCase) >= 0 ? "the case's own" : "another").Append("\"");
            }
            json.Append(",\"markerSeen\":").Append(YesNo((Environment.GetEnvironmentVariable("S481_MARKER") ?? "") == "set-by-the-measurement"));
            json.Append(",\"startedBy\":\"").Append(ParentName()).Append("\"");
            json.Append("}");
            string beside = AppDomain.CurrentDomain.BaseDirectory;
            File.WriteAllText(Path.Combine(beside, "record-" + Process.GetCurrentProcess().Id + "-" + DateTime.UtcNow.Ticks + ".json"), json.ToString(), new UTF8Encoding(false));
            // Long enough for the watcher, which looks every few hundredths of a second, to see this program.
            Thread.Sleep(400);
            return 0;
        }
        catch (Exception)
        {
            return 3;
        }
    }
}
