import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { runBackendProbe } from "../src/backend/cli-env-probe.js";
import { CodexBackend } from "../src/backend/codex.js";

/**
 * AgEnD's codex probe only READS $CODEX_HOME/models_cache.json; codex writes
 * it. So re-reading the file is not a refresh — "🔄 Refresh models" (#886) has
 * to make codex fetch. Measured on codex 0.156.0: `codex debug models` refetches
 * when the cache is older than codex's own ~5-minute TTL and rewrites the file.
 *
 * A stub `codex` stands in for the real one here: it records how it was called
 * and writes the catalog the way codex does, which is what refreshModelCatalog
 * relies on.
 */

let root: string;
let bin: string;
let shared: string;
let calls: string;
const realPath = process.env.PATH;
const realCodexHome = process.env.CODEX_HOME;

const catalog = (...slugs: string[]) => JSON.stringify({
  fetched_at: new Date().toISOString(),
  models: slugs.map(slug => ({ slug, display_name: slug, visibility: "list" })),
});

function stubCodex(behaviour: "refetch" | "fail") {
  writeFileSync(join(bin, "codex"), [
    "#!/usr/bin/env bash",
    `printf '%s|%s\\n' "$*" "$CODEX_HOME" >> '${calls}'`,
    behaviour === "fail"
      ? "echo 'error: failed to fetch models' >&2; exit 1"
      : `printf '%s' '${catalog("gpt-6-astra", "gpt-5.6-sol")}' > "$CODEX_HOME/models_cache.json"`,
  ].join("\n"));
  chmodSync(join(bin, "codex"), 0o755);
  registerExecutableFixture(join(bin, "codex"));
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "agend-codex-refresh-"));
  bin = join(root, "bin");
  shared = join(root, "shared-codex-home");
  calls = join(root, "calls");
  mkdirSync(bin);
  mkdirSync(shared);
  writeFileSync(join(shared, "models_cache.json"), catalog("gpt-5.6-sol"));   // the stale list
  process.env.PATH = `${bin}:${realPath ?? ""}`;
  process.env.CODEX_HOME = shared;
});
afterEach(() => {
  process.env.PATH = realPath;
  if (realCodexHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = realCodexHome;
  rmSync(root, { recursive: true, force: true });
});

const recorded = () => existsSync(calls)
  ? readFileSync(calls, "utf8").trim().split("\n").map(l => { const [args, home] = l.split("|"); return { args, home }; })
  : [];

describe("CodexBackend.refreshModelCatalog", () => {
  it("makes codex refetch, so the next read sees a model the stale cache lacked", async () => {
    stubCodex("refetch");
    const backend = new CodexBackend(join(root, "instance"));
    expect((await backend.listModels()).map(m => m.id)).toEqual(["gpt-5.6-sol"]);

    await backend.refreshModelCatalog();

    expect((await backend.listModels()).map(m => m.id)).toEqual(["gpt-6-astra", "gpt-5.6-sol"]);
  });

  it("asks for the live catalog, never the bundled one", async () => {
    // `--bundled` means "skip refresh"; passing it would make the button a no-op.
    stubCodex("refetch");
    await new CodexBackend(join(root, "instance")).refreshModelCatalog();
    expect(recorded().map(c => c.args)).toEqual(["debug models"]);
  });

  it("refreshes the CODEX_HOME that listModels will read", async () => {
    // An instance with its own isolated home reads THAT cache, so the refetch
    // has to land there — refreshing the shared one would change nothing it shows.
    stubCodex("refetch");
    const instanceDir = join(root, "instance");
    mkdirSync(instanceDir, { recursive: true });
    const backend = new CodexBackend(instanceDir);
    const codexHome = (backend as any).isolatedCodexHome as string;
    mkdirSync(codexHome, { recursive: true });
    writeFileSync(join(codexHome, "models_cache.json"), catalog("gpt-5.6-sol"));

    await backend.refreshModelCatalog();

    expect(recorded()[0].home).toBe(codexHome);
    expect((await backend.listModels()).map(m => m.id)).toContain("gpt-6-astra");
  });

  it("explicit rediscovery uses the requested named account and reads the same home", async () => {
    stubCodex("refetch"); const home = join(root, "profile"); mkdirSync(home);
    const backend = new CodexBackend(join(root, "instance"));
    const config = { instanceDir: join(root, "instance"), instanceName: "w", workingDirectory: root, mcpServers: {}, credentialStoreHome: home };
    await backend.refreshModelCatalog(config);
    expect(recorded()[0].home).toBe(home); expect((await backend.listModels(config)).map(m => m.id)).toContain("gpt-6-astra");
    expect(JSON.parse(readFileSync(join(shared, "models_cache.json"), "utf8")).models).toHaveLength(1);
  });
  it("explicit provider discovery refuses a table-scoped lookalike or unproved profile before launching", async () => {
    stubCodex("refetch"); const backend = new CodexBackend(join(root, "instance")); const home = (backend as any).isolatedCodexHome;
    mkdirSync(home, { recursive: true }); writeFileSync(join(home, "config.toml"), '[x]\nmodel_provider = "own"\n');
    const config = { instanceDir: join(root, "instance"), instanceName: "w", workingDirectory: root, mcpServers: {}, backendOptions: { provider: "own" } };
    await expect(backend.refreshModelCatalog(config)).rejects.toThrow(); expect(recorded()).toEqual([]);
    writeFileSync(join(home, "config.toml"), 'model_provider = "own"\n');
    await expect(backend.refreshModelCatalog({ ...config, credentialStoreHome: join(root, "profile") })).rejects.toThrow(); expect(recorded()).toEqual([]);
    // A missing/corrupt provider cache is unavailable, never the default provider's documented fallback.
    writeFileSync(join(home, "models_cache.json"), "invalid"); expect(await backend.listModels(config)).toEqual([]);
  });
  it("explicit default discovery ignores a previous instance's custom-provider cache", async () => {
    stubCodex("refetch"); const backend = new CodexBackend(join(root, "instance")); const home = (backend as any).isolatedCodexHome;
    mkdirSync(home, { recursive: true }); writeFileSync(join(home, "models_cache.json"), catalog("foreign-private"));
    writeFileSync(join(home, "config.toml"), 'model_provider = "foreign"\n');
    const config = { instanceDir: join(root, "instance"), instanceName: "w", workingDirectory: root, mcpServers: {} };
    await backend.refreshModelCatalog(config); expect(recorded()[0].home).toBe(shared);
    expect((await backend.listModels(config)).map(m => m.id)).not.toContain("foreign-private");
  });

  it.each(['model_provider = "glm"\n', 'profile = "work"\n'])("explicit default refuses shared config selecting another provider/profile (%s)", async toml => {
    stubCodex("refetch");
    writeFileSync(join(shared, "config.toml"), toml);
    writeFileSync(join(shared, "models_cache.json"), catalog("foreign-account-model"));
    const fm = new FleetManager(root) as any;
    fm.fleetConfig = { defaults: { backend: "codex" }, instances: { w: { backend: "codex" } } };
    // Exercise the real models-only worker body on the same isolated fixture CLI, without spawning a Fleet or a worker.
    fm.runBackendProbeWorker = async (_key: string, input: Parameters<typeof runBackendProbe>[0]) => runBackendProbe(input).catch(() => null);
    try {
      expect(await fm.refreshModelCatalogFor("codex", "w")).toEqual({ refreshed: false, models: [] });
      expect(fm.modelCatalogFor("codex", "w")).toEqual([]);
      expect(recorded()).toEqual([]); // refused before even the vendor refresh command
    } finally { fm.stopCliEnvProbes(); }
  });

  it("ordinary Codex probes retain the documented fallback; explicit discovery cannot call it fresh", async () => {
    stubCodex("fail"); rmSync(join(shared, "models_cache.json"));
    const backend = new CodexBackend(join(root, "instance"));
    const config = { instanceDir: join(root, "instance"), instanceName: "w", workingDirectory: root, mcpServers: {} };
    expect((await backend.probeCLIEnv(config)).models.length).toBeGreaterThan(0);
    expect((await backend.probeCLIEnv({ ...config, catalogDiscovery: true } as any)).models).toEqual([]);
  });

  it("fails loudly when codex cannot fetch, so a stale list is not called fresh", async () => {
    stubCodex("fail");
    await expect(new CodexBackend(join(root, "instance")).refreshModelCatalog()).rejects.toThrow();
  });
});
import { registerExecutableFixture } from "./support/process-guard.js";

it("M-5675 a physical agent receipt blocks debug models before spawn, including through an alias", async () => {
  const { codexLocation, reserveCodexProcess, codexProcessHeld } = await import("../src/codex-holders.js");
  const { symlinkSync } = await import("node:fs");
  const alias = join(root, "alias");
  symlinkSync(shared, alias, "dir");
  stubCodex("refetch");
  const instanceDir = join(root, "instance");
  const backend = new CodexBackend(instanceDir);
  const config = { instanceDir, instanceName: "w", workingDirectory: root, mcpServers: {}, codexCatalogDataDir: root };
  expect((backend as any).binaryPath).toBe(join(bin, "codex"));
  const receipt = reserveCodexProcess(root, codexLocation(alias));
  try {
    await expect(backend.refreshModelCatalog(config)).rejects.toThrow("already in use");
    expect(recorded()).toEqual([]);
  } finally { receipt.exited(); }
  await backend.refreshModelCatalog(config);
  expect(recorded().map(c => c.args)).toEqual(["debug models"]);
  expect(codexProcessHeld(root, codexLocation(shared))).toBe(false);
});

it.skipIf(process.platform === "win32")("M-5700 publishes the exact PID before the vendor can run, and fences a cancelled worker", async () => {
  stubCodex("refetch");
  const instanceDir = join(root, "instance");
  const backend = new CodexBackend(instanceDir);
  const executable = join(bin, "codex");
  expect((backend as any).binaryPath).toBe(executable);
  writeFileSync(executable, [
    "#!/bin/sh",
    `echo "$$" > '${calls}'`,
    `cat '${root}'/codex-holders/*.json >> '${calls}'`,
  ].join("\n"));
  registerExecutableFixture(executable);
  const config = { instanceDir, instanceName: "w", workingDirectory: root, mcpServers: {}, codexCatalogDataDir: root };
  const catalogState = new Int32Array(new SharedArrayBuffer(4));
  Atomics.store(catalogState, 0, 2);
  await expect(runBackendProbe({ mode: "env", backend: "codex", refreshVendorCatalog: true, config, instanceDir, catalogState })).resolves.toBeNull();
  expect(existsSync(calls)).toBe(false);
  await backend.refreshModelCatalog(config);
  const [pid, record] = readFileSync(calls, "utf8").split("\n");
  expect(JSON.parse(record!)).toMatchObject({ keeper: true, pid: Number(pid) });
});
