// #5051 review: Settings → Advanced applies its writes one at a time and stops at the first refusal, and every write is
// validated against the whole fleet. A reporting edit must not depend on which row the editor lists first.
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import yaml from "js-yaml";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FleetManager } from "../src/fleet-manager.js";
import { handleSettingsRequest } from "../src/settings-api.js";
// @ts-expect-error -- browser module without declarations
import { fullModelRequests } from "../src/ui/settings-model.js";

const dirs: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(instances: Record<string, unknown>): { path: string; fm: FleetManager } {
  const dir = mkdtempSync(join(tmpdir(), "agend-reports-order-"));
  dirs.push(dir);
  const path = join(dir, "fleet.yaml");
  writeFileSync(path, yaml.dump({ defaults: {}, instances }));
  const fm = new FleetManager(dir);
  fm.loadConfig(path);
  return { path, fm };
}

function send(fm: FleetManager, method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const req = new EventEmitter() as EventEmitter & { method: string; destroy(): void };
    req.method = method;
    req.destroy = () => undefined;
    let status = 0;
    const res = { writeHead(code: number) { status = code; }, end(payload: string) { resolve({ status, body: JSON.parse(payload) }); } };
    try {
      expect(handleSettingsRequest(req as never, res as never, new URL(`http://localhost${url}`), fm as never)).toBe(true);
      if (body !== undefined) queueMicrotask(() => { req.emit("data", Buffer.from(JSON.stringify(body))); req.emit("end"); });
    } catch (err) { reject(err); }
  });
}

/** What the apply does with the editor's requests: each in order, stopping at the first one refused. */
async function apply(fm: FleetManager, edited: Record<string, unknown>): Promise<string[]> {
  const raw = (await send(fm, "GET", "/api/settings/fleet/raw")).body;
  const outcomes: string[] = [];
  for (const r of fullModelRequests({ defaults: raw.defaults ?? {}, instances: edited }, raw)) {
    const res = await send(fm, r.method, r.url, r.body);
    outcomes.push(`${r.method} ${r.url.split("/").pop()} ${res.status}${res.status === 200 ? "" : ` ${JSON.stringify(res.body)}`}`);
    if (res.status !== 200) break;
  }
  return outcomes;
}

const saved = (path: string) => (yaml.load(readFileSync(path, "utf8")) as any).instances;

