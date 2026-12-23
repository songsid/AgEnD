/**
 * Reading a browser's command line from /proc, for both container suites.
 *
 * /proc shows the arguments separated by NUL bytes, unless the program rewrote its own command line. Chromium does:
 * the whole line then stands there as ONE text with spaces (container runs 4 and 5 saw that for a browser started by
 * the shell, and the separated form for one started by the test). A check that compares whole arguments is blind on
 * the rewritten form: it can neither find a switch that is there nor notice one that must not be.
 *
 * So every check here works on the line as one text, and looks for a switch as a whole word in it.
 */

/** The command line as one text, the arguments joined by single spaces, whichever of the two forms /proc showed. */
export function commandLineText(cmdline: string): string {
  return cmdline.split("\0").map(part => part.trim()).filter(part => part !== "").join(" ");
}

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whether a switch stands in the line as a whole word: `--name` alone or `--name=…`. `--name-more` is another switch. */
export function hasSwitch(text: string, name: string): boolean {
  return new RegExp(`(^|\\s)${escaped(name)}(=|\\s|$)`).test(text);
}

/** Whether `--name=value` stands in the line with exactly that value. */
export function hasSwitchValue(text: string, name: string, value: string): boolean {
  return new RegExp(`(^|\\s)${escaped(name)}=${escaped(value)}(\\s|$)`).test(text);
}

export interface BrowserExpectation {
  /** The profile folder this agent's browser must have been given. */
  profileDir: string;
  /** Secrets that must be in no command line. */
  secrets: readonly string[];
}

/**
 * What is wrong with the command lines of one agent's browser (its main process and that one's children), as
 * conditions by name. Never a value: a failed check must not print a path's worth of secret, and a name is enough
 * to know what to look at. Empty when everything is as it should be.
 */
export function browserCommandLineProblems(lines: readonly string[], want: BrowserExpectation): string[] {
  if (lines.length === 0) return ["no process of this browser was found"];
  const problems: string[] = [];
  // The browser's main process: on the pipe, and not one of its own helpers (those carry --type).
  const mains = lines.filter(line => hasSwitch(line, "--remote-debugging-pipe") && !hasSwitch(line, "--type"));
  if (mains.length !== 1) problems.push(mains.length === 0 ? "no process is on the debugging pipe" : "more than one process is on the debugging pipe");
  else if (!hasSwitchValue(mains[0]!, "--user-data-dir", want.profileDir)) problems.push("the process on the pipe does not have the agent's own profile");
  if (lines.some(line => hasSwitch(line, "--remote-debugging-port") || hasSwitch(line, "--remote-debugging-address"))) problems.push("a process has a debugging port");
  if (lines.some(line => hasSwitch(line, "--no-sandbox"))) problems.push("a process runs without its sandbox");
  if (lines.some(line => hasSwitch(line, "--disable-web-security"))) problems.push("a process has web security switched off");
  if (want.secrets.some(secret => secret !== "" && lines.some(line => line.includes(secret)))) problems.push("a command line holds a secret");
  return problems;
}
