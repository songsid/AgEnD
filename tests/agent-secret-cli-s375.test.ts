import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { registerAgentSecretCommand, runAgentSecretCommand } from "../src/agent-secret-cli.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { drainAgentSecretNotices } from "../src/agent-secret-notice.js";
import { takeExclusiveLease } from "../src/state-lease.js";
import { getLocale, setLocale } from "../src/locale.js";
import { advance, newAttemptId, openAttempt } from "../src/update-journal.js";

const homes: string[] = [];
const long = "fixture-only-987654321", options = { savedBy: "fixture" };
afterEach(() => { for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true }); });
function setup() {
  const home = mkdtempSync(join(tmpdir(), "agend-s375-cli-"));
  homes.push(home);
  const store = new AgentSecretStore(home, "atlas");
  async function run(args: string[]) {
    const output = new PassThrough(), errors = new PassThrough();
    let stdout = "", stderr = "";
    output.setEncoding("utf8").on("data", text => { stdout += text; });
    errors.setEncoding("utf8").on("data", text => { stderr += text; });
    return { code: await runAgentSecretCommand(args, { store: () => store, output, errors }), stdout, stderr };
  }
  return { home, store, run };
}

it("injects only the selected fields, masks both child streams and passes through its exit status", async () => {
  const { store, run } = setup();
  store.put("token", long, options);
  store.put("outside", "another-fixture", options);
  const command = [
    "process.stdout.write(process.env.FIXTURE.slice(0,4))",
    "process.stderr.write(process.env.FIXTURE.slice(0,4))",
    "setTimeout(() => { process.stdout.write(process.env.FIXTURE.slice(4) + ':' + (process.env.OUTSIDE_RAW ?? 'absent')); process.stderr.write(process.env.FIXTURE.slice(4)); process.exitCode=23 }, 5)",
  ].join(";");
  expect(await run(["exec", "--env", "FIXTURE=token.raw", "--", process.execPath, "-e", command])).toEqual({
    code: 23, stdout: "«token.raw»:absent", stderr: "«token.raw»",
  });
  expect((await run(["exec", "--env", "NODE_OPTIONS=token.raw", "--", process.execPath])).code).toBe(2);
  expect((await run(["exec", "--env", "ENV=token.raw", "--", process.execPath])).code).toBe(2);
  expect((await run(["exec", "--env", "AGEND_HOME=token.raw", "--", process.execPath])).code).toBe(2);
});

it("shows metadata and allows get only at the secret level", async () => {
  const { store, run } = setup();
  store.put("hidden", long, options);
  store.put("readable", "fixture-not-trimmed\n", { ...options, level: "secret" });
  const list = await run(["list", "--json"]);
  expect(list.code).toBe(0);
  expect(list.stdout).not.toContain(long);
  expect(JSON.parse(list.stdout)).toMatchObject([{ name: "hidden", level: "top_secret" }, { name: "readable", level: "secret" }]);
  expect(await run(["get", "readable.raw"])).toEqual({ code: 0, stdout: "fixture-not-trimmed\n", stderr: "" });
  expect(await run(["get", "hidden.raw"])).toMatchObject({ code: 4, stdout: "" });
  expect(await run(["get", "absent.raw"])).toMatchObject({ code: 3, stdout: "" });
});

it("records test results without output or injected values and queues the owner's notices", async () => {
  const { store, run } = setup();
  store.put("token", long, options);
  expect((await run(["inspect", "token"])).stdout).not.toContain(long);
  expect(await run(["split", "token", "--map", "#1=value"])).toMatchObject({ code: 0, stdout: "value\n" });
  const child = "process.stdout.write(process.env.TOKEN_VALUE); process.stderr.write(process.env.TOKEN_RAW ?? 'absent')";
  const tested = await run(["test", "token", "--", process.execPath, "-e", child, long]);
  expect(tested).toEqual({ code: 0, stdout: "«token.value»", stderr: "absent" });
  expect(store.list()).toMatchObject([{ test: { state: "passed", exit: 0, command: "[redacted]" }, fields: { value: { length: long.length } } }]);
  const notices: string[] = [];
  drainAgentSecretNotices(store, text => notices.push(text));
  drainAgentSecretNotices(store, text => notices.push(text));
  expect(notices).toHaveLength(2);
  expect(notices.join(" ")).toContain("Passed");
  expect(notices.join(" ")).not.toContain(long);
  expect(store.use("token").fields.raw).toBeUndefined();
});

