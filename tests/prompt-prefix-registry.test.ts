import { readFileSync } from "node:fs";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { CALLBACK_PREFIXES, RETIRED_PROMPT_PREFIXES, WEB_MIRRORED_PROMPT_PREFIXES } from "../src/prompts/registry.js";

// These are the producers and classifiers of platform callback IDs. The
// adapters also pass through ID values from Choice, whose shared prompt
// constructor and feature controllers are checked here at their source.
const callbackSources = [
  "fleet-manager.ts",
  "prompts/mechanism.ts",
  "channel/adapters/discord.ts",
  "channel/adapters/telegram.ts",
  "login-controller.ts",
  "needs-you-hub.ts",
  "reply-buttons.ts",
  "reply-polls.ts",
  "web-session-authorization.ts",
];

function literalPrefix(node: ts.Node): string | undefined {
  if (ts.isRegularExpressionLiteral(node)) return /^\/\^([a-z][a-z0-9-]*:)/.exec(node.text)?.[1];
  if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node)) {
    return /^([a-z][a-z0-9-]*:)/.exec(node.text)?.[1];
  }
}

function propertyName(node: ts.Node): string | undefined {
  return ts.isIdentifier(node) || ts.isStringLiteral(node) ? node.text : undefined;
}

function isCallbackPosition(node: ts.Node, callbackNames: ReadonlySet<string>): boolean {
  const value = ts.isTemplateHead(node) ? node.parent : node;
  const parent = value.parent;
  if (ts.isVariableDeclaration(parent) && parent.initializer === value && ts.isIdentifier(parent.name)) {
    return callbackNames.has(parent.name.text);
  }
  if (ts.isPropertyAssignment(parent) && parent.initializer === value) {
    const name = propertyName(parent.name);
    if (name === "callbackData" || name === "callback_data" || name === "custom_id") return true;
    if (name === "id" && ts.isObjectLiteralExpression(parent.parent)) {
      return parent.parent.properties.some(p => ts.isPropertyAssignment(p) && propertyName(p.name) === "label");
    }
    if (name === "prefix" && ts.isObjectLiteralExpression(parent.parent)) {
      return parent.parent.properties.some(p => ts.isPropertyAssignment(p) && propertyName(p.name) === "choices");
    }
  }
  if (ts.isCallExpression(parent) && parent.arguments[0] === value && ts.isPropertyAccessExpression(parent.expression)) {
    if (parent.expression.name.text === "setCustomId" || parent.expression.name.text === "consumeNonceCallback") return true;
    if (parent.expression.expression.getText().endsWith("callbackData")) return true;
  }
  return false;
}

describe("prompt callback prefixes", () => {
  it("declares each wire prefix once and registers the retired and mirrored kinds", () => {
    const prefixes = Object.values(CALLBACK_PREFIXES);
    expect(prefixes).toHaveLength(new Set(prefixes).size);
    expect(prefixes.every(prefix => /^[a-z][a-z0-9-]*:$/.test(prefix))).toBe(true);
    expect(prefixes).toEqual(expect.arrayContaining([...RETIRED_PROMPT_PREFIXES, ...WEB_MIRRORED_PROMPT_PREFIXES]));
  });

  it("uses the registry for emitted IDs and their parsers", () => {
    const registered = new Set<string>(Object.values(CALLBACK_PREFIXES));
    const duplicates: string[] = [];
    for (const path of callbackSources) {
      const source = ts.createSourceFile(path, readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8"), ts.ScriptTarget.Latest, true);
      const callbackNames = new Set<string>();
      function findNamedIds(node: ts.Node): void {
        if (ts.isIdentifier(node) && isCallbackPosition(node, callbackNames)) callbackNames.add(node.text);
        ts.forEachChild(node, findNamedIds);
      }
      findNamedIds(source);
      function visit(node: ts.Node): void {
        const prefix = literalPrefix(node);
        // M-4343 removes the adapter-local approval handlers. Their existing
        // private component IDs are registered here until that removal lands.
        const pendingRemoval = prefix === CALLBACK_PREFIXES.LEGACY_TOOL_APPROVAL_CALLBACK_PREFIX
          && path.startsWith("channel/adapters/");
        const knownParserOrDeclaration = prefix && registered.has(prefix)
          && (ts.isRegularExpressionLiteral(node) || (ts.isStringLiteralLike(node) && node.text === prefix));
        if (prefix && !pendingRemoval && (knownParserOrDeclaration || isCallbackPosition(node, callbackNames))) {
          const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
          duplicates.push(`${path}:${line} ${prefix}`);
        }
        ts.forEachChild(node, visit);
      }
      visit(source);
    }
    expect(duplicates).toEqual([]);
  });
});
