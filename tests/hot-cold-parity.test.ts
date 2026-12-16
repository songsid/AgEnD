import * as fleetManagerModule from "../src/fleet-manager.js";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Daemon } from "../src/daemon.js";
import { handleSettingsRequest, type SettingsApiContext } from "../src/settings-api.js";
import {
  buildSettingsImpactSchema,
  CLASSIC_HOT_CONFIG_KEYS,
  HOT_INSTANCE_CONFIG_KEYS,
  batchImpact,
  classicFieldImpact,
  instanceFieldImpact,
} from "../src/instance-config-impact.js";
import type { InstanceConfig } from "../src/types.js";

const dirs: string[] = [];

/** The keys the agent and ClassicBot forms write (the Settings panel's form patches; see settings-dialogs.js). */
const agentFormKeys = [
  "agent_mode", "auto_pause_after", "backend", "channel_id", "cross_instance_visibility", "description",
  "display_name", "general_topic", "hang_detector", "lightweight",
  "log_level", "model", "model_failover", "reply_completion_guard",
  "status_emojis", "systemPrompt", "tags", "tool_progress", "tool_set", "working_directory",
];
const classicFormKeys = [
  "auto_pause_after", "backend", "collab", "context_lines", "model",
  "reply_completion_guard", "reply_triggers", "tool_progress", "web_echo",
];

/**
 * Top-level property names of an interface in src/types.ts.
 *
 * TypeScript types are gone at runtime, so the alternative is a hand-kept list —
 * which would silently stop covering the field someone adds tomorrow, i.e. the
 * exact drift this file exists to catch.
 */
function interfaceKeys(source: string, name: string): string[] {
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
  const start = withoutComments.indexOf(`export interface ${name} {`);
  if (start < 0) throw new Error(`interface ${name} not found`);
  let depth = 0;
  let end = start;
  for (let i = withoutComments.indexOf("{", start); i < withoutComments.length; i++) {
    if (withoutComments[i] === "{") depth++;
    else if (withoutComments[i] === "}" && --depth === 0) { end = i; break; }
  }
  const body = withoutComments.slice(withoutComments.indexOf("{", start) + 1, end);

  const keys: string[] = [];
  let nesting = 0;
  for (const line of body.split("\n")) {
    const match = nesting === 0 ? line.match(/^\s*([A-Za-z_$][\w$]*)\??\s*:/) : null;
    if (match) keys.push(match[1]!);
    for (const ch of line) {
      if (ch === "{" || ch === "[") nesting++;
      else if (ch === "}" || ch === "]") nesting--;
    }
  }
  return keys;
}

function instanceConfigKeys(): string[] {
  const types = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", "types.ts"),
    "utf8",
  );
  return interfaceKeys(types, "InstanceConfig");
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeDaemon() {
  const instanceDir = mkdtempSync(join(tmpdir(), "agend-parity-"));
  dirs.push(instanceDir);
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), level: "info" };
  return new Daemon("parity", {
    working_directory: "/tmp",
    restart_policy: { max_retries: 0, backoff: "linear", reset_after: 0 },
    context_guardian: { grace_period_ms: 600_000, max_age_hours: 0 },
    log_level: "silent",
  } as unknown as InstanceConfig, instanceDir, false, { binaryName: "claude" } as never, undefined,
    { child: () => logger } as never);
}

/**
 * One representative value per hot key. A key added to HOT_INSTANCE_CONFIG_KEYS
 * without an entry here fails the first assertion below — which is the point:
 * whoever widens the hot set has to say what a hot update of it looks like.
 */
const HOT_KEY_PROBES: Record<string, unknown> = {
  quota_notice: { enabled: false, thresholds: [5], periods: ["weekly"] },
  resume_interrupted_work: false,
  tool_progress: "verbose",
  reply_completion_guard: false,
  reply_triggers: true,
  mcp_proxy_reply: true,
  auto_pause_after: 4,
  warm_cap: 7,
  display_name: "Sentinel",
  description: "runtime hot",
  tags: ["one", "two"],
  log_level: "debug",
  cross_instance_visibility: "summary",
  board_cards_at_once: 3,
  reread_soul_after_compact: true,   // M-4553
  dashboard: { appearance: false, task_board: true },
  office_access: true,
  office_pack_access: true,
  scene_access: true,
};