function configureRegisteredCli(home: string) {
  const config = join(home, "fleet.yaml");
  const workspace = join(home, "workspace");
  mkdirSync(workspace);
  writeFileSync(config, `instances:\n  atlas:\n    working_directory: ${workspace}\n`);
  vi.stubEnv("AGEND_HOME", home);
  vi.stubEnv("AGEND_INSTANCE_NAME", "atlas");
  vi.stubEnv("AGEND_FLEET_DATA_DIR", home);
  vi.stubEnv("AGEND_FLEET_CONFIG_PATH", config);
  return (args: string[]) => {
    const program = new Command().enablePositionalOptions();
    registerAgentSecretCommand(program, home);
    return program.parseAsync(["secret", ...args], { from: "user" });
  };
}

it("preserves the separator and child arguments through the registered CLI", async () => {
  const { home, store } = setup();
  store.put("token", long, options);
  const registered = configureRegisteredCli(home);
  const originalStatus = process.exitCode;
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    await registered(["test", "token", "--", process.execPath, "-e",
      "process.exitCode = process.env.TOKEN_RAW && process.argv[1] === '--help' ? 0 : 23",
      "--", "--help"]);
    expect(process.exitCode).toBe(0);
    expect(stderr).not.toHaveBeenCalled();
    expect(store.list()[0]).toMatchObject({ test: { state: "passed", exit: 0 } });
  } finally {
    process.exitCode = originalStatus;
    stderr.mockRestore();
    vi.unstubAllEnvs();
  }
});

it("holds split and test during an update, while list reads without repairing metadata", async () => {
  const { home, store } = setup();
  store.put("token", long, options);
  store.split("token", "#1=value");
  const sealed = join(store.directory, "token.enc");
  const sidecar = join(store.directory, "token.meta.json");
  const before = readFileSync(sealed);
  writeFileSync(sidecar, "{}", { mode: 0o600 });
  const opened = openAttempt(home, {
    id: newAttemptId(new Date(), "a375a375"), kind: "update", updater: { pid: process.pid, start: { processStart: "fixture" } },
    from: { name: "@songsid/agend", version: "2.5.0", integrity: null },
    to: { name: "@songsid/agend", version: "2.5.1", integrity: null },
  });
  if (!opened.ok) throw new Error(opened.reason);
  let attempt = opened.attempt;
  for (const stage of ["barrier", "stopping", "snapshotted", "installing", "trial"] as const) attempt = advance(home, attempt, stage);
  const exclusive = takeExclusiveLease(home, 0);
  if (!exclusive.ok) throw new Error(exclusive.reason);
  const registered = configureRegisteredCli(home);
  const originalStatus = process.exitCode, originalLocale = getLocale();
  const stdout = vi.spyOn(process.stdout, "write").mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    setLocale("en");
    await registered(["split", "token", "--map", "#1=other"]);
    expect(process.exitCode).toBe(4);
    await registered(["test", "token", "--", process.execPath, "-e", ""]);
    expect(process.exitCode).toBe(4);
    expect(stderr.mock.calls).toEqual([
      ["AgEnD is finishing an update. Try again in a moment.\n"],
      ["AgEnD is finishing an update. Try again in a moment.\n"],
    ]);
    expect(readFileSync(sealed)).toEqual(before);
    await registered(["list", "--json"]);
    expect(process.exitCode).toBe(0);
    expect(JSON.parse(String(stdout.mock.calls[0]?.[0]))).toMatchObject([{ name: "token", state: "split" }]);
    expect(readFileSync(sidecar, "utf8")).toBe("{}");
  } finally {
    exclusive.lease.release();
    process.exitCode = originalStatus;
    setLocale(originalLocale);
    stdout.mockRestore();
    stderr.mockRestore();
    vi.unstubAllEnvs();
  }
});

it.each([0, 1])("M-4458 excludes other records' values and arguments from test metadata and notices (exit %i)", async exit => {
  const { store, run } = setup();
  store.put("token", long, options);
  const other = "fixture-for-another-record";
  store.put("other", other, options);
  const script = "process.exit(" + exit + ")";
  expect((await run(["test", "token", "--", process.execPath, "-e", script, other])).code).toBe(exit);
  const meta = readFileSync(join(store.directory, "token.meta.json"), "utf8");
  const notices: string[] = [];
  drainAgentSecretNotices(store, text => notices.push(text));
  expect(notices).toHaveLength(1);
  for (const result of [meta, notices[0]!, JSON.stringify(store.list())]) {
    expect(result).not.toContain(other);
    expect(result).not.toContain(script);
    expect(result).toContain("node");
  }
  expect(JSON.parse(meta).test).toMatchObject({ command: process.platform === "win32" ? "node.exe" : "node", exit });
});
