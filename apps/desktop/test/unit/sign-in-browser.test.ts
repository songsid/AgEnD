import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The test folder's own tool (a plain .mjs, copied into every test folder), loaded from where it is kept.
const tools = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "test-folder-tools");
type Env = Record<string, string>;
type Real = (path: string) => string;
interface Start { program: string; args: string[]; options: { env: Env; cwd: string; shell: boolean; stdio: string; detached: boolean } }
interface Tool {
  SIGN_IN_HOSTS: string[];
  RESTORED: string[];
  REMOVED: string[];
  LEFT: string[];
  keptAs(name: string): string;
  unclassified(names: string[]): string[];
  acceptedAddress(args: unknown): string | null;
  browserEnvironment(env: Record<string, string | undefined>, folder: string, real?: Real): Env | null;
  startOf(args: unknown, env: Record<string, string | undefined>, folder: string, platform: string, real?: Real): Start | null;
  openSignIn(args: unknown, env: Record<string, string | undefined>, folder: string, platform: string, deps: { spawn: (program: string, args: string[], options: Start["options"]) => unknown; real?: Real }): unknown;
  browserTraces(paths: string[]): string[];
}
const load = async (): Promise<Tool> => await import(pathToFileURL(join(tools, "sign-in-browser.mjs")).href) as Tool;

// A made-up address in the form Claude Code 2.1.355 was measured to hand over (S-481): host, path and the eight
// parts of its query. It leads nowhere and stands for no sign-in.
const madeUp = "https://claude.com/cai/oauth/authorize?code=true&client_id=made-up&response_type=code&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback&scope=one+two%3Athree&code_challenge=made-up_-&code_challenge_method=S256&state=made-up";
const FOLDER = "C:\\Users\\someone\\agend3-test";
/** The person's own four folders, each different from the others, so that one left out or put in another's place would show. */
const OWN = { APPDATA: "C:\\Users\\someone\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\someone\\AppData\\Local", TEMP: "C:\\Users\\someone\\AppData\\Local\\Temp", TMP: "D:\\scratch\\tmp" } as const;
/** What Claude Code's environment looks like when the sign-in script started it: the folder's own, and the person's four kept. */
const folderEnv = (): Env => ({
  PATH: `${FOLDER}\\node;C:\\Windows\\System32`, SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\someone",
  APPDATA: `${FOLDER}\\data\\appdata`, LOCALAPPDATA: `${FOLDER}\\data\\localappdata`, TEMP: `${FOLDER}\\data\\temp`, TMP: `${FOLDER}\\data\\temp`,
  AGEND_HOME: `${FOLDER}\\data\\agend-home`, CLAUDE_CONFIG_DIR: `${FOLDER}\\data\\claude`, DISABLE_AUTOUPDATER: "1", AGEND_DESKTOP_CONFIG: `${FOLDER}\\desktop.json`,
  BROWSER: `${FOLDER}\\tools\\open-sign-in.cmd`, SOMETHING_OF_THE_PERSON: "theirs",
  AGEND_PERSON_APPDATA: OWN.APPDATA, AGEND_PERSON_LOCALAPPDATA: OWN.LOCALAPPDATA, AGEND_PERSON_TEMP: OWN.TEMP, AGEND_PERSON_TMP: OWN.TMP,
});
/** The file system's word for where a path is, as a stand-in: every path is where it is written to be. */
const asWritten: Real = path => path;

test("Claude's sign-in address is accepted as it is, and handed on letter for letter", async () => {
  const { acceptedAddress, SIGN_IN_HOSTS } = await load();
  assert.equal(acceptedAddress([madeUp]), madeUp);
  for (const host of SIGN_IN_HOSTS) assert.equal(acceptedAddress([`https://${host}/oauth/authorize?state=x`]), `https://${host}/oauth/authorize?state=x`);
  assert.ok(SIGN_IN_HOSTS.includes("claude.com") && SIGN_IN_HOSTS.includes("claude.ai"));
});

