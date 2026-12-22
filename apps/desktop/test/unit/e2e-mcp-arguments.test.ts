import assert from "node:assert/strict";
import { test } from "node:test";
import { argumentProblems, type ToolSchema } from "../e2e/mcp-client.js";

/** The click tool's parameters in Playwright MCP 0.0.86, from the package's own tool list. */
const CLICK: ToolSchema = {
  properties: { element: { type: "string" }, target: { type: "string" }, doubleClick: { type: "boolean" }, button: { type: "string" }, modifiers: { type: "array" } },
  required: ["target"],
};

test("the call that failed container run 2 is named before it is sent: ref is not a parameter, target is missing", () => {
  assert.deepEqual(argumentProblems("browser_click", CLICK, { element: "Press me button", ref: "e4" }), [
    'browser_click: no parameter "ref" (it has: element, target, doubleClick, button, modifiers)',
    'browser_click: the required parameter "target" is missing',
  ]);
});

test("a call that fits its tool has no problems, with or without the optional parameters", () => {
  assert.deepEqual(argumentProblems("browser_click", CLICK, { element: "Press me button", target: "e4" }), []);
  assert.deepEqual(argumentProblems("browser_click", CLICK, { target: "e4" }), []);
  assert.deepEqual(argumentProblems("browser_snapshot", { properties: { target: {}, filename: {} } }, {}), []);
  assert.deepEqual(argumentProblems("browser_close", {}, {}), []);
});

test("a tool the server does not have, a parameter of a tool without any, and a required one set to undefined are all named", () => {
  assert.deepEqual(argumentProblems("browser_fly", undefined, {}), ["browser_fly: this server has no such tool"]);
  assert.deepEqual(argumentProblems("browser_close", {}, { force: true }), ['browser_close: no parameter "force" (it has: none)']);
  assert.deepEqual(argumentProblems("browser_click", CLICK, { target: undefined }), ['browser_click: the required parameter "target" is missing']);
});
