/**
 * M-5803: which words (app-i18n.js keys) a page can ask for, and whether what it has loaded by then registers them. Read from the source, not by drawing:
 * a key nothing registers is shown as it is ("view.favorites"), and only on the screen that asks for it.
 */
import { readFileSync } from "node:fs";
import ts from "typescript";

type Uses = { keys: Set<string>; prefixes: Set<string>; unread: string[] };
export type WordModule = { url: string; statics: string[]; lazy: string[]; registers: Set<string>; open: Set<string>; helpers: Map<string, string>; imports: Map<string, { from: string; name: string }>; ast: ts.SourceFile };

const I18N = "/assets/app-i18n.js";
const walk = (n: ts.Node, f: (n: ts.Node) => void): void => { f(n); ts.forEachChild(n, (c) => walk(c, f)); };
const str = (n: ts.Node | undefined): string | null => (n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : null);
const nameOf = (n: ts.PropertyName | undefined): string | null => (n && (ts.isIdentifier(n) || ts.isStringLiteral(n) || ts.isNumericLiteral(n)) ? n.text : null);
/** `"hubPerson." + key`: its two halves. */
const joined = (n: ts.Expression | undefined): { head: string; rest: ts.Expression } | null =>
  n && ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.PlusToken && str(n.left) !== null ? { head: str(n.left)!, rest: n.right } : null;
const resolve = (spec: string, from: string): string => new URL(spec, `http://h${from}`).pathname;

export function readModule(url: string, file: string): WordModule {
  const ast = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const m: WordModule = { url, statics: [], lazy: [], registers: new Set(), open: new Set(), helpers: new Map(), imports: new Map(), ast };
  const consts = new Map<string, ts.Expression>();
  walk(ast, (n) => {
    if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier)) {
      const from = resolve(n.moduleSpecifier.text, url); m.statics.push(from);
      if (ts.isImportDeclaration(n) && n.importClause?.namedBindings && ts.isNamedImports(n.importClause.namedBindings))
        for (const e of n.importClause.namedBindings.elements) m.imports.set(e.name.text, { from, name: (e.propertyName ?? e.name).text });
      if (ts.isImportDeclaration(n) && n.importClause?.namedBindings && ts.isNamespaceImport(n.importClause.namedBindings)) m.imports.set(`${n.importClause.namedBindings.name.text}.*`, { from, name: "*" });
      return;
    }
    // Any mention of a module's address is a way to load it later: import("…"), or a loader that is given the address.
    const s = ts.isStringLiteralLike(n) ? n.text : ts.isTemplateHead(n) ? n.text : null;
    if (s && /^(?:\/ui\/js\/|\/assets\/|\.\.?\/)[\w./-]+\.js(?:\?.*)?$/.test(s) && !ts.isImportDeclaration(n.parent) && !ts.isExportDeclaration(n.parent)) m.lazy.push(resolve(s.split("?")[0]!, url));
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) consts.set(n.name.text, n.initializer);
  });
  const object = (e: ts.Expression | undefined, depth = 0): ts.ObjectLiteralExpression | null => {
    if (!e || depth > 4) return null;
    if (ts.isObjectLiteralExpression(e)) return e;
    if (ts.isParenthesizedExpression(e)) return object(e.expression, depth + 1);
    if (ts.isCallExpression(e) && /^Object\.freeze$/.test(e.expression.getText())) return object(e.arguments[0], depth + 1);
    if (ts.isIdentifier(e)) return object(consts.get(e.text), depth + 1);
    if (ts.isPropertyAccessExpression(e)) { const o = object(e.expression, depth + 1); const p = o?.properties.find((x) => nameOf(x.name) === e.name.text); return p && ts.isPropertyAssignment(p) ? object(p.initializer, depth + 1) : null; }
    return null;
  };
  /** The words of one language's table, or false when it isn't written out here. */
  const words = (e: ts.Expression | undefined, add: (k: string) => void): boolean => {
    const o = object(e); if (!o) return false; let all = true;
    for (const p of o.properties) {
      if (ts.isSpreadAssignment(p)) { if (!words(p.expression, add)) all = false; continue; }
      const k = nameOf(p.name); if (k === null) all = false; else add(k);
    }
    return all;
  };
  const isI18n = (id: string, name: string) => { const i = m.imports.get(id); return url === I18N ? id === name : i?.from === I18N && i.name === name; };
  walk(ast, (n) => {
    if (!ts.isCallExpression(n) || !ts.isIdentifier(n.expression) || !isI18n(n.expression.text, "register")) return;
    const ns = str(n.arguments[0]); if (ns === null) return;
    const table = object(n.arguments[1]), en = table?.properties.find((p) => nameOf(p.name) === "en");
    const value = en && (ts.isPropertyAssignment(en) ? en.initializer : ts.isShorthandPropertyAssignment(en) ? en.name : undefined);
    if (!words(value as ts.Expression | undefined, (k) => m.registers.add(`${ns}.${k}`))) m.open.add(ns);
  });
  // `const tr = (key, ...a) => t(`hubRoom.${key}`, ...a)`: a helper for one namespace.
  walk(ast, (n) => {
    const fn = ts.isFunctionDeclaration(n) ? n : ts.isVariableDeclaration(n) && n.initializer && (ts.isArrowFunction(n.initializer) || ts.isFunctionExpression(n.initializer)) ? n.initializer : null;
    const id = ts.isFunctionDeclaration(n) ? n.name?.text : ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) ? n.name.text : undefined;
    const first = fn?.parameters[0]?.name; if (!fn?.body || !id || !first || !ts.isIdentifier(first)) return;
    walk(fn.body, (c) => {
      if (!ts.isCallExpression(c) || !ts.isIdentifier(c.expression) || !isI18n(c.expression.text, "t")) return;
      const a = c.arguments[0];
      if (a && ts.isTemplateExpression(a) && a.templateSpans.length === 1 && a.templateSpans[0]!.literal.text === "" && a.templateSpans[0]!.expression.getText() === first.text) m.helpers.set(id, a.head.text);
      const j = joined(a); if (j && j.rest.getText() === first.text) m.helpers.set(id, j.head);
      if (a && ts.isIdentifier(a) && a.text === first.text) m.helpers.set(id, "");
    });
  });
  return m;
}