test("anything that is not exactly one such address is refused, and nothing is thrown", async () => {
  const { acceptedAddress } = await load();
  const refused: Array<[string, unknown]> = [
    ["no argument", []],
    ["two arguments", [madeUp, "more"]],
    ["the address cut by a shell, with its rest as a second argument", ["https://claude.com/cai/oauth/authorize?code=true", "client_id=made-up"]],
    ["not a list", madeUp],
    ["not a text", [42]],
    ["an empty text", [""]],
    ["http", ["http://claude.com/cai/oauth/authorize?state=x"]],
    ["another scheme", ["file:///C:/Windows/System32/calc.exe"]],
    ["a program's path", ["C:\\Windows\\System32\\calc.exe"]],
    ["another host", ["https://example.invalid/cai/oauth/authorize?state=x"]],
    ["a host that only ends like one of ours", ["https://notclaude.com/cai/oauth/authorize"]],
    ["a host that only begins like one of ours", ["https://claude.com.example.invalid/cai/oauth/authorize"]],
    ["a subdomain that is not listed", ["https://evil.claude.com/cai/oauth/authorize"]],
    ["a user name that looks like the host", ["https://claude.com@example.invalid/cai/oauth/authorize"]],
    ["a user name and a password", ["https://user:word@claude.com/cai/oauth/authorize"]],
    ["a port", ["https://claude.com:8443/cai/oauth/authorize"]],
    ["the default port written out, which the parser would drop", ["https://claude.com:443/cai/oauth/authorize"]],
    ["a backslash, which a browser reads as a slash", ["https://claude.com\\@example.invalid/"]],
    ["a space", ["https://claude.com/cai/oauth/authorize?state=a b"]],
    ["a quotation mark", ["https://claude.com/cai/oauth/authorize?state=a\"b"]],
    ["a tab", ["https://claude.com/cai/oauth/authorize?state=a\tb"]],
    ["a line end", ["https://claude.com/cai/oauth/authorize?state=a\nb"]],
    ["a letter outside ASCII", ["https://claude.com/cai/oauth/authorize?state=\u00e9"]],
    ["capital letters in the host, which the parser would change", ["https://CLAUDE.com/cai/oauth/authorize"]],
    ["dots in the path, which the parser would resolve", ["https://claude.com/a/../cai/oauth/authorize"]],
    ["no path at all, which the parser would add", ["https://claude.com"]],
    ["longer than any sign-in address", [`https://claude.com/cai/oauth/authorize?state=${"x".repeat(2000)}`]],
    ["text that is no address", ["not an address"]],
  ];
  for (const [what, args] of refused) assert.equal(acceptedAddress(args), null, what);
});

test("the start itself, with a stand-in for spawn: rundll32 by its full path, the address as one argument, the person's four folders, none of ours, and a working folder that is not the test folder", async () => {
  const { openSignIn, RESTORED, REMOVED, keptAs } = await load();
  const calls: Array<[string, string[], Start["options"]]> = [];
  const child = { started: true };
  const spawn = (program: string, args: string[], options: Start["options"]): unknown => { calls.push([program, args, options]); return child; };
  assert.equal(openSignIn([madeUp], folderEnv(), FOLDER, "win32", { spawn, real: asWritten }), child);
  assert.equal(calls.length, 1);
  const [program, args, options] = calls[0]!;
  assert.equal(program, "C:\\Windows\\System32\\rundll32.exe");
  assert.deepEqual(args, ["url.dll,FileProtocolHandler", madeUp]);
  assert.equal(options.shell, false);
  assert.equal(options.stdio, "ignore");
  // Each of the four is the person's own, and they differ from one another: a value left out, or put in another's
  // place, shows. TEMP and TMP differ too.
  assert.equal(options.env.APPDATA, OWN.APPDATA);
  assert.equal(options.env.LOCALAPPDATA, OWN.LOCALAPPDATA);
  assert.equal(options.env.TEMP, OWN.TEMP);
  assert.equal(options.env.TMP, OWN.TMP);
  assert.equal(new Set(Object.values(OWN)).size, 4);
  for (const gone of [...REMOVED, ...RESTORED.map(keptAs)]) assert.ok(!(gone in options.env), gone);
  // What is the person's and not ours goes through as it is; so does the folder's short PATH, which is not solved here.
  assert.equal(options.env.SOMETHING_OF_THE_PERSON, "theirs");
  assert.equal(options.env.PATH, `${FOLDER}\\node;C:\\Windows\\System32`);
  // Of everything the browser is given, only PATH still names the folder: no other variable, and not the working folder.
  assert.deepEqual(Object.entries(options.env).filter(([, value]) => value.toLowerCase().includes(FOLDER.toLowerCase())).map(([name]) => name), ["PATH"]);
  assert.equal(options.cwd, "C:\\Windows");

  // Take one thing away, and nothing is started: each of the four kept values, the address, the system, Windows itself.
  const nothing = (what: string, env: Env, address: unknown[] = [madeUp], platform = "win32", real: Real = asWritten): void => {
    const before = calls.length;
    assert.equal(openSignIn(address, env, FOLDER, platform, { spawn, real }), null, what);
    assert.equal(calls.length, before, what);
  };
  for (const name of RESTORED) { const env = folderEnv(); delete env[keptAs(name)]; nothing(`${name} was not kept`, env); }
  nothing("another host", folderEnv(), ["https://example.invalid/cai/oauth/authorize"]);
  nothing("two arguments", folderEnv(), [madeUp, madeUp]);
  nothing("not Windows", folderEnv(), [madeUp], "linux");
  { const env = folderEnv(); delete env.SystemRoot; nothing("Windows' own folder is not known", env); }
  { const env = folderEnv(); env.SystemRoot = "\\Windows"; nothing("Windows' own folder has no drive", env); }
  { const env = folderEnv(); env.SystemRoot = `${FOLDER}\\data\\windows`; nothing("the working folder would be inside the test folder", env); }
  nothing("a place that cannot be resolved", folderEnv(), [madeUp], "win32", () => { throw new Error("no such place"); });
});