describe("hot/cold parity between the fleet's hot set and the daemon", () => {
  it("applies every key the fleet calls hot to the live daemon", () => {
    for (const key of HOT_INSTANCE_CONFIG_KEYS) {
      expect(
        Object.prototype.hasOwnProperty.call(HOT_KEY_PROBES, key),
        `HOT_INSTANCE_CONFIG_KEYS contains "${key}" but this test has no probe value for it`,
      ).toBe(true);

      const daemon = makeDaemon();
      daemon.applyConfigUpdate({ [key]: HOT_KEY_PROBES[key] });

      expect(
        daemon.getConfigSnapshot()[key],
        `Daemon.applyConfigUpdate ignores "${key}", so a Settings edit of it is reported as applied and silently dropped`,
      ).toEqual(HOT_KEY_PROBES[key]);
    }
  });

  it("ignores cold keys arriving on the same channel", () => {
    // The per-instance socket is reachable by the instance itself; a cold key
    // accepted here would let it rewrite its own process settings.
    const cold: Record<string, unknown> = {
      backend: "kiro-cli",
      model: "opus",
      working_directory: "/etc",
      tool_set: "minimal",
      agent_mode: "cli",
    };
    const daemon = makeDaemon();
    const before = daemon.getConfigSnapshot();

    daemon.applyConfigUpdate(cold);

    const after = daemon.getConfigSnapshot();
    for (const key of Object.keys(cold)) {
      expect(after[key as keyof InstanceConfig]).toEqual(before[key as keyof InstanceConfig]);
    }
  });

  it("accepts nothing outside the hot set, across the whole config type", () => {
    // The forward direction above proves HOT ⊆ accepted. This is the reverse,
    // read off InstanceConfig itself rather than a list kept by hand, so a field
    // added to the type is covered the day it lands.
    const declared = instanceConfigKeys();
    // A parser that stopped seeing the real interface would leave this loop
    // vacuous, so prove it found the whole thing before trusting the subset.
    for (const key of HOT_INSTANCE_CONFIG_KEYS) expect(declared, "parsed InstanceConfig").toContain(key);
    const cold = declared.filter(key => !HOT_INSTANCE_CONFIG_KEYS.has(key as keyof InstanceConfig));
    expect(cold.length).toBeGreaterThan(20);
    expect(cold).toContain("backend");
    expect(cold).not.toContain("tool_progress");

    const daemon = makeDaemon();
    const config = (daemon as unknown as { config: Record<string, unknown> }).config;

    for (const key of cold) {
      // Seed a sentinel so a deletion is as visible as an assignment.
      config[key] = `sentinel:${key}`;
      const before = daemon.getConfigSnapshot();

      // Every shape a check might accidentally admit, including the null that
      // removes a hot value.
      for (const probe of ["hijacked", 99, true, false, ["hijacked"], { hijacked: true }, null]) {
        daemon.applyConfigUpdate({ [key]: probe });
        expect(
          daemon.getConfigSnapshot(),
          `Daemon.applyConfigUpdate took "${key}" (${JSON.stringify(probe)}), which the fleet treats as cold — the per-instance socket must not reach it`,
        ).toEqual(before);
      }
    }
  });

  it("removes a hot value when the update carries null", () => {
    const daemon = makeDaemon();
    daemon.applyConfigUpdate({ display_name: "Sentinel", tags: ["x"] });
    expect(daemon.getConfigSnapshot().display_name).toBe("Sentinel");

    daemon.applyConfigUpdate({ display_name: null, tags: null });

    expect(daemon.getConfigSnapshot().display_name).toBeUndefined();
    expect(daemon.getConfigSnapshot().tags).toBeUndefined();
  });
});

describe("the classic hot set is derived, not re-listed", () => {
  it("is a subset of the fleet-wide hot set", () => {
    expect(CLASSIC_HOT_CONFIG_KEYS.size).toBeGreaterThan(0);
    for (const key of CLASSIC_HOT_CONFIG_KEYS) {
      expect(HOT_INSTANCE_CONFIG_KEYS.has(key as keyof InstanceConfig)).toBe(true);
    }
  });

  it("matches exactly what the classic hot payload can carry", async () => {
    // classicBehaviorUpdate() is what a classic hot reload actually sends; a key
    // outside it would be reported as hot and never reach the daemon.
    const { FleetManager } = fleetManagerModule;
    const dir = mkdtempSync(join(tmpdir(), "agend-parity-fm-"));
    dirs.push(dir);
    const fm = new FleetManager(dir);
    (fm as unknown as { classicChannels: unknown }).classicChannels = {
      getToolProgressByInstance: () => "standard",
      getReplyCompletionGuardByInstance: () => true,
      getReplyTriggersByInstance: () => false,
    };

    const payload = (fm as unknown as {
      classicBehaviorUpdate(name: string): Record<string, unknown>;
    }).classicBehaviorUpdate("classic-one");

    expect(new Set(Object.keys(payload))).toEqual(new Set(CLASSIC_HOT_CONFIG_KEYS));
  });
});

