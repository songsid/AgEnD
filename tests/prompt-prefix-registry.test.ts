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
  if (ts.isCallExpression(parent) && ts.isPropertyAccessExpression(parent.expression)) {
    const method = parent.expression.name.text;
    // InlineKeyboard.text(label, callbackId) sends only its second argument as an ID.
    if (method === "text" && value.getSourceFile().fileName === "channel/adapters/telegram.ts") {
      return parent.arguments[1] === value;
    }
    return parent.arguments[0] === value
      && (method === "setCustomId" || method === "consumeNonceCallback" || parent.expression.expression.getText().endsWith("callbackData"));
  }
  return false;
}

function unregisteredCallbackLiterals(path: string, text: string): string[] {
  const registered = new Set<string>(Object.values(CALLBACK_PREFIXES));
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const callbackNames = new Set<string>();
  const duplicates: string[] = [];
  function findNamedIds(node: ts.Node): void {
    if (ts.isIdentifier(node) && isCallbackPosition(node, callbackNames)) callbackNames.add(node.text);
    ts.forEachChild(node, findNamedIds);
  }
  function visit(node: ts.Node): void {
    const prefix = literalPrefix(node);
    const knownParserOrDeclaration = prefix && registered.has(prefix)
      && (ts.isRegularExpressionLiteral(node) || (ts.isStringLiteralLike(node) && node.text === prefix));
    if (prefix && (knownParserOrDeclaration || isCallbackPosition(node, callbackNames))) {
      const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
      duplicates.push(`${path}:${line} ${prefix}`);
    }
    ts.forEachChild(node, visit);
  }
  findNamedIds(source);
  visit(source);
  return duplicates;
}

describe("prompt callback prefixes", () => {
  it("declares each wire prefix once and registers the retired and mirrored kinds", () => {
    const prefixes = Object.values(CALLBACK_PREFIXES);
    expect(prefixes).toHaveLength(new Set(prefixes).size);
    expect(prefixes.every(prefix => /^[a-z][a-z0-9-]*:$/.test(prefix))).toBe(true);
    expect(prefixes).toEqual(expect.arrayContaining([...RETIRED_PROMPT_PREFIXES, ...WEB_MIRRORED_PROMPT_PREFIXES]));
  });

  it("uses the registry for emitted IDs and their parsers", () => {
    const duplicates = callbackSources.flatMap(path =>
      unregisteredCallbackLiterals(path, readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8")),
    );
    expect(duplicates).toEqual([]);
  });

  it("catches direct and named Telegram keyboard IDs while allowing ordinary labels", () => {
    const path = "channel/adapters/telegram.ts";
    const fixture = [
      'const id = `named-id:${nonce}`;',
      'new InlineKeyboard().text("label: direct button", "direct-id:fixture").text("Named button", id);',
    ].join("\n");
    expect(unregisteredCallbackLiterals(path, fixture)).toEqual([
      `${path}:1 named-id:`,
      `${path}:2 direct-id:`,
    ]);
  });
});