test("Windows spells the names of variables as it likes: they are found and replaced whatever their case", async () => {
  const { browserEnvironment } = await load();
  const spelled = folderEnv();
  for (const [from, to] of [["TEMP", "Temp"], ["APPDATA", "AppData"], ["BROWSER", "Browser"], ["AGEND_PERSON_TMP", "agend_person_tmp"]] as const) { spelled[to] = spelled[from]!; delete spelled[from]; }
  const env = browserEnvironment(spelled, FOLDER, asWritten);
  assert.ok(env !== null);
  assert.equal(env.Temp, OWN.TEMP);
  assert.equal(env.AppData, OWN.APPDATA);
  assert.equal(env.TMP, OWN.TMP);
  assert.ok(!("TEMP" in env) && !("Browser" in env) && !("agend_person_tmp" in env));
  assert.equal(Object.keys(env).filter(name => name.toUpperCase() === "TEMP").length, 1);
});

test("a kept folder is the person's own only when it is plainly outside the test folder: by how it is written and by where it really is", async () => {
  const { browserEnvironment, RESTORED, keptAs } = await load();
  const withKept = (name: string, value: string): Env => ({ ...folderEnv(), [keptAs(name)]: value });
  // A junction elsewhere that leads into the test folder: written outside it, really inside it.
  const elsewhere = "c:\\users\\someone\\elsewhere";
  const junction: Real = path => (path.toLowerCase().startsWith(elsewhere) ? `${FOLDER}\\data\\localappdata${path.slice(elsewhere.length)}` : path);
  const noSuchPlace: Real = path => { if (path.endsWith("no-such-place")) throw new Error("no such place"); return path; };
  for (const name of RESTORED) {
    assert.equal(browserEnvironment(withKept(name, ""), FOLDER, asWritten), null, `${name} was kept empty`);
    // env.cmd called a second time in a window that lost the kept names would keep the folder's own: refused.
    assert.equal(browserEnvironment(withKept(name, `${FOLDER}\\data\\localappdata`), FOLDER, asWritten), null, `${name} lies inside the test folder`);
    assert.equal(browserEnvironment(withKept(name, FOLDER), FOLDER, asWritten), null, `${name} is the test folder itself`);
    assert.equal(browserEnvironment(withKept(name, `${FOLDER.toUpperCase()}\\DATA\\..\\data\\temp`), FOLDER, asWritten), null, `${name} lies inside the test folder, spelled another way`);
    assert.equal(browserEnvironment(withKept(name, "AppData\\Local"), FOLDER, asWritten), null, `${name} is no full path`);
    // `\x` begins at the root of whatever drive is the current one: it names no place of its own.
    assert.equal(browserEnvironment(withKept(name, "\\Users\\someone\\AppData\\Local"), FOLDER, asWritten), null, `${name} has no drive`);
    assert.equal(browserEnvironment(withKept(name, "C:Users\\someone"), FOLDER, asWritten), null, `${name} has a drive but does not begin at its root`);
    assert.equal(browserEnvironment(withKept(name, "C:\\Users\\someone\\elsewhere"), FOLDER, junction), null, `${name} is a junction into the test folder`);
    assert.equal(browserEnvironment(withKept(name, "C:\\Users\\someone\\elsewhere\\deeper"), FOLDER, junction), null, `${name} is below a junction into the test folder`);
    assert.equal(browserEnvironment(withKept(name, "C:\\Users\\someone\\no-such-place"), FOLDER, noSuchPlace), null, `${name} cannot be resolved`);
  }
  // The short and the long spelling of one place. The folder is known under its short name and a kept value names
  // the long one, or the other way round: written differently, really the same.
  const long: Real = path => path.replace(/SOMEON~1/i, "someone");
  const SHORT = "C:\\Users\\SOMEON~1\\agend3-test";
  assert.equal(browserEnvironment({ ...folderEnv(), AGEND_PERSON_TEMP: `${FOLDER}\\data\\temp` }, SHORT, long), null, "the folder under its short name, the kept value under the long one");
  assert.equal(browserEnvironment({ ...folderEnv(), AGEND_PERSON_TEMP: `${SHORT}\\data\\temp` }, FOLDER, long), null, "the folder under its long name, the kept value under the short one");
  assert.ok(browserEnvironment(folderEnv(), SHORT, long) !== null, "the person's own folders are outside it under either name");
  // A folder beside the test folder whose name only begins the same is not inside it, and a share is a full path.
  assert.ok(browserEnvironment({ ...folderEnv(), AGEND_PERSON_TEMP: `${FOLDER}-other\\temp` }, FOLDER, asWritten) !== null);
  assert.ok(browserEnvironment({ ...folderEnv(), AGEND_PERSON_APPDATA: "\\\\server\\profiles\\someone\\AppData\\Roaming" }, FOLDER, asWritten) !== null);
  assert.equal(browserEnvironment(folderEnv(), "agend3-test", asWritten), null, "the folder itself is no full path");
  assert.equal(browserEnvironment(folderEnv(), "\\agend3-test", asWritten), null, "the folder itself has no drive");
  // With no stand-in, the real file system is asked. These made-up places are not there, so nothing is known.
  assert.equal(browserEnvironment(folderEnv(), FOLDER), null, "places that are not there cannot be resolved");
});