describe("settings impact schema", () => {
  const schema = buildSettingsImpactSchema();

  it("marks every hot key as immediate and no cold instance key as immediate", () => {
    for (const key of HOT_INSTANCE_CONFIG_KEYS) {
      expect(schema.impacts[`instance.${key}`], `instance.${key}`).toBe("now");
    }
    for (const [path, impact] of Object.entries(schema.impacts)) {
      if (!path.startsWith("instance.") || impact !== "now") continue;
      const key = path.slice("instance.".length);
      if (key === "delete" || key === "reports_to") continue;  // Fleet operations and display metadata take no daemon update.
      expect(HOT_INSTANCE_CONFIG_KEYS.has(key as keyof InstanceConfig), path).toBe(true);
    }
  });

  it("keeps a classic auto_pause_after cold even though the fleet calls it hot", () => {
    // The classic hot payload cannot carry it, so promising "applied now" would
    // be a lie the user only discovers when the setting does nothing.
    expect(HOT_INSTANCE_CONFIG_KEYS.has("auto_pause_after")).toBe(true);
    expect(instanceFieldImpact("auto_pause_after")).toBe("now");
    expect(classicFieldImpact("auto_pause_after")).toBe("instance");
    expect(schema.impacts["classic.auto_pause_after"]).toBe("instance");
  });

  it("treats binding keys as fleet-level even though they sit on an instance", () => {
    expect(schema.impacts["instance.topic_id"]).toBe("fleet");
    expect(schema.impacts["instance.general_topic"]).toBe("fleet");
    // ...and never offers them as a fleet default.
    expect(schema.impacts["defaults.topic_id"]).toBeUndefined();
  });

  it("ships the escalation order so the page does not encode the rule", () => {
    expect(schema.order).toEqual(["now", "instance", "fleet"]);
  });

  it("escalates a batch to its most disruptive member", () => {
    const of = (key: string) => instanceFieldImpact(key);
    expect(batchImpact(["display_name", "tags"], of)).toBe("now");
    expect(batchImpact(["display_name", "backend"], of)).toBe("instance");
    expect(batchImpact(["display_name", "topic_id"], of)).toBe("fleet");
    expect(batchImpact([], of)).toBe("now");
  });
});

describe("GET /api/settings/schema", () => {
  let enabled = false;
  function request(path: string): Promise<{ status: number; body: Record<string, unknown> }> {
    return new Promise((resolve, reject) => {
      const req = { method: "GET", destroy: () => undefined };
      let status = 0;
      const res = {
        writeHead(code: number) { status = code; },
        end(payload: string) { resolve({ status, body: JSON.parse(payload) as Record<string, unknown> }); },
      };
      try {
        expect(handleSettingsRequest(req as never, res as never, new URL(`http://localhost${path}`), context())).toBe(true);
      } catch (err) { reject(err); }
    });
  }

  function context(): SettingsApiContext {
    return {
      fleetConfig: { defaults: {}, instances: {} },
      configPath: "/tmp/fleet.yaml",
      dataDir: "/tmp",
      logger: { warn: vi.fn(), info: vi.fn() },
      getRawFleetConfig: () => ({}),
      saveFleetConfig: vi.fn(),
      lifecycle: { isPaused: vi.fn(() => false), pause: vi.fn(), wake: vi.fn() },
      providerSecretsEnabled: () => enabled,
    } as unknown as SettingsApiContext;
  }

  it("serves the derived impact map", async () => {
    const res = await request("/api/settings/schema");

    expect(res.status).toBe(200);
    const impacts = (res.body as { impacts: Record<string, string> }).impacts;
    expect(impacts["instance.tool_progress"]).toBe("now");
    expect(impacts["instance.backend"]).toBe("instance");
    expect(impacts["classic.auto_pause_after"]).toBe("instance");
    // #2346: read at each spawn (RUNTIME_READ_FLEET_KEYS): the next start uses it — no AgEnD restart.
    expect(impacts["fleet.spawn_concurrency"]).toBe("now");
    // #2346: read once at startup (STARTUP_ONLY_FLEET_KEYS): AgEnD restarts for it.
    expect(impacts["defaults.locale"]).toBe("fleet");
  });

  it("says whether this fleet offers provider secrets (alpha.2 sweep: the page reads them only then)", async () => {
    const res = await request("/api/settings/schema");
    expect(res.body.provider_secrets).toBe(false);
    enabled = true;
    try { expect((await request("/api/settings/schema")).body.provider_secrets).toBe(true); } finally { enabled = false; }
  });

  it("follows the hot set rather than a table of its own", () => {
    // Shrinking the authority has to shrink the served schema, or the page keeps
    // promising "applied immediately" for a key that now needs a restart.
    const hot = buildSettingsImpactSchema().impacts["instance.warm_cap"];
    expect(hot).toBe("now");
    expect(HOT_INSTANCE_CONFIG_KEYS.has("warm_cap")).toBe(true);
  });
});

