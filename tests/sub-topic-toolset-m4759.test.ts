/**
 * M-4759 (the user 12-18, the leader's ruling): a sub-topic a person starts (or accepts) is its parent's copy — the
 * parent's own tool_set, never above it — so the agent grant cap (#804/#814, toolSetGrantCap(full) = coordinator) no
 * longer refuses a sub-topic of a `full` agent. An agent's own create_instance keeps the cap. Any refusal the start dialog
 * still meets is coded and worded by the page (no instance id, no #804/#814 text).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FleetManager } from "../src/fleet-manager.js";
import { SUB_TOPIC_TOOL_SET_REFUSAL } from "../src/instance-lifecycle.js";
import { resolveToolSet } from "../src/tool-permissions.js";
import { installDom, type MiniPage } from "./helpers/mini-dom.js";

const dirs: string[] = [];
let dom: MiniPage | null = null;
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); dom?.restore(); dom = null; for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });

/** A web-only Fleet whose parent "weaver" runs `full`: its own tool_set, or the defaults' (as the user's Weaver may). */
function fleet(how: "own" | "defaults") {
  const dataDir = mkdtempSync(join(tmpdir(), "agend-m4759-")); dirs.push(dataDir);
  vi.stubEnv("AGEND_HOME", dataDir);
  const parentDir = join(dataDir, "weaver"); mkdirSync(parentDir);
  const configPath = join(dataDir, "fleet.yaml");
  writeFileSync(configPath, (how === "defaults" ? "defaults:\n  tool_set: full\n" : "")
    + `instances:\n  weaver:\n    working_directory: ${parentDir}\n    model: opus\n${how === "own" ? "    tool_set: full\n" : ""}`);
  const fm = new FleetManager(dataDir) as any;
  fm.loadConfig(configPath);
  vi.spyOn(fm.lifecycle, "start").mockResolvedValue(undefined);
  vi.spyOn(fm, "connectIpcToInstance").mockResolvedValue(undefined);
  vi.spyOn(fm, "saveFleetConfig").mockImplementation(() => {});
  vi.spyOn(fm, "deliverToInstance").mockResolvedValue({ ok: true });
  return { fm, dataDir };
}
const create = (fm: any, args: Record<string, unknown>, subTopic?: unknown) => new Promise<{ result: unknown; error?: string }>(resolve => {
  void fm.lifecycle.handleCreate(args, (result: unknown, error?: string) => resolve({ result, error }), undefined, undefined, "weaver", "weaver", undefined, undefined, undefined, subTopic);
});

describe("M-4759 a person's sub-topic of a full agent", () => {
  it.each(["own", "defaults"] as const)("opens with the parent's tool_set (full, the parent's %s), never refused by the agent cap", async (how) => {
    const { fm } = fleet(how);
    const r = await fm.subTopics().start({ parent: "weaver", title: "Plan", startedBy: "Ann", summary: "" });
    expect(r).toEqual({ child: "weaver-sub1" });
    const child = fm.fleetConfig.instances["weaver-sub1"];
    expect([resolveToolSet(child, "weaver-sub1"), resolveToolSet(fm.fleetConfig.instances.weaver, "weaver")]).toEqual(["full", "full"]);
  });

  it("the agent's own create_instance keeps the cap: full is still refused for it", async () => {
    const { fm } = fleet("own");
    const r = await create(fm, { topic_name: "helper", tool_set: "full" });
    expect(r.error).toMatch(/tool_set "full" is above weaver's cap\. The highest profile this agent can set is coordinator/);
    expect(fm.fleetConfig.instances.helper).toBeUndefined();
    // And a coordinator child, at the cap, still goes through for it.
    expect((await create(fm, { topic_name: "helper2", tool_set: "coordinator" })).error).toBeUndefined();
  });

  it("a sub-topic create names no tool_set, and takes the parent's only as the start read it", async () => {
    const { fm } = fleet("own");
    const sub = (inherited: Record<string, unknown>) => ({ parent: "weaver", name: "weaver-sub9", inherited,
      record: { title: "x", started_by: "Ann", started_at: new Date().toISOString(), state: "open", folder: "folder" }, admit: () => null, beforeStart: () => {} });
    const dir = join(process.env.AGEND_HOME!, "sub-topics", "weaver-sub9");
    mkdirSync(dir, { recursive: true });
    expect((await create(fm, { topic_name: "weaver-sub9", directory: dir, tool_set: "full" }, sub({ tool_set: "full" }))).error).toBe(SUB_TOPIC_TOOL_SET_REFUSAL);
    fm.fleetConfig.instances.weaver.tool_set = "worker";                          // the parent changed since the start read it
    expect((await create(fm, { topic_name: "weaver-sub9", directory: dir }, sub({ tool_set: "full" }))).error).toBe(SUB_TOPIC_TOOL_SET_REFUSAL);
    expect(fm.fleetConfig.instances["weaver-sub9"]).toBeUndefined();
  });

  it("any other start refusal reaches the page coded, worded without an id or an internal rule (EN and zh-TW)", async () => {
    const { fm } = fleet("own");
    const r = await fm.subTopics().start({ parent: "nobody", title: "Plan", startedBy: "Ann", summary: "" });
    expect(r).toMatchObject({ code: "sub_topic_not_created" });
    dom = installDom({});
    const i18n = await import("/assets/app-i18n.js") as any;
    const sub = await import("/ui/js/sub-topics.js") as any;
    i18n.setLang("en", { store: false });
    expect(sub.refusalText(r)).toBe("The sub-topic couldn't be started. Try again in a moment.");
    i18n.setLang("zh-TW", { store: false });
    expect(sub.refusalText(r)).toBe("無法開始子主題，請稍後再試。");
    for (const text of [sub.refusalText(r), sub.refusalText({ ...r, error: "tool_set \"full\" is above weaver's cap (privilege boundary, #804/#814)." })]) expect(text).not.toMatch(/weaver|#804|#814/);
    i18n.setLang("en", { store: false });
  });
});