test("every name env.cmd sets is one the browser's start knows what to do with, and a new one is noticed", async () => {
  const { unclassified, RESTORED, REMOVED, LEFT } = await load();
  // The names of the environment that make-test-folder.mjs builds, read from its source: `Name: value` at the start
  // of an entry, and the four it takes from the PC by name.
  const source = readFileSync(join(tools, "..", "make-test-folder.mjs"), "utf8");
  const from = source.indexOf("const env = {"), to = source.indexOf("\n};", from);
  assert.ok(from > 0 && to > from, "the environment of make-test-folder.mjs was found in its source");
  const block = source.slice(from, to);
  const names = [...new Set([...[...block.matchAll(/(?:^[ \t]*|[{,][ \t]*)([A-Za-z_][A-Za-z0-9_]*):/gm)].map(found => found[1]!), ...[...block.matchAll(/"(Program[A-Za-z0-9()]*)"/g)].map(found => found[1]!), "AGEND_DESKTOP_CONFIG"])];
  for (const expected of ["PATH", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "AGEND_HOME", "CLAUDE_CONFIG_DIR", "DISABLE_AUTOUPDATER", "ProgramFiles(x86)", "USERPROFILE"]) assert.ok(names.includes(expected), `${expected} was read from the source`);
  assert.deepEqual(unclassified(names), []);
  assert.deepEqual(unclassified([...names, "SOMETHING_NEW", "agend_person_appdata", "browser", "Path"]), ["SOMETHING_NEW"]);
  // No name is in two lists.
  const all = [...RESTORED, ...REMOVED, ...LEFT].map(name => name.toUpperCase());
  assert.equal(new Set(all).size, all.length);
  // The names are sorted before the folder's first file or folder is made: a refusal leaves nothing half made.
  const asked = source.indexOf("unclassified(["), firstMade = source.indexOf("mkdirSync(");
  assert.ok(asked > 0 && firstMade > 0 && asked < firstMade, "make-test-folder.mjs asks before it makes anything in the folder");
});

test("a browser's own data in a list of paths is found, and Claude Code's own files are not taken for it", async () => {
  const { browserTraces } = await load();
  const made = ["data\\localappdata\\Microsoft\\Edge\\User Data\\Local State", "data\\localappdata\\Google\\Chrome\\User Data", "data\\appdata\\Mozilla\\Firefox\\profiles.ini", "data\\temp\\Crashpad\\settings.dat", "data/localappdata/BraveSoftware/x"];
  assert.deepEqual(browserTraces(made), made);
  assert.deepEqual(browserTraces(["data\\claude\\.claude.json", "data\\localappdata\\claude-cli-nodejs\\Cache\\x", "data\\appdata\\npm\\node_modules\\@anthropic-ai\\claude-code\\package.json", "data\\temp\\claude-1234\\x"]), []);
});

test("the program itself refuses in silence: exit 3 and not a word, also for an address Node cannot parse", () => {
  // Started as the command file starts it, with no kept folders in its environment, so that it opens nothing on any
  // system: on Windows for that reason, elsewhere because it is for Windows only.
  const env: Env = {};
  for (const name of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP"]) { const value = process.env[name]; if (value !== undefined) env[name] = value; }
  for (const args of [[madeUp], ["not an address"], ["https://["], [], [madeUp, madeUp], ["https://example.invalid/"]]) {
    const ran = spawnSync(process.execPath, [join(tools, "open-sign-in.mjs"), ...args], { env, encoding: "utf8", timeout: 60_000 });
    assert.equal(ran.status, 3, JSON.stringify(args.length));
    assert.equal(`${ran.stdout}${ran.stderr}`, "");
  }
});