describe("Advanced Settings applies a reporting edit in any row order (#5051)", () => {
  it("reverses a manager and its report with the new report listed first", async () => {
    const { path, fm } = fixture({ a: { working_directory: "/tmp/a" }, b: { working_directory: "/tmp/b", reports_to: "a" } });
    const outcomes = await apply(fm, { a: { working_directory: "/tmp/a", reports_to: "b" }, b: { working_directory: "/tmp/b" } });
    expect(outcomes.every(line => line.endsWith(" 200")), outcomes.join("\n")).toBe(true);
    expect(saved(path)).toEqual({ a: { working_directory: "/tmp/a", reports_to: "b" }, b: { working_directory: "/tmp/b" } });
  });

  it("reverses them when other fields change in the same edit", async () => {
    const { path, fm } = fixture({ a: { working_directory: "/tmp/a" }, b: { working_directory: "/tmp/b", reports_to: "a" } });
    const outcomes = await apply(fm, {
      a: { working_directory: "/tmp/a", description: "Now reports", reports_to: "b" },
      b: { working_directory: "/tmp/b", description: "Now leads" },
    });
    expect(outcomes.every(line => line.endsWith(" 200")), outcomes.join("\n")).toBe(true);
    expect(saved(path)).toEqual({
      a: { working_directory: "/tmp/a", description: "Now reports", reports_to: "b" },
      b: { working_directory: "/tmp/b", description: "Now leads" },
    });
  });

  it("adds a new manager listed after the report that points to it", async () => {
    const { path, fm } = fixture({ b: { working_directory: "/tmp/b" } });
    vi.spyOn(fm as any, "startInstanceUnattended").mockResolvedValue(undefined);
    const outcomes = await apply(fm, {
      b: { working_directory: "/tmp/b", reports_to: "c" },
      c: { working_directory: "/tmp/c", reports_to: "d" },
      d: { working_directory: "/tmp/d" },
    });
    expect(outcomes.every(line => line.endsWith(" 200")), outcomes.join("\n")).toBe(true);
    expect(saved(path)).toEqual({
      b: { working_directory: "/tmp/b", reports_to: "c" },
      c: { working_directory: "/tmp/c", reports_to: "d" },
      d: { working_directory: "/tmp/d" },
    });
  });

  it("moves a three-agent chain upside down", async () => {
    const { path, fm } = fixture({
      a: { working_directory: "/tmp/a" }, b: { working_directory: "/tmp/b", reports_to: "a" }, c: { working_directory: "/tmp/c", reports_to: "b" },
    });
    const edited = { a: { working_directory: "/tmp/a", reports_to: "b" }, b: { working_directory: "/tmp/b", reports_to: "c" }, c: { working_directory: "/tmp/c" } };
    const outcomes = await apply(fm, edited);
    expect(outcomes.every(line => line.endsWith(" 200")), outcomes.join("\n")).toBe(true);
    expect(saved(path)).toEqual(edited);
  });

  // Prism r2: an edit the fleet refuses is one write, so the refusal keeps the old parent.
  it.each([
    ["a misspelled parent", { lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", reports_to: "leda" } }],
    ["a misspelled parent with another field changed", { lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", description: "New", reports_to: "leda" } }],
    ["a cycle", { lead: { working_directory: "/tmp/lead", reports_to: "worker" }, worker: { working_directory: "/tmp/worker", reports_to: "lead" } }],
    ["a parent on itself", { lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", reports_to: "worker" } }],
  ])("keeps the old parent when the edit is refused: %s", async (_label, edited) => {
    const start = { lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", reports_to: "lead" } };
    const { path, fm } = fixture(start);
    const outcomes = await apply(fm, edited);
    expect(outcomes.at(-1), outcomes.join("\n")).not.toMatch(/ 200$/);
    expect(saved(path).worker.reports_to).toBe("lead");
    expect(fm.fleetConfig!.instances.worker.reports_to).toBe("lead");
  });

  // Prism r3: a valid graph whose prerequisite write is refused. The old parent stays until the new one commits.
  it("keeps the old parent when the new manager it would move under is refused", async () => {
    const { path, fm } = fixture({ lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", reports_to: "lead" } });
    vi.spyOn(fm as any, "startInstanceUnattended").mockResolvedValue(undefined);
    const outcomes = await apply(fm, {
      lead: { working_directory: "/tmp/lead" },
      worker: { working_directory: "/tmp/worker", reports_to: "boss" },
      boss: { working_directory: 5 },
    });
    expect(outcomes.at(-1), outcomes.join("\n")).toMatch(/^POST boss 400/);
    expect(saved(path).worker.reports_to).toBe("lead");
    expect(fm.fleetConfig!.instances.worker.reports_to).toBe("lead");
    expect(saved(path)).not.toHaveProperty("boss");
  });

  it("keeps the old parent when the agent's own field change is refused", async () => {
    const { path, fm } = fixture({ lead: { working_directory: "/tmp/lead" }, boss: { working_directory: "/tmp/boss" }, worker: { working_directory: "/tmp/worker", reports_to: "lead" } });
    const outcomes = await apply(fm, {
      lead: { working_directory: "/tmp/lead" }, boss: { working_directory: "/tmp/boss" },
      worker: { working_directory: 5, reports_to: "boss" },
    });
    expect(outcomes.at(-1), outcomes.join("\n")).not.toMatch(/ 200$/);
    expect(saved(path).worker).toEqual({ working_directory: "/tmp/worker", reports_to: "lead" });
  });

  it("moves reports off a removed manager onto a new one", async () => {
    const { path, fm } = fixture({ lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", reports_to: "lead" } });
    vi.spyOn(fm as any, "startInstanceUnattended").mockResolvedValue(undefined);
    vi.spyOn(fm as any, "removeInstance").mockImplementation(async (name: unknown) => { const n = name as string; delete fm.fleetConfig!.instances[n]; (fm as any).saveFleetConfig(); });
    const outcomes = await apply(fm, { worker: { working_directory: "/tmp/worker", reports_to: "boss" }, boss: { working_directory: "/tmp/boss" } });
    expect(outcomes.every(line => line.endsWith(" 200")), outcomes.join("\n")).toBe(true);
    expect(outcomes.at(-1)).toMatch(/^DELETE lead/);
    expect(saved(path)).toEqual({ worker: { working_directory: "/tmp/worker", reports_to: "boss" }, boss: { working_directory: "/tmp/boss" } });
  });

  // Prism r4: the order follows the whole final graph, unchanged edges included.
  it("reverses a chain whose middle edge is unchanged, with the new report listed first", async () => {
    const { path, fm } = fixture({ a: { working_directory: "/tmp/a" }, b: { working_directory: "/tmp/b", reports_to: "c" }, c: { working_directory: "/tmp/c", reports_to: "a" } });
    const edited = { a: { working_directory: "/tmp/a", reports_to: "b" }, b: { working_directory: "/tmp/b", reports_to: "c" }, c: { working_directory: "/tmp/c" } };
    const outcomes = await apply(fm, edited);
    expect(outcomes, outcomes.join("\n")).toEqual(["PATCH c 200", "PATCH a 200"]);
    expect(saved(path)).toEqual(edited);
  });

  // Prism r4: fields and parent that are valid only together go in one write.
  it("promotes a report to General while removing its parent, in one write", async () => {
    const { path, fm } = fixture({ lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", reports_to: "lead" } });
    const outcomes = await apply(fm, { lead: { working_directory: "/tmp/lead" }, worker: { working_directory: "/tmp/worker", general_topic: true } });
    expect(outcomes, outcomes.join("\n")).toEqual(["PATCH worker 200"]);
    expect(saved(path).worker).toEqual({ working_directory: "/tmp/worker", general_topic: true });
  });

  it("refuses a parent on General as one write", async () => {
    const { path, fm } = fixture({ general: { working_directory: "/tmp/g", general_topic: true }, lead: { working_directory: "/tmp/lead" } });
    const outcomes = await apply(fm, { general: { working_directory: "/tmp/g", general_topic: true, reports_to: "lead" }, lead: { working_directory: "/tmp/lead" } });
    expect(outcomes, outcomes.join("\n")).toHaveLength(1);
    expect(outcomes[0]).not.toMatch(/ 200$/);
    expect(saved(path).general).not.toHaveProperty("reports_to");
  });
});
