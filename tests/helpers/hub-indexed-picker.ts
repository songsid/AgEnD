import { onTestFinished, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHubPeopleIndex, withHubPeopleIndex } from "../../src/hub/directory/people-index.js";
import type { HubDirectory } from "../../src/hub/directory/types.js";

// A real index with one visible person. Every miss would succeed if the picker
// incorrectly let the caller through to the exact directory lookup.
export async function indexedPicker(directory: HubDirectory) {
  const home = mkdtempSync(join(tmpdir(), "hub-picker-"));
  onTestFinished(() => rmSync(home, { recursive: true, force: true }));
  mkdirSync(join(home, "hub"), { mode: 0o700 });
  const people = [{ objectId: "00000000-0000-4000-8000-000000000001", login: "xming", displayName: "Indexed" }];
  const index = createHubPeopleIndex({ home, realm: "corp", generation: "g", scope: () => ({ all: true }), current: () => true,
    read: async () => ({ ok: true, people, missingGroups: 0 }) });
  index.setEnabled(true);
  await index.refresh();
  const person = { realm: "corp", objectId: "00000000-0000-4000-8000-000000000008" };
  const exact = vi.fn(async (entries: readonly string[]) => ({ ok: true as const, rows: entries.map(entry =>
    entry === "disabled" ? { entry, match: "none" as const, people: [], accountUnavailable: true as const } :
    { entry, match: "exact" as const, people: [{ person, login: entry, displayName: "Outside", fromDirectory: true as const }] }) }));
  const wrapped = withHubPeopleIndex({ ...directory, searchGrantPeople: async () => ({ ok: false as const, reason: "unknown" as const }),
    exactGrantPeople: exact }, index);
  directory.searchGrantPeople = wrapped.searchGrantPeople;
  directory.resolveGrantPeople = wrapped.resolveGrantPeople;
  return exact;
}
