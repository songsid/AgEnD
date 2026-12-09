/**
 * S-369 (Fable #5002): an unquoted 18–19-digit snowflake parses as a rounded double; a whole-document write of
 * fleet.yaml rendered the rounded digits, so the id the person wrote changed. Both writers keep them as written.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseDocument } from "yaml";
import { applyFleetYamlPatches } from "../src/fleet-yaml-patch.js";
import { keepUnsafeIntegers, setParsedScalar, stringifyFleetYaml } from "../src/fleet-yaml-stringify.js";
import { detachForWrite } from "../src/yaml-shared-nodes.js";
import { isScalar } from "yaml";

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const IDS = "[123456789012345678, 123456789012345679, -1234567890123456789]";
const SRC = `channel:\n  type: discord\n  bot_token_env: BOT\n  access:\n    allowed_users: ${IDS}\ninstances:\n  a:\n    working_directory: /tmp/a\n    description: x\n`;
function file(text = SRC) {
  const d = mkdtempSync(join(tmpdir(), "s369-")); dirs.push(d);
  const p = join(d, "fleet.yaml"); writeFileSync(p, text); return p;
}
const idsLine = (text: string) => text.split("\n").find(l => l.includes("allowed_users"))!;

describe("S-369: fleet.yaml writers keep unquoted snowflake ids", () => {
  it.each([
    ["a scalar edit", [{ path: ["instances", "a", "description"], value: "y" }]],
    ["a removal", [{ path: ["instances", "a", "description"], remove: true }]],
    ["a new mapping", [{ path: ["instances", "b"], value: { working_directory: "/tmp/b" } }]],
  ] as const)("applyFleetYamlPatches, %s: the ids are written as they were", (_n, patches) => {
    const p = file();
    applyFleetYamlPatches(p, patches as never);
    expect(idsLine(readFileSync(p, "utf8"))).toBe("    allowed_users: [ 123456789012345678, 123456789012345679, -1234567890123456789 ]");
  });

  it("an id the patch sets is written as set (a stale source never wins)", () => {
    const p = file();
    applyFleetYamlPatches(p, [{ path: ["channel", "access", "allowed_users", 0], value: 42 },
      { path: ["channel", "access", "allowed_users", 1], value: 9_007_199_254_740_993 }] as never);   // a number past 2^53, set by the patch
    expect(idsLine(readFileSync(p, "utf8"))).toBe("    allowed_users: [ 42, 9007199254740992, -1234567890123456789 ]");
  });

  it("stringifyFleetYaml's whole-document fallback keeps them, and the document it was given still holds numbers", () => {
    const doc = parseDocument(SRC, { keepSourceTokens: true });
    doc.deleteIn(["instances", "a", "description"]);             // a removal: not spliced, the fallback renders
    const out = stringifyFleetYaml(doc, SRC);
    expect(idsLine(out)).toBe("    allowed_users: [ 123456789012345678, 123456789012345679, -1234567890123456789 ]");
    expect(out).not.toContain("description");
    expect(typeof (doc.getIn(["channel", "access", "allowed_users", 0]))).toBe("number");
  });

  it("Prism #5004 P2: the splice repaints a flow mapping a key was added to with its ids as written", () => {
    const src = "instances:\n  a: { working_directory: /tmp/a, owner: 123456789012345678 }\n";
    const doc = parseDocument(src, { keepSourceTokens: true });
    doc.setIn(["instances", "a", "description"], "x");
    const out = stringifyFleetYaml(doc, src);
    expect(out).toContain("owner: 123456789012345678");
    expect(out).toContain("description: x");
  });

  it("Prism #5004 P2: an untouched alias materialized by editing its anchor keeps its digits", () => {
    const src = "x: &id 123456789012345678\ny: *id\n";
    const doc = parseDocument(src, { keepSourceTokens: true });
    detachForWrite(doc, ["x"]);
    const node = doc.getIn(["x"], true);
    if (!isScalar(node)) throw new Error("not a scalar");
    setParsedScalar(node, "changed");
    expect(stringifyFleetYaml(doc, src)).toBe("x: &id changed\ny: 123456789012345678\n");
  });

  it("Prism #5004 P3: two writes to one id that end on the original's rounded double write that value, not the old digits", () => {
    const p = file("channel:\n  access:\n    allowed_users: [9007199254740993]\n");
    applyFleetYamlPatches(p, [{ path: ["channel", "access", "allowed_users", 0], value: 42 },
      { path: ["channel", "access", "allowed_users", 0], value: 9_007_199_254_740_992 }] as never);
    expect(idsLine(readFileSync(p, "utf8"))).toBe("    allowed_users: [ 9007199254740992 ]");
  });

  it("keepUnsafeIntegers never brings back digits for a value changed without retiring its source", () => {
    const doc = parseDocument("a: 123456789012345678\n");
    const node = doc.get("a", true);
    if (!isScalar(node)) throw new Error("not a scalar");
    node.value = 9_007_199_254_740_996;                            // set directly: the old source text stays on the node
    expect(keepUnsafeIntegers(doc).toString()).toBe("a: 9007199254740996\n");
  });

  it("keepUnsafeIntegers changes only unsafe decimal integers: safe ones, quoted ids and exponents render as before", () => {
    const text = "a: [8080, \"123456789012345678\", 1e30, 9007199254740993]\n";
    expect(keepUnsafeIntegers(parseDocument(text)).toString()).toBe("a: [ 8080, \"123456789012345678\", 1e+30, 9007199254740993 ]\n");
    expect(typeof keepUnsafeIntegers(parseDocument(text)).getIn(["a", 0])).toBe("number");
  });
});
