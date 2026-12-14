import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { changelogEntry } from "./helpers/changelog-entry.js";
import { join } from "node:path";
import { expect, it } from "vitest";

// Assembly removes every pending file. Check literal paths even in tables passed to
// a reader later, as in S-297. A pending copy check must provide the assembled entry.
function pins(source: string): string[] {
  const hits: string[] = [];
  const paths = /["'`](?:[^"'`\n]*\/)?changes(?:\/|["'`]\s*,\s*["'`])(?:\d+|\$\{[^}]+\})[^/"'`\s]*\.md["'`]/g;
  for (const match of source.matchAll(paths)) {
    const prefix = source.slice(Math.max(0, match.index - 180), match.index);
    const suffix = source.slice(match.index + match[0].length);
    // Temporary Git fixture keys and removals, synthetic changed-path inputs,
    // and assertions that a wrong filename does not exist never read a fragment.
    if (/join\(r\.root,\s*$/.test(prefix)) continue;
    if (/^\s*:/.test(suffix) || /r\.git\("rm",[^\n]*$/.test(prefix)) continue;
    if (/^\]\) expect\(touches/.test(suffix)) continue;
    if (/expect\(existsSync\($/.test(prefix) && /^\)\)\.toBe\(false\)/.test(suffix)) continue;
    hits.push(match[0]);
  }
  return hits;
}

it("rejects direct and table-driven pins including joined paths", () => {
  const path = "changes/" + "123-example.zh-TW.md";
  expect(pins(`readFileSync("${path}")`)).toHaveLength(1);
  expect(pins(`[["${path}", "copy"]]`)).toHaveLength(1);
  const directory = "changes";
  expect(pins(`read(join("${directory}", "123.md"))`)).toHaveLength(1);
});

it("tests never depend on an unassembled changelog fragment", () => {
  const hits: string[] = [];
  for (const file of readdirSync("tests", { recursive: true, encoding: "utf8" })) {
    if (!/\.[cm]?[jt]sx?$/.test(file)) continue;
    const text = readFileSync(join("tests", file), "utf8");
    if (text.includes("changes")) for (const path of pins(text)) hits.push(`${file}: ${path}`);
  }
  expect(hits).toEqual([]);
});

it("uses the pending text until assembly, then the matching release and language", () => {
  const root = mkdtempSync(join(tmpdir(), "entry-"));
  try {
    mkdirSync(join(root, "changes"));
    mkdirSync(join(root, "docs"));
    const name = "123-example.zh-TW.md";
    const file = join(root, "changes", name);
    const read = () => changelogEntry("1.0.1", "marker", "docs/CHANGELOG.zh-TW.md", name, root);
    writeFileSync(file, "- marker pending");
    writeFileSync(join(root, "docs", "CHANGELOG.zh-TW.md"), "## [1.0.1] - date\n- marker shipped\n## [1.0.0] - date\n- marker older");
    expect(read()).toBe("- marker pending");
    unlinkSync(file);
    expect(read()).toBe("- marker shipped");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
