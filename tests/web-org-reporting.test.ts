import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildOrgChart } from "../src/web-org.js";
import { handleViewRequest } from "../src/view-api.js";
import { guestStatus } from "../src/web-guest-access.js";
import { page, h } from "./helpers/app-harness.js";

const NAMES = ["general", "lead", "figure", "detail", "peer"];
const INSTANCES = {
  general: {},
  lead: { reports_to: "general" },
  figure: { reports_to: "lead" },
  detail: { reports_to: "figure" },
  peer: {},
};
const TEAMS = {
  PPT: { members: ["detail", "figure", "peer", "lead"] },
  Review: { members: ["figure"] },
};
const org = (instances: Record<string, { reports_to?: unknown }> = INSTANCES) => buildOrgChart({
  names: NAMES, instances, teams: TEAMS, isGeneral: name => name === "general", isClassic: () => false,
  place: () => undefined, topic: () => undefined,
});
const app = { ready: true, instances: NAMES.map(name => ({ name, status: name === "lead" ? "paused" : "running" })) };

describe("reporting lines on the dashboard", () => {
  it("projects exact names and tolerates invalid hand-authored edges", () => {
    expect(org().instances.figure).toMatchObject({ reports_to: "lead" });
    const bad = org({
      general: { reports_to: "peer" }, figure: { reports_to: "detail" }, detail: { reports_to: "figure" },
      peer: { reports_to: "missing" }, lead: { reports_to: "general" },
    });
    for (const name of ["general", "figure", "detail", "peer"]) expect(bad.instances[name]).not.toHaveProperty("reports_to");
    expect(bad.instances.lead).toMatchObject({ reports_to: "general" });
  });

  it("List nests the same-team chain and keeps a cross-team copy in its own section", async () => {
    const p = page();
    try {
      const { OrgChart } = await import("/ui/js/fleet-org.js");
      await p.mount(h(OrgChart, { org: org(), app }));
      const [ppt, review] = p.root.querySelectorAll(".org-team");
      expect(ppt.querySelector(".org-reports .org-reports .org-name")?.textContent).toBe("detail");
      expect(review.querySelector(".org-name").textContent).toBe("figure");
      expect(review.querySelector(".org-manager").textContent).toContain("lead");
      await p.mount(h(OrgChart, { org: org(), app: { ...app, instances: app.instances.filter(i => i.name !== "lead") } }));
      expect(p.root.querySelector(".org-team").textContent).not.toContain("Reports to lead");
    } finally { await p.unmount(); p.restore(); }
  });

  it.each([false, true])("Canvas keeps depth, folded paths and traffic lane geometry (narrow=%s)", async (narrow) => {
    const { buildOrgView } = await import("/ui/js/fleet-org.js");
    const { canvasLayout } = await import("/ui/js/fleet-canvas-layout.js");
    const { reportingPaths, trafficEdges } = await import("/ui/js/fleet-traffic.js");
    const { routeScene } = await import("/ui/js/fleet-route-scene.js");
    const view = buildOrgView(org(), app);
    const layout = canvasLayout(view, new Set(), { narrow });
    const cells = layout.boxes[0].cells;
    const y = (name: string) => cells.find((c: any) => c.node.name === name).y;
    expect(y("lead")).toBeLessThan(y("figure"));
    expect(y("figure")).toBeLessThan(y("detail"));
    expect(reportingPaths(layout).size).toBe(4);
    const folded = canvasLayout(view, new Set(["PPT"]), { narrow });
    expect(folded.boxes[0].cells).toHaveLength(0);
    expect(reportingPaths(folded).size).toBe(2);
    expect(trafficEdges([{ id: "1", from: "lead", to: "detail", kind: "task", state: "delivering" }], layout)).toHaveLength(1);
    expect(routeScene(layout, []).shapes).toContainEqual(expect.objectContaining({ y: y("detail"), h: cells[0].h }));
    expect(folded.boxes[1].y).toBe(layout.boxes[1].y);
  });

  it("renders an untouched fleet with the same fixed grid and no static edges", async () => {
    const { buildOrgView } = await import("/ui/js/fleet-org.js");
    const { canvasLayout } = await import("/ui/js/fleet-canvas-layout.js");
    const { reportingPaths } = await import("/ui/js/fleet-traffic.js");
    const layout = canvasLayout(buildOrgView(org({}), app));
    expect(layout.boxes[0].cells.map((c: any) => [c.node.name, c.row, c.col])).toEqual([
      ["detail", 0, 0], ["figure", 0, 1], ["peer", 1, 0], ["lead", 1, 1],
    ]);
    expect(reportingPaths(layout).size).toBe(0);
  });

  it("restricts roster reporting lines to authenticated admins and strips them from guest status", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agend-reporting-roster-"));
    const webToken = "t".repeat(48);
    const frame = { instances: app.instances.map(i => ({ ...i, ...org().instances[i.name] })) };
    const readRoster = (headers: Record<string, string>) => new Promise<any[]>((resolve) => {
      const req = Object.assign(new EventEmitter(), { method: "GET", headers, url: "/api/profiles" });
      const res = { writeHead() {}, setHeader() {}, end(body: string) { resolve(JSON.parse(body)); } };
      handleViewRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, new URL("http://localhost/api/profiles"), {
        dataDir, webToken, fleetConfig: { defaults: {}, instances: INSTANCES }, getUiStatus: () => frame,
      } as never);
    });
    try {
      expect((await readRoster({ "x-agend-token": webToken })).find(row => row.instance_name === "figure").reports_to).toBe("lead");
      expect(JSON.stringify(await readRoster({}))).not.toContain("reports_to");
      expect(JSON.stringify(guestStatus(frame, new Set(NAMES)))).not.toContain("reports_to");
    } finally { rmSync(dataDir, { recursive: true, force: true }); }
  });
});
