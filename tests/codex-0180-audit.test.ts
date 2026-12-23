import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CodexPaneDetectors } from "../src/backend/codex.js";

const frame = (name: string) =>
  readFileSync(new URL(`./fixtures/codex-audit-0180/${name}.pane.txt`, import.meta.url), "utf8");
const detectors = new CodexPaneDetectors({
  statusLineItems: () => ["model-name", "context-remaining"],
  launchMayResume: () => false,
});
const dialogs = detectors.getRuntimeDialogs();

describe("Codex 0.180.0 terminal inventory", () => {
  it.each([80, 150])("skips only the live update picker at %i columns", width => {
    const update = dialogs.find(d => d.description === "Codex startup update-available picker")!;
    const picker = frame(`update${width}`);
    expect(update.pattern.test(picker)).toBe(true);
    expect(update.isActive!(picker)).toBe(true);
    expect(update.blocksDelivery).toBe(true);
    expect(update.keys).toEqual(["Escape"]);
    expect(detectors.isDeliveryInputReadyPane(picker)).toBe(false);

    const composer = frame(`update${width}-after`);
    expect(update.isActive!(composer)).toBe(false);
    expect(detectors.isDeliveryInputReadyPane(composer)).toBe(true);
  });

  it.each(["project", "tree"])("reads the checkout root and selected trust choice in %s", dir => {
    const trust = dialogs.find(d => d.autoResolutionKey === "codex-folder-auto-trust")!;
    const pane = frame(dir);
    expect(trust.isActive!(pane)).toBe(true);
    expect(trust.answerDetail!(pane)).toMatchObject({
      promptFolder: `/audit/${dir}/sub`, promptRoot: "/audit/project", rootNote: "parsed",
    });
    expect(trust.keys).toEqual(["Enter"]);
    expect(trust.verifyAfterKeys).toBe(true);
    expect(trust.blocksDelivery).toBe(true);
    expect(detectors.isDeliveryInputReadyPane(pane)).toBe(false);
    const moved = pane.replace("› 1.", "  1.").replace("  2.", "› 2.");
    expect(trust.isActive!(moved)).toBe(false);
  });
});
