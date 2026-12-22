/**
 * The environment of an agent browser's helper process, and so of the browser it starts.
 *
 * The shell's own environment can hold things no browser should inherit: AgEnD's tokens, cloud credentials, proxy
 * settings with passwords in them. So nothing is passed on by default. Only what a browser needs to find its
 * libraries, its display and the person's folders gets through, by name.
 */
const KEPT = new Set([
  // Everywhere
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "LANG", "LANGUAGE", "TZ", "TMPDIR",
  // A display on Linux
  "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_SESSION_TYPE", "XDG_CURRENT_DESKTOP", "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_DATA_HOME",
  "DBUS_SESSION_BUS_ADDRESS", "FONTCONFIG_PATH", "FONTCONFIG_FILE",
  // Windows
  "SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "TEMP", "TMP", "USERPROFILE", "USERNAME", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "PROGRAMDATA",
  "PROGRAMFILES", "PROGRAMFILES(X86)", "PROGRAMW6432", "COMSPEC", "PATHEXT", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "OS",
]);

export function helperEnv(env: Readonly<Record<string, string | undefined>>, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    // Windows names are not case-sensitive; elsewhere `path` is not `PATH`.
    const name = platform === "win32" ? key.toUpperCase() : key;
    if (KEPT.has(name) || /^LC_[A-Z_]+$/.test(name)) out[key] = value;
  }
  return out;
}