/** What `m` asks for. `prefixes`: the start of a key put together as it runs; `unread`: a key that comes from elsewhere (a prop, a table). */
export function usesOf(m: WordModule, all: ReadonlyMap<string, WordModule>): Uses {
  const out: Uses = { keys: new Set(), prefixes: new Set(), unread: [] };
  const prefixOf = (e: ts.Expression): string | null => {
    if (ts.isIdentifier(e)) {
      const i = m.imports.get(e.text);
      if (m.url === I18N ? e.text === "t" : i?.from === I18N && i.name === "t") return "";
      if (m.helpers.has(e.text)) return m.helpers.get(e.text)!;
      return i ? all.get(i.from)?.helpers.get(i.name) ?? null : null;
    }
    if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) { const i = m.imports.get(`${e.expression.text}.*`); return i ? (i.from === I18N && e.name.text === "t" ? "" : all.get(i.from)?.helpers.get(e.name.text) ?? null) : null; }
    return null;
  };
  const ask = (prefix: string, a: ts.Expression | undefined): void => {
    if (!a) return;
    const s = str(a);
    if (s !== null) { out.keys.add(prefix + s); return; }
    if (ts.isParenthesizedExpression(a)) return ask(prefix, a.expression);
    if (ts.isConditionalExpression(a)) { ask(prefix, a.whenTrue); ask(prefix, a.whenFalse); return; }
    if (ts.isBinaryExpression(a) && [ts.SyntaxKind.BarBarToken, ts.SyntaxKind.QuestionQuestionToken].includes(a.operatorToken.kind)) { ask(prefix, a.left); ask(prefix, a.right); return; }
    if (ts.isTemplateExpression(a)) {
      const span = a.templateSpans[0]!, end = span.literal.text;
      if (a.templateSpans.length === 1 && ts.isConditionalExpression(span.expression) && str(span.expression.whenTrue) !== null && str(span.expression.whenFalse) !== null) {
        for (const w of [span.expression.whenTrue, span.expression.whenFalse]) out.keys.add(prefix + a.head.text + str(w) + end);
      } else if (prefix + a.head.text) out.prefixes.add(prefix + a.head.text);
      return;
    }
    const j = joined(a); if (j) return ask(prefix + j.head, j.rest);
    if (prefix) out.prefixes.add(prefix); else out.unread.push(a.getText().slice(0, 60));
  };
  walk(m.ast, (n) => { if (ts.isCallExpression(n)) { const p = prefixOf(n.expression); if (p !== null) ask(p, n.arguments[0]); } });
  return out;
}

/** Everything the entries import, directly or not. */
export function closure(all: ReadonlyMap<string, WordModule>, entries: readonly string[]): Set<string> {
  const seen = new Set<string>(entries.filter((e) => all.has(e)));
  for (const u of seen) for (const d of all.get(u)!.statics) if (all.has(d)) seen.add(d);
  return seen;
}