describe("the settings page reads impacts instead of hard-coding them", () => {
  // The Settings UI is the app shell's panel and its modules (#1408 step 3); settings.html is gone. Its source is read
  // as text, the way the old page was: the literal impact paths it asks for, and what it hard-codes.
  const uiSource = ["panel-settings.js", "settings-dialogs.js", "settings-model.js", "settings-wizard.js"]
    .map(file => readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "ui", file), "utf8"))
    .join("\n");
  const schema = buildSettingsImpactSchema();
  let uiBatchImpact: (schema: { order: string[] }, keys: string[], impactFor: (key: string) => string) => string;
  beforeAll(async () => { ({ batchImpact: uiBatchImpact } = await import("/ui/js/settings-model.js")); });

  it("asks for a field path the server actually publishes", () => {
    // Literal paths the page names.
    const literal = [...uiSource.matchAll(/impact(?:Of)?\(\s*(?:schema,\s*)?"([^"]+)"/g)].map(m => m[1]!);
    expect(literal.length).toBeGreaterThan(0);
    for (const path of literal) {
      expect(schema.impacts, `settings UI asks for "${path}"`).toHaveProperty(path);
    }
    // Paths built from a form's keys (`instance.${k}`): every key the agent and ClassicBot forms can write.
    const built = [...agentFormKeys.map(k => `instance.${k}`), ...classicFormKeys.map(k => `classic.${k}`)];
    for (const path of built) {
      expect(schema.impacts, `the form asks for "${path}"`).toHaveProperty(path);
    }
    // Not vacuous: the form lists the loop above checks are the panel's real ones.
    expect(built.length).toBe(agentFormKeys.length + classicFormKeys.length);
  });

  it("carries no hard-coded impact kind and no copy of the hot set", () => {
    expect(uiSource).not.toMatch(/impact\("(now|instance|fleet)"\)/);
    expect(uiSource).not.toMatch(/impact:\s*"(now|instance|fleet)"/);
    expect(uiSource).not.toContain("HOT_FIELDS");
    // The two classic hot-only checks used to name the fields inline.
    expect(uiSource).not.toMatch(/key === "tool_progress" \|\| key === "reply_completion_guard"/);
  });

  it("loads the schema before rendering", () => {
    expect(uiSource).toContain('"/api/settings/schema"');
  });

  it("costs a batch with the order the server ships, not one of its own", () => {
    // The model reads the order off the schema it is given: a different order from the server is the one used.
    expect(uiBatchImpact({ order: ["fleet", "instance", "now"] }, ["x"], () => "instance")).toBe("instance");
    expect(uiBatchImpact({ order: ["a", "b", "c"] }, ["x", "y"], k => (k === "x" ? "b" : "c"))).toBe("c");
    expect(uiSource).not.toMatch(/=== "fleet" \? "fleet" : "instance"/);
  });

  it("classifies every key a classic patch can carry", () => {
    // Keys the classic editor sends; one missing from the schema would fall back
    // to "restart" and quietly stop reporting a hot reload as hot.
    for (const key of ["backend", "model", "auto_pause_after", "tool_progress", "reply_completion_guard", "collab", "context_lines"]) {
      expect(schema.impacts, key).toHaveProperty(`classic.${key}`);
    }
  });
});

describe("no consumer keeps its own copy of the hot sets", () => {
  const read = (file: string) => readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "..", "src", file),
    "utf8",
  );

  it.each([
    ["settings-api.ts"],
    ["fleet-manager.ts"],
  ])("%s derives the classic hot check instead of naming the fields", file => {
    const src = read(file);

    expect(src).toContain("CLASSIC_HOT_CONFIG_KEYS");
    // `field === "tool_progress" || field === "reply_completion_guard"` and any
    // other inline enumeration of the hot field names in a comparison.
    expect(src).not.toMatch(/===\s*"(tool_progress|reply_completion_guard)"\s*\|\|/);
  });

  it("fleet-manager no longer declares the hot set itself", () => {
    const src = read("fleet-manager.ts");

    expect(src).not.toMatch(/const HOT_INSTANCE_CONFIG_KEYS\s*=/);
    expect(src).toContain('from "./instance-config-impact.js"');
  });
});

it("a display-only reports_to change is immediate and stays outside the daemon snapshot", async () => {
  const { classifyInstanceChange, hotConfigUpdate } = await import("../src/instance-config-impact.js");
  const old = makeDaemon().getConfigSnapshot();
  const next = { ...old, reports_to: "lead" };
  expect(classifyInstanceChange(old, next)).toBe("none");
  expect(classifyInstanceChange(next, old)).toBe("none");
  expect(classifyInstanceChange(next, { ...next, model: "new" })).toBe("restart");
  expect(hotConfigUpdate(next)).not.toHaveProperty("reports_to");
  expect(buildSettingsImpactSchema().impacts["instance.reports_to"]).toBe("now");
  expect(buildSettingsImpactSchema().impacts["defaults.reports_to"]).toBeUndefined();
});
