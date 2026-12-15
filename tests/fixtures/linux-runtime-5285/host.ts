// Preload only in the isolated child. The shipped bundle has no test environment switches.
export const simulatedHost = `
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import fs from "node:fs";
import child from "node:child_process";
const home = process.cwd();
const wsl = process.env.TEST_DISTRO === "debian";
os.userInfo = () => ({ uid: process.getuid(), homedir: home });
os.release = () => wsl ? "6.6-microsoft-standard-WSL2" : "6.8.0";
const read = fs.readFileSync;
fs.readFileSync = (path, ...rest) => {
  if (path === "/etc/os-release") return wsl ? "ID=debian" : 'ID=ubuntu\\nVERSION_ID="24.04"';
  if (path === "/proc/1/comm") return "systemd";
  return read(path, ...rest);
};
child.execFileSync = (exe, args) => {
  if (exe === "/usr/bin/getconf") return "glibc 2.39";
  if (exe !== "/usr/bin/systemctl" || args[0] !== "--user") throw Error("unexpected executable");
  fs.appendFileSync("calls", args.join(" ") + "\\n");
  if (args[2] === "--property=Version") return "255";
  if (args[2] === "--property=FragmentPath") return home + "/.config/systemd/user/" + args.at(-1);
  if (args[2] === "--property=ActiveState") return wsl ? "failed" : "inactive";
  return "";
};
syncBuiltinESMExports();
`;
