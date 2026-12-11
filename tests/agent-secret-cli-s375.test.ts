import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { Command } from "commander";
import { afterEach, expect, it, vi } from "vitest";
import { registerAgentSecretCommand, runAgentSecretCommand } from "../src/agent-secret-cli.js";
import { AgentSecretStore } from "../src/agent-secret-store.js";
import { drainAgentSecretNotices } from "../src/agent-secret-notice.js";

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

it("preserves the separator and child arguments through the registered CLI", async () => {
  const { home, store } = setup();
  store.put("token", long, options);
  const config = join(home, "fleet.yaml");
  const workspace = join(home, "workspace");
  mkdirSync(workspace);
  writeFileSync(config, `instances:\n  atlas:\n    working_directory: ${workspace}\n`);
  vi.stubEnv("AGEND_HOME", home);
  vi.stubEnv("AGEND_INSTANCE_NAME", "atlas");
  vi.stubEnv("AGEND_FLEET_DATA_DIR", home);
  vi.stubEnv("AGEND_FLEET_CONFIG_PATH", config);
  const originalStatus = process.exitCode;
  const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    const program = new Command().enablePositionalOptions();
    registerAgentSecretCommand(program, home);
    await program.parseAsync(["secret", "test", "token", "--", process.execPath, "-e",
      "process.exitCode = process.env.TOKEN_RAW && process.argv[1] === '--help' ? 0 : 23",
      "--", "--help"], { from: "user" });
    expect(process.exitCode).toBe(0);
    expect(stderr).not.toHaveBeenCalled();
    expect(store.list()[0]).toMatchObject({ test: { state: "passed", exit: 0 } });
  } finally {
    process.exitCode = originalStatus;
    stderr.mockRestore();
    vi.unstubAllEnvs();
  }
});
