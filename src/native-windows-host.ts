/**
 * AgEnD 3.0 prototype (M-5204, S-426): the coordinator itself on native Windows, with no WSL.
 *
 * tmux has no Windows build, so a fleet there runs only agents that need none (`runtime: windows`, the per-turn exec
 * adapter). Every question "is this that kind of host?" is asked here, so the POSIX paths stay as they are.
 */
export function hostHasTmux(platform: NodeJS.Platform = process.platform): boolean {
  return platform !== "win32";
}

/** Why an agent that needs a terminal pane is refused on such a host. */
export const NO_TMUX_ON_WINDOWS =
  "This AgEnD runs directly on Windows, where agents that need tmux cannot start. Create the agent with the Native Windows runtime, or run AgEnD in WSL.";

/** The local stop request (`agend fleet stop`, the desktop shell): Windows ends a process on SIGTERM without its handler. */
export const HOST_STOP_PATH = "/host/stop";

/**
 * Whether a stop request may stop this fleet: the host's header token, straight from this computer. A dashboard session,
 * a link, a LAN peer or a proxy never can. Null: this host stops by signal, and the route does not exist.
 */
export function hostStopVerdict(
  asked: { via: "header-token" | "session" | null; gateway: boolean; peer: string },
  platform: NodeJS.Platform = process.platform,
): { ok: true } | { ok: false; status: 403 } | null {
  if (platform !== "win32") return null;
  return asked.via === "header-token" && !asked.gateway && asked.peer === "loopback" ? { ok: true } : { ok: false, status: 403 };
}

/** PowerShell's arguments that print one process's command line; the id is a number, so nothing can be injected. */
export function windowsCommandLineArgs(pid: number): string[] {
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error("Not a process id");
  return ["-NoProfile", "-NonInteractive", "-Command",
    `[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}').CommandLine`];
}
