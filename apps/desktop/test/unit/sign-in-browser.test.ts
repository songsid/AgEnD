import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

// The test folder's own tool (a plain .mjs, copied into every test folder), loaded from where it is kept.
const tools = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "scripts", "test-folder-tools");
interface Tool {
  SIGN_IN_HOSTS: string[];
  RESTORED: string[];
  REMOVED: string[];
  LEFT: string[];
  keptAs(name: string): string;
  unclassified(names: string[]): string[];
  acceptedAddress(args: unknown): string | null;
  browserEnvironment(env: Record<string, string | undefined>, folder: string): Record<string, string> | null;
  browserTraces(paths: string[]): string[];
}
const load = async (): Promise<Tool> => await import(pathToFileURL(join(tools, "sign-in-browser.mjs")).href) as Tool;

// A made-up address in the form Claude Code 2.1.355 was measured to hand over (S-481): host, path and the eight
// parts of its query. It leads nowhere and stands for no sign-in.
const madeUp = "https://claude.com/cai/oauth/authorize?code=true&client_id=made-up&response_type=code&redirect_uri=https%3A%2F%2Fexample.invalid%2Fcallback&scope=one+two%3Athree&code_challenge=made-up_-&code_challenge_method=S256&state=made-up";
const FOLDER = "C:\\Users\\someone\\agend3-test";
/** What Claude Code's environment looks like when the sign-in script started it: the folder's own, and the person's four kept. */
const folderEnv = (): Record<string, string> => ({
  PATH: `${FOLDER}\\node;C:\\Windows\\System32`, SystemRoot: "C:\\Windows", USERPROFILE: "C:\\Users\\someone",
  APPDATA: `${FOLDER}\\data\\appdata`, LOCALAPPDATA: `${FOLDER}\\data\\localappdata`, TEMP: `${FOLDER}\\data\\temp`, TMP: `${FOLDER}\\data\\temp`,
  AGEND_HOME: `${FOLDER}\\data\\agend-home`, CLAUDE_CONFIG_DIR: `${FOLDER}\\data\\claude`, DISABLE_AUTOUPDATER: "1", AGEND_DESKTOP_CONFIG: `${FOLDER}\\desktop.json`,
  BROWSER: `${FOLDER}\\tools\\open-sign-in.cmd`, SOMETHING_OF_THE_PERSON: "theirs",
  AGEND_PERSON_APPDATA: "C:\\Users\\someone\\AppData\\Roaming", AGEND_PERSON_LOCALAPPDATA: "C:\\Users\\someone\\AppData\\Local",
  AGEND_PERSON_TEMP: "C:\\Users\\someone\\AppData\\Local\\Temp", AGEND_PERSON_TMP: "C:\\Users\\someone\\AppData\\Local\\Temp",
});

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

test("the browser gets the person's own four folders back and none of the folder's own names", async () => {
  const { browserEnvironment } = await load();
  const env = browserEnvironment(folderEnv(), FOLDER);
  assert.ok(env !== null);
  assert.equal(env.APPDATA, "C:\\Users\\someone\\AppData\\Roaming");
  assert.equal(env.LOCALAPPDATA, "C:\\Users\\someone\\AppData\\Local");
  assert.equal(env.TEMP, "C:\\Users\\someone\\AppData\\Local\\Temp");
  assert.equal(env.TMP, "C:\\Users\\someone\\AppData\\Local\\Temp");
  for (const gone of ["AGEND_HOME", "CLAUDE_CONFIG_DIR", "DISABLE_AUTOUPDATER", "AGEND_DESKTOP_CONFIG", "BROWSER", "AGEND_PERSON_APPDATA", "AGEND_PERSON_LOCALAPPDATA", "AGEND_PERSON_TEMP", "AGEND_PERSON_TMP"]) assert.ok(!(gone in env), gone);
  // What is the person's and not ours goes through as it is; so does the folder's short PATH, which is not solved here.
  assert.equal(env.SOMETHING_OF_THE_PERSON, "theirs");
  assert.equal(env.SystemRoot, "C:\\Windows");
  assert.equal(env.PATH, `${FOLDER}\\node;C:\\Windows\\System32`);
  // Of everything that is left, only PATH still names the folder.
  assert.deepEqual(Object.entries(env).filter(([, value]) => value.toLowerCase().includes(FOLDER.toLowerCase())).map(([name]) => name), ["PATH"]);
});

test("Windows spells the names of variables as it likes: they are found and replaced whatever their case", async () => {
  const { browserEnvironment } = await load();
  const spelled = folderEnv();
  for (const [from, to] of [["TEMP", "Temp"], ["APPDATA", "AppData"], ["BROWSER", "Browser"], ["AGEND_PERSON_TMP", "agend_person_tmp"]] as const) { spelled[to] = spelled[from]!; delete spelled[from]; }
  const env = browserEnvironment(spelled, FOLDER);
  assert.ok(env !== null);
  assert.equal(env.Temp, "C:\\Users\\someone\\AppData\\Local\\Temp");
  assert.equal(env.AppData, "C:\\Users\\someone\\AppData\\Roaming");
  assert.ok(!("TEMP" in env) && !("Browser" in env) && !("agend_person_tmp" in env));
  assert.equal(Object.keys(env).filter(name => name.toUpperCase() === "TEMP").length, 1);
});

test("when the person's own folders are not known, there is no environment and so nothing is opened", async () => {
  const { browserEnvironment, RESTORED, keptAs } = await load();
  for (const name of RESTORED) {
    const missing = folderEnv(); delete missing[keptAs(name)];
    assert.equal(browserEnvironment(missing, FOLDER), null, `${name} was not kept`);
    const empty = folderEnv(); empty[keptAs(name)] = "";
    assert.equal(browserEnvironment(empty, FOLDER), null, `${name} was kept empty`);
    // env.cmd called a second time in a window that lost the kept names would keep the folder's own: refused.
    const ours = folderEnv(); ours[keptAs(name)] = `${FOLDER}\\data\\localappdata`;
    assert.equal(browserEnvironment(ours, FOLDER), null, `${name} lies inside the test folder`);
    const oursSpelledOtherwise = folderEnv(); oursSpelledOtherwise[keptAs(name)] = `${FOLDER.toUpperCase()}\\DATA\\..\\data\\temp`;
    assert.equal(browserEnvironment(oursSpelledOtherwise, FOLDER), null, `${name} lies inside the test folder, spelled another way`);
    const relative = folderEnv(); relative[keptAs(name)] = "AppData\\Local";
    assert.equal(browserEnvironment(relative, FOLDER), null, `${name} is no full path`);
  }
  // A folder beside the test folder whose name only begins the same is not inside it.
  const beside = folderEnv(); beside.AGEND_PERSON_TEMP = `${FOLDER}-other\\temp`;
  assert.ok(browserEnvironment(beside, FOLDER) !== null);
  assert.equal(browserEnvironment(folderEnv(), "agend3-test"), null, "the folder itself is no full path");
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
  const env: Record<string, string> = {};
  for (const name of ["PATH", "Path", "SystemRoot", "SYSTEMROOT", "TEMP", "TMP"]) { const value = process.env[name]; if (value !== undefined) env[name] = value; }
  for (const args of [[madeUp], ["not an address"], ["https://["], [], [madeUp, madeUp], ["https://example.invalid/"]]) {
    const ran = spawnSync(process.execPath, [join(tools, "open-sign-in.mjs"), ...args], { env, encoding: "utf8", timeout: 60_000 });
    assert.equal(ran.status, 3, JSON.stringify(args.length));
    assert.equal(`${ran.stdout}${ran.stderr}`, "");
  }
});
