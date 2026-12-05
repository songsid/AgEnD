import { constants } from "node:fs";
import { lstat, open, realpath } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, isAbsolute, join } from "node:path";
import { spawn } from "./child-process.js";

export const AGEND_PATH_LINE = 'export PATH="$HOME/.local/bin:$PATH"';

export interface LoginPathAdvice {
  kind: "missing" | "different";
  nvmDefault?: string;
  installNode?: string;
}

interface LoginPathAccount {
  home: string;
  shell: string;
  user: string;
  uid: number;
}

function account(): LoginPathAccount | null {
  try {
    const info = userInfo();
    if (!info.shell || !isAbsolute(info.shell) || info.uid <= 0) return null;
    if (process.platform !== "linux" && process.platform !== "darwin") return null;
    return { home: info.homedir, shell: info.shell, user: info.username, uid: info.uid };
  } catch { return null; }
}

const MARK = "AGEND_LOGIN_PATH_1";
// The login shell initializes PATH. Inspect it without running agend. Volta uses a router, so ask its own resolver
// only when the selected command is in Volta's bin directory.
const PROBE = `exec /bin/sh -c '
  selected=$(command -v agend 2>/dev/null)
  volta_bin="${"$"}{VOLTA_HOME:-$HOME/.volta}/bin"
  resolved=
  if [ "$selected" = "$volta_bin/agend" ] && [ -x "$volta_bin/volta" ]; then
    resolved=$("$volta_bin/volta" which agend 2>/dev/null) || resolved=
  fi
  printf "\\n${MARK}\\t%s\\t%s\\t%s\\n" "$selected" "${"$"}{NVM_DIR-}" "$resolved"
'`;

function loginCommand({ shell, home, user }: LoginPathAccount): Promise<string | null> {
  return new Promise(resolve => {
    const child = spawn(shell, ["-l", "-c", PROBE], {
      env: { HOME: home, USER: user, LOGNAME: user, SHELL: shell, PATH: "/usr/local/bin:/usr/bin:/bin" },
      cwd: home, detached: true, stdio: ["ignore", "pipe", "ignore"],
    });
    let buffer = "", finished = false;
    const finish = (answer: string | null, kill = false) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (kill && child.pid) { try { process.kill(-child.pid, "SIGKILL"); } catch { /* already exited */ } }
      child.stdout?.destroy();
      resolve(answer);
    };
    const timer = setTimeout(() => finish(null, true), 2500);
    child.stdout?.setEncoding("utf8").on("data", (part: string) => {
      buffer += part;
      if (buffer.length > 8192) finish(null, true);
    });
    child.once("error", () => finish(null));
    child.once("close", code => finish(code === 0 ? buffer : null));
  });
}

export type LoginPathProbeResult = LoginPathAdvice | "ready" | "skipped" | null;

export async function checkAgendLoginPath(launcher: string, home?: string): Promise<LoginPathProbeResult> {
  const who = account();
  return who ? await probeAgendLoginPath(launcher, { ...who, home: home ?? who.home }) : "skipped";
}

export async function probeAgendLoginPath(launcher: string, who: LoginPathAccount): Promise<LoginPathAdvice | "ready" | null> {
  const wanted = await realpath(launcher).catch(() => null);
  if (!wanted) return null;
  const result = await loginCommand(who);
  const marker = result?.split("\n").reverse().find(line => line.startsWith(MARK + "\t"));
  if (!marker) return null;
  const [, command, nvmDir, resolved] = marker.split("\t");
  const selected = resolved || command;
  if (selected && isAbsolute(selected) && await realpath(selected).catch(() => null) === wanted) return "ready";
  const advice: LoginPathAdvice = { kind: command ? "different" : "missing" };
  const installNode = /\/versions\/node\/(v\d+\.\d+\.\d+)\//.exec(wanted)?.[1];
  if (installNode) {
    advice.installNode = installNode;
    const alias = join(nvmDir && isAbsolute(nvmDir) ? nvmDir : join(who.home, ".nvm"), "alias", "default");
    try {
      // Open as a regular file before reading: a FIFO in a customized NVM_DIR must not hold up the diagnostic.
      const file = await open(alias, constants.O_RDONLY | constants.O_NONBLOCK);
      try {
        const stat = await file.stat();
        if (stat.isFile() && stat.size <= 128) {
          const buffer = Buffer.alloc(129);
          const { bytesRead } = await file.read(buffer);
          const value = bytesRead <= 128 ? buffer.toString("utf8", 0, bytesRead).trim() : "";
          if (/^[A-Za-z0-9_./*-]{1,80}$/.test(value)) advice.nvmDefault = value;
        }
      } finally { await file.close(); }
    } catch { /* nvm alias is optional */ }
  }
  return advice;
}

/** The approved automatic edit is to ~/.profile. Name a different startup file for manual setup only. */
export async function profileForAgendPath(home: string, shell: string | null): Promise<string | null> {
  switch (shell && basename(shell)) {
    case "bash":
      for (const name of [".bash_profile", ".bash_login"]) {
        try { await lstat(join(home, name)); return `~/${name}`; }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null; }
      }
      return "~/.profile";
    case "sh":
    case "dash":
    case "ksh":
      return "~/.profile";
    case "zsh":
      return "~/.zprofile";
    default:
      return null;
  }
}

export async function appendAgendProfilePath(home: string, uid: number): Promise<boolean> {
  const file = await open(join(home, ".profile"), constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== uid || (stat.mode & 0o022) !== 0 || stat.size > 1024 * 1024) throw new Error("unsafe profile");
    const old = await file.readFile("utf8");
    if (old.split(/\r?\n/).includes(AGEND_PATH_LINE)) return false;
    await file.appendFile(`${old && !old.endsWith("\n") ? "\n" : ""}${AGEND_PATH_LINE}\n`, "utf8");
    return true;
  } finally { await file.close(); }
}

/** Declining (including a non-interactive run) prints the line without writing a file. */
export async function offerAgendPathFix(args: {
  home: string;
  uid: number;
  confirm: () => Promise<boolean>;
  ensureShortcut: () => boolean;
  print: (line: string) => void;
}): Promise<"manual" | "obstructed" | "saved" | "already"> {
  if (!await args.confirm()) {
    args.print(AGEND_PATH_LINE);
    return "manual";
  }
  if (!args.ensureShortcut()) return "obstructed";
  return await appendAgendProfilePath(args.home, args.uid) ? "saved" : "already";
}
