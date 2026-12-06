/**
 * M-4147 × #3822 (SKEW, Prism #4796): a tab left open across the update keeps the modules it already loaded. The
 * AD-group-for-admins-only choices must still link and still hold when a companion module is the tab's older copy:
 * - Room settings and New room import only names the shipped (2.4.2-beta.2) companion modules already export; the new
 *   names come from hub-people-choices.js, a module the old tab never loaded (so it is always the new one).
 * - The room words come from that module's own dictionary, not from the shared room dictionaries the tab may keep.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
// What the shipped 2.4.2-beta.2 modules export (the copies an open tab may keep).
const SHIPPED: Record<string, string[]> = {
  "hub-room-new.js": ["pickLabel", "RoomPicker", "NewRoomDialog"],
  "hub-subject-picker.js": ["PeopleSearch", "TeamPick", "SubjectPicker", "subjectText"],
};
const src = (f: string) => readFileSync(new URL(`../src/ui/${f}`, import.meta.url), "utf8");
const imports = (code: string, from: string) => [...code.matchAll(/import\s*\{([^}]*)\}\s*from\s*"([^"]+)"/g)]
  .filter(m => m[2] === `./${from}`).flatMap(m => m[1].split(",").map(s => s.trim().split(/\s+as\s+/)[0]).filter(Boolean));

describe("M-4147 modules link against a tab's older companions", () => {
  it.each(["hub-room-settings.js", "hub-room-new.js", "hub-people-choices.js"])("%s imports only names the shipped companions export", file => {
    const code = src(file);
    for (const [dep, names] of Object.entries(SHIPPED)) for (const name of imports(code, dep)) expect(names, `${file} → ${dep}: ${name}`).toContain(name);
  });
  it("the shipped subject-picker list is the real one (the guard above checks against facts)", () => {
    for (const name of SHIPPED["hub-subject-picker.js"]) expect(src("hub-subject-picker.js")).toMatch(new RegExp(`export (function|const) ${name}\\b`));
    for (const name of SHIPPED["hub-room-new.js"]) expect(src("hub-room-new.js")).toMatch(new RegExp(`export function ${name}\\b`));
  });
  it("the room words are hub-people-choices' own: no M-4147 key in the shared room dictionaries a tab may keep", () => {
    for (const f of ["hub-room-strings.js", "hub-room-new-strings.js"]) expect(src(f)).not.toMatch(/addPeopleTeams|peopleLimitTeams|adGroupTag/);
    for (const f of ["hub-room-new.js", "hub-room-settings.js"]) expect(src(f)).not.toMatch(/h(n|room)\("(addPeopleTeams|peopleLimitTeams|adGroupTag)"/);
    expect(src("hub-people-choices.js")).toMatch(/register\("hubPeopleChoices"/);
  });
});
