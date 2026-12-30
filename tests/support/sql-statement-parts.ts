/**
 * M-5934: where the text of each SQL statement in src comes from.
 *
 * Every statement's text is followed back to its pieces: through names (also across files), conditions, lists that are
 * filled and joined, small functions and the callers of a helper that takes a statement or a name. A piece is fine when it ends in
 * text or a number written in the code. Whatever can't be followed that far is returned, with its file, function and
 * expression; sql-statement-parts-m5934.test.ts compares those with the approved list.
 *
 * Only the syntax is read, never the types: a type can be claimed with a cast. In doubt a piece is returned, not passed.
 */
import ts from "typescript";

export interface SqlPart { file: string; fn: string; expr: string; why: string; statement: string }
export interface SqlReport { statements: number; built: number; parts: SqlPart[] }

type Env = ReadonlyMap<ts.Node, { node: ts.Expression; env: Env }>;
type Fn = ts.FunctionDeclaration | ts.FunctionExpression | ts.ArrowFunction | ts.MethodDeclaration | ts.ConstructorDeclaration | ts.GetAccessorDeclaration | ts.SetAccessorDeclaration;
interface File { path: string; sf: ts.SourceFile; scopes: Map<ts.Node, Map<string, ts.Node>>; calls: ts.CallExpression[]; news: ts.NewExpression[]; writes: ts.BinaryExpression[]; loose: ts.Expression[]; classes: ts.ClassLikeDeclaration[]; ids: Map<string, ts.Identifier[]> }

/** Calls whose argument is the statement's text; the functions of read-statement.ts are found through their parameter. */
const SINKS = new Set(["prepare", "exec", "pragma"]);
/** What a database is called: db, this.db, options.db!, db["db"], this.database. */
const DATABASE = /(?:^|[^\w])\w*(?:db|database)!?(?:"\])?$/i;
const SQL_START = /^\s*(?:--.*\s*)*(?:ALTER|ANALYZE|ATTACH|BEGIN|COMMIT|CREATE|DELETE|DETACH|DROP|END|EXPLAIN|INSERT|PRAGMA|REINDEX|RELEASE|REPLACE|ROLLBACK|SAVEPOINT|SELECT|UPDATE|VACUUM|VALUES|WITH)\b/i;
const SAME = new Set(["join", "filter", "slice", "sort", "reverse", "flat", "trim", "trimEnd", "trimStart", "toString", "toLowerCase", "toUpperCase", "values", "at", "pop", "shift", "toSorted", "toReversed", "split", "find", "keys", "entries", "next"]);
const PLUS_ARGS = new Set(["concat", "replace", "replaceAll", "padStart", "padEnd", "repeat", "fill", "with"]);
const EACH = new Set(["map", "flatMap", "filter", "forEach", "some", "every", "find", "findIndex", "sort", "reduce"]);
const NUMBER_CALLS = new Set(["Number", "parseInt", "parseFloat", "Boolean", "BigInt"]);

const isFn = (n: ts.Node): n is Fn => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n) || ts.isMethodDeclaration(n) || ts.isConstructorDeclaration(n) || ts.isAccessor(n);
const isScope = (n: ts.Node) => ts.isSourceFile(n) || ts.isBlock(n) || isFn(n) || ts.isForStatement(n) || ts.isForOfStatement(n) || ts.isForInStatement(n) || ts.isCaseBlock(n) || ts.isCatchClause(n) || ts.isModuleBlock(n);
const strip = (n: ts.Expression): ts.Expression => {
  for (;;) if (isWrapper(n)) n = n.expression; else if (ts.isCallExpression(n) && n.arguments.length === 1 && n.expression.getText() === "Object.freeze") n = n.arguments[0]!; else return n;
};
const isWrapper = (n: ts.Expression): n is ts.ParenthesizedExpression => (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n) || ts.isTypeAssertionExpression(n) || ts.isAwaitExpression(n)) as boolean;
const text = (n: ts.Node) => n.getText().replace(/\s+/g, " ");
/** An identifier that only names a key ({ a: 1 }, x.a, { a: b }), not a use of a variable called that. */
const isKey = (id: ts.Identifier) => { const p = id.parent; return ts.isPropertyAccessExpression(p) && p.name === id || (ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p) || ts.isPropertySignature(p) || ts.isMethodDeclaration(p) || ts.isMethodSignature(p) || ts.isAccessor(p) || ts.isEnumMember(p) || ts.isJsxAttribute(p)) && p.name === id || ts.isBindingElement(p) && p.propertyName === id; };
const nameOf = (n: ts.PropertyName | ts.PrivateIdentifier | undefined) => n && (ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isPrivateIdentifier(n) || ts.isNumericLiteral(n)) ? n.text : undefined;

/** The named function around a node: "Class.method", "outer.inner" or "(module)". */
function functionName(n: ts.Node): string {
  const names: string[] = [];
  for (let p: ts.Node | undefined = n.parent; p; p = p.parent) {
    if (ts.isClassLike(p)) { if (p.name) names.unshift(p.name.text); break; }
    if (!isFn(p)) continue;
    const own = ts.isConstructorDeclaration(p) ? "constructor" : nameOf(p.name as ts.PropertyName | undefined)
      ?? (ts.isVariableDeclaration(p.parent) && ts.isIdentifier(p.parent.name) ? p.parent.name.text : ts.isPropertyAssignment(p.parent) ? nameOf(p.parent.name) : undefined);
    if (own) names.unshift(own);
  }
  return names.join(".") || "(module)";
}

export function sqlStatementParts(sources: ReadonlyMap<string, string>): SqlReport {
  const files = new Map<string, File>();
  for (const [path, source] of sources) {
    const sf = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
    const file: File = { path, sf, scopes: new Map(), calls: [], news: [], writes: [], loose: [], classes: [], ids: new Map() };
    const declare = (scope: ts.Node, name: ts.BindingName, decl: ts.Node) => {
      if (ts.isIdentifier(name)) { let m = file.scopes.get(scope); if (!m) file.scopes.set(scope, m = new Map()); if (!m.has(name.text)) m.set(name.text, decl); }
      else for (const e of name.elements) if (ts.isBindingElement(e)) declare(scope, e.name, e);
    };
    const walk = (n: ts.Node, scope: ts.Node) => {
      if (ts.isVariableDeclaration(n)) declare(scope, n.name, n);
      else if (ts.isParameter(n)) declare(n.parent, n.name, n);
      else if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n) || ts.isEnumDeclaration(n)) && n.name) declare(scope, n.name, n);
      else if (ts.isImportSpecifier(n) || ts.isNamespaceImport(n)) declare(sf, n.name, n);
      else if (ts.isCallExpression(n)) file.calls.push(n);
      else if (ts.isNewExpression(n)) file.news.push(n);
      else if (ts.isIdentifier(n)) { const l = file.ids.get(n.text); if (l) l.push(n); else file.ids.set(n.text, [n]); }
      if (ts.isClassLike(n)) file.classes.push(n);
      if (ts.isBinaryExpression(n) && n.operatorToken.kind === ts.SyntaxKind.EqualsToken && ts.isPropertyAccessExpression(n.left)) file.writes.push(n);
      if (ts.isPropertyAccessExpression(n) && SINKS.has(n.name.text) && !(ts.isCallExpression(n.parent) && n.parent.expression === n) || ts.isElementAccessExpression(n) && ts.isStringLiteralLike(n.argumentExpression) && SINKS.has(n.argumentExpression.text)) file.loose.push(n);
      const inner = isScope(n) ? n : scope;
      ts.forEachChild(n, c => walk(c, inner));
    };
    walk(sf, sf); files.set(path, file);
  }
  /** Every use of a name, and every call of a method by its name, in all files. */
  const uses = new Map<string, ts.Identifier[]>(), writes = new Map<string, ts.BinaryExpression[]>(), methodCalls = new Map<string, ts.CallExpression[]>(), renamed = new Map<string, Set<string>>();
  const add = <T>(m: Map<string, T[]>, k: string, v: T) => { const l = m.get(k); if (l) l.push(v); else m.set(k, [v]); };
  for (const f of files.values()) {
    for (const [name, l] of f.ids) for (const id of l) if (!isKey(id)) add(uses, name, id);
    for (const w of f.writes) add(writes, (w.left as ts.PropertyAccessExpression).name.text, w);
    for (const c of f.calls) { const e = strip(c.expression); if (ts.isPropertyAccessExpression(e)) add(methodCalls, e.name.text, c); }
    for (const d of f.scopes.get(f.sf)?.values() ?? []) if (ts.isImportSpecifier(d) && d.propertyName) { const o = d.propertyName.text; if (!renamed.has(o)) renamed.set(o, new Set()); renamed.get(o)!.add(d.name.text); }
  }
  const fileOf = (n: ts.Node) => files.get(n.getSourceFile().fileName)!;

  /** The declaration a name stands for, in its scopes from the inside out. */
  const declared = (id: ts.Identifier): ts.Node | undefined => {
    const f = fileOf(id);
    for (let p: ts.Node | undefined = id.parent; p; p = p.parent) { const d = f.scopes.get(p)?.get(id.text); if (d) return d; }
    return undefined;
  };
  const moduleFile = (from: string, spec: string): File | undefined => {
    if (!spec.startsWith(".")) return undefined;
    const parts = from.split("/").slice(0, -1);
    for (const s of spec.split("/")) if (s === "..") parts.pop(); else if (s !== ".") parts.push(s);
    const base = parts.join("/");
    return files.get(base) ?? files.get(base.replace(/\.js$/, ".ts")) ?? files.get(base.replace(/\.mjs$/, ".mts"));
  };
  const exported = (f: File | undefined, name: string, seen = new Set<File>()): ts.Node | undefined => {
    if (!f || seen.has(f)) return undefined; seen.add(f);
    const own = f.scopes.get(f.sf)?.get(name);
    if (own) return ts.isImportSpecifier(own) ? imported(own) : own;
    for (const s of f.sf.statements) if (ts.isExportDeclaration(s) && s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier)) {
      const target = moduleFile(f.path, s.moduleSpecifier.text);
      if (!s.exportClause) { const d = exported(target, name, seen); if (d) return d; }
      else if (ts.isNamedExports(s.exportClause)) for (const e of s.exportClause.elements) if (e.name.text === name) return exported(target, (e.propertyName ?? e.name).text, seen);
    }
    return undefined;
  };
  const imported = (d: ts.ImportSpecifier): ts.Node | undefined => {
    const spec = d.parent.parent.parent.moduleSpecifier;
    return ts.isStringLiteral(spec) ? exported(moduleFile(d.getSourceFile().fileName, spec.text), (d.propertyName ?? d.name).text) : undefined;
  };
  const target = (id: ts.Identifier): ts.Node | undefined => { const d = declared(id); return d && ts.isImportSpecifier(d) ? imported(d) : d; };
  const functionOf = (d: ts.Node | undefined): Fn | undefined => !d ? undefined : isFn(d) ? d
    : ts.isVariableDeclaration(d) && d.initializer ? functionOf(strip(d.initializer)) : undefined;
  const classOf = (n: ts.Node): ts.ClassLikeDeclaration | undefined => { for (let p: ts.Node | undefined = n; p; p = p.parent) if (ts.isClassLike(p)) return p; return undefined; };

  const returns = (fn: Fn): ts.Expression[] => {
    if (!fn.body) return [];
    if (!ts.isBlock(fn.body)) return [fn.body];
    const out: ts.Expression[] = [];
    const walk = (n: ts.Node) => { if (ts.isReturnStatement(n)) { if (n.expression) out.push(n.expression); return; } if (!isFn(n) && !ts.isClassLike(n)) ts.forEachChild(n, walk); };
    walk(fn.body); return out;
  };

  const partKey = (p: SqlPart) => `${p.file}|${p.fn}|${p.expr}`;
  let statement = "", out = new Map<string, SqlPart>(), low = Infinity;
  const known = new Map<string, Map<string, SqlPart>>(), active = new Map<string, number>(), ids = new Map<object, number>();
  const idOf = (o: object) => { let i = ids.get(o); if (i === undefined) ids.set(o, i = ids.size); return i; };
  const NONE: Env = new Map();
  /** Each piece is followed once; its result is kept, unless it met itself on the way and so may be incomplete. */
  const once = (what: string, n: ts.Node, env: Env, run: () => void) => {
    const mark = `${what}:${idOf(n)}:${[...env].map(([k, v]) => `${idOf(k)}=${idOf(v.node)}`).join()}`;
    let result = known.get(mark);
    if (!result) {
      const at = active.get(mark);
      if (at !== undefined) { low = Math.min(low, at); return; }
      const outer = out, outerLow = low, depth = active.size;
      active.set(mark, depth); out = result = new Map(); low = Infinity;
      run();
      active.delete(mark); out = outer;
      if (low >= depth) { known.set(mark, result); low = outerLow; } else low = Math.min(low, outerLow);
    }
    for (const [k, v] of result) out.set(k, v);
  };
  const doubt = (n: ts.Node, why: string) => {
    const p = { file: n.getSourceFile().fileName, fn: functionName(n), expr: text(n).slice(0, 160), why, statement };
    out.set(partKey(p), p);
  };

  /** What is put into a name or a list after its declaration: assignments, pushes, and functions the list is handed to. */
  const later = (decl: ts.Node, name: string, env: Env) => once("later", decl, env, () => putLater(decl, name, env, follow, follow));
  /** `one` takes an element that is put in, `all` a whole list or text that replaces it. */
  const putLater = (decl: ts.Node, name: string, env: Env, one: (a: ts.Expression, env: Env) => void, all: (a: ts.Expression, env: Env) => void) => {
    for (const id of [name, ...renamed.get(name) ?? []].flatMap(n => uses.get(n) ?? [])) {
      if (id.parent === decl || target(id) !== decl) continue;
      let use: ts.Node = id; while (ts.isNonNullExpression(use.parent) || ts.isParenthesizedExpression(use.parent)) use = use.parent;
      const p = use.parent;
      if (ts.isBinaryExpression(p) && p.left === use && p.operatorToken.kind >= ts.SyntaxKind.FirstAssignment && p.operatorToken.kind <= ts.SyntaxKind.LastAssignment) all(p.right, env);
      else if (ts.isElementAccessExpression(p) && p.expression === use && ts.isBinaryExpression(p.parent) && p.parent.left === p && p.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) one(p.parent.right, env);
      else if (inPattern(use)) doubt(id, "set together with others, [a, b] = …");
      else if (ts.isPropertyAccessExpression(p) && p.expression === use && ts.isCallExpression(p.parent) && p.parent.expression === p && ["push", "unshift", "splice", "add", "set"].includes(p.name.text)) {
        for (const a of p.parent.arguments) if (ts.isSpreadElement(a)) all(a.expression, env); else one(a, env);
      } else if (ts.isCallExpression(p) && p.arguments.includes(use as ts.Expression) && isList(decl)) {
        const fn = calleeOf(p), param = fn?.parameters[p.arguments.indexOf(use as ts.Expression)];
        if (param && ts.isIdentifier(param.name)) putLater(param, param.name.text, bind(fn!, p.arguments, env), one, all);
        else if (!ts.isPropertyAccessExpression(p.expression) || !(["all", "get", "run", "iterate", "pluck", "concat", "push", "includes"].includes(p.expression.name.text) || /^(?:Object\.(?:fromEntries|entries|values|keys|freeze)|Array\.(?:isArray|from)|JSON\.stringify)$/.test(text(p.expression)))) doubt(p, "a list is handed on here");
      }
    }
  };
  const isList = (d: ts.Node) => {
    if (!ts.isVariableDeclaration(d) && !ts.isParameter(d)) return false;
    if (d.type && ts.isArrayTypeNode(d.type)) return true;
    const i = d.initializer && strip(d.initializer);
    return !!i && (ts.isArrayLiteralExpression(i) || ts.isCallExpression(i) && ts.isPropertyAccessExpression(i.expression) && ["slice", "filter", "map", "flatMap", "concat", "from"].includes(i.expression.name.text));
  };
  /** Inside the left side of [a, b] = … or ({ a } = …). */
  const inPattern = (n: ts.Node) => {
    let c = n, p = n.parent;
    while (ts.isArrayLiteralExpression(p) || ts.isObjectLiteralExpression(p) || ts.isSpreadElement(p) || ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) || ts.isParenthesizedExpression(p)) { c = p; p = p.parent; }
    return c !== n && ts.isBinaryExpression(p) && p.left === c && p.operatorToken.kind === ts.SyntaxKind.EqualsToken;
  };
  /** The function a call runs, when it can be told: name(…) or this.name(…). */
  const calleeOf = (c: ts.CallExpression): Fn | undefined => {
    const e = strip(c.expression);
    if (ts.isIdentifier(e)) return functionOf(target(e));
    if (!ts.isPropertyAccessExpression(e) || e.expression.kind !== ts.SyntaxKind.ThisKeyword) return undefined;
    const m = classOf(c)?.members.find(x => (ts.isMethodDeclaration(x) || ts.isPropertyDeclaration(x)) && nameOf(x.name) === e.name.text);
    return m && (ts.isMethodDeclaration(m) ? m : ts.isPropertyDeclaration(m) && m.initializer ? functionOf(strip(m.initializer)) : undefined);
  };
  const bind = (fn: Fn, args: readonly ts.Expression[], env: Env): Env => {
    if (args.some(ts.isSpreadElement)) return NONE;
    const m = new Map<ts.Node, { node: ts.Expression; env: Env }>();
    fn.parameters.forEach((p, i) => { if (args[i] && !p.dotDotDotToken) m.set(p, { node: args[i]!, env }); });
    return m;
  };

  /** A parameter is what its callers give it. */
  const parameter = (d: ts.ParameterDeclaration, at: ts.Node, env: Env, take: (a: ts.Expression, env: Env) => void = follow): void => {
    const own = env.get(d);
    if (own) return take(own.node, own.env);
    const fn = d.parent as Fn, index = fn.parameters.indexOf(d);
    if (d.initializer) take(d.initializer, NONE);
    if (d.dotDotDotToken) return doubt(at, "a rest parameter");
    const holder = fn.parent;
    if (ts.isCallExpression(holder) && holder.arguments.includes(fn as ts.Expression)) {          // a callback written in place
      const callee = holder.expression;
      if (ts.isPropertyAccessExpression(callee) && EACH.has(callee.name.text)) {
        if (callee.name.text === "reduce" && index === 0) { if (holder.arguments[1]) follow(holder.arguments[1], env); return; }
        if (index === (callee.name.text === "reduce" ? 1 : 0) || callee.name.text === "sort") return follow(callee.expression, env);
        if (index === 2 || callee.name.text === "forEach") follow(callee.expression, env);          // the list itself; a Map's key
        return;                                                                                   // else the position in the list: a number
      }
      if (ts.isPropertyAccessExpression(callee) && callee.name.text === "from" && text(callee.expression) === "Array") { if (index === 0) follow(holder.arguments[0]!, env); return; }
      if (!(ts.isPropertyAccessExpression(callee) && callee.name.text === "transaction" && ts.isVariableDeclaration(holder.parent))) return doubt(at, "the parameter of a callback");
    }
    const sites: Array<readonly ts.Expression[]> = [];
    if (ts.isConstructorDeclaration(fn)) {
      const cls = fn.parent as ts.ClassLikeDeclaration;
      for (const f of files.values()) for (const n of f.news) if (cls.name && ts.isIdentifier(n.expression) && target(n.expression) === cls) sites.push(n.arguments ?? []);
      for (const f of files.values()) for (const c of f.calls) if (c.expression.kind === ts.SyntaxKind.SuperKeyword) {
        const base = classOf(c)?.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression;
        if (base && ts.isIdentifier(base) && target(base) === cls) sites.push(c.arguments);
      }
    } else if (ts.isMethodDeclaration(fn) || ts.isPropertyAssignment(holder) || ts.isPropertyDeclaration(holder)) {
      const own = ts.isMethodDeclaration(fn) ? fn.name : (holder as ts.PropertyAssignment).name, name = nameOf(own);
      const flags = ts.getCombinedModifierFlags((ts.isMethodDeclaration(fn) ? fn : holder) as ts.Declaration), only = ts.isPrivateIdentifier(own) || !!(flags & ts.ModifierFlags.Private);
      for (const c of methodCalls.get(name ?? "") ?? []) if ((!only || fileOf(c) === fileOf(fn)) && !onBuiltIn(c)) sites.push(c.arguments);
    } else {
      const decl: ts.Node = ts.isFunctionDeclaration(fn) ? fn : ts.isVariableDeclaration(holder) ? holder : ts.isCallExpression(holder) && ts.isVariableDeclaration(holder.parent) ? holder.parent : fn;
      const name = ts.isFunctionDeclaration(fn) ? fn.name?.text : ts.isVariableDeclaration(decl) && ts.isIdentifier(decl.name) ? decl.name.text : undefined;
      if (!name) return doubt(at, "the parameter of a function without a name");
      for (const id of [name, ...renamed.get(name) ?? []].flatMap(n => uses.get(n) ?? [])) {
        if (id.parent === decl || target(id) !== decl) continue;
        if (ts.isImportSpecifier(id.parent) || ts.isExportSpecifier(id.parent) || ts.isTypeQueryNode(id.parent)) continue;
        if (ts.isCallExpression(id.parent) && id.parent.expression === id) sites.push(id.parent.arguments);
        else if (ts.isPropertyAccessExpression(id.parent) && ["immediate", "exclusive", "deferred"].includes(id.parent.name.text) && ts.isCallExpression(id.parent.parent)) sites.push(id.parent.parent.arguments);
        else doubt(id.parent, `${name} is handed on here, so its callers can't be seen`);
      }
    }
    if (!sites.length) return doubt(at, "no caller of this function was found");
    for (const args of sites) {
      if (args.slice(0, index + 1).some(ts.isSpreadElement)) doubt(args[0]!.parent, "called with a spread list");
      else if (args[index]) take(args[index]!, NONE);
    }
  };

  /** Follows a name taken out of an object or a list: { a, b } and [a, b]. */
  const pattern = (d: ts.BindingElement, at: ts.Node, env: Env): void => {
    if (d.initializer) follow(d.initializer, env);
    const row = d.parent, index = ts.isArrayBindingPattern(row) && !d.dotDotDotToken ? row.elements.indexOf(d) : -1;     // [column, value] of each row
    const rows = index < 0 ? undefined : ts.isParameter(row.parent) && ts.isCallExpression(row.parent.parent.parent) && ts.isPropertyAccessExpression(row.parent.parent.parent.expression) && EACH.has(row.parent.parent.parent.expression.name.text) && (row.parent.parent as Fn).parameters[0] === row.parent ? row.parent.parent.parent.expression.expression
      : ts.isVariableDeclaration(row.parent) && ts.isForOfStatement(row.parent.parent.parent) ? row.parent.parent.parent.expression : undefined;
    if (rows) return elements(rows, String(index), at, env, 0);
    let top: ts.Node = d; while (ts.isBindingElement(top) || ts.isObjectBindingPattern(top) || ts.isArrayBindingPattern(top)) top = top.parent;
    if (ts.isVariableDeclaration(top)) {
      const key = nameOf((d.propertyName ?? d.name) as ts.PropertyName);
      if (top.initializer && ts.isObjectBindingPattern(d.parent) && d.parent.parent === top && key) return property(top.initializer, key, at, env);
      if (top.initializer) return follow(top.initializer, env);
      const loop = top.parent.parent; if (ts.isForOfStatement(loop)) return follow(loop.expression, env);
    }
    if (ts.isParameter(top)) return parameter(top, at, env);
    doubt(at, "taken out of something that can't be followed");
  };

  /** object.key: the value written for that key; every value when the key isn't fixed. */
  const property = (object: ts.Expression, key: string | undefined, at: ts.Node, env: Env, depth = 0): void => { const o = strip(object); once(`key ${key} ${idOf(at)}`, o, env, () => keyed(o, key, at, env, depth)); };
  const keyed = (o: ts.Expression, key: string | undefined, at: ts.Node, env: Env, depth: number): void => {
    if (depth > 12) return doubt(at, "too deep to follow");
    if (ts.isArrayLiteralExpression(o) && key !== undefined && /^\d+$/.test(key) && !o.elements.some(ts.isSpreadElement)) { if (o.elements[+key]) follow(o.elements[+key]!, env); return; }
    if (ts.isObjectLiteralExpression(o)) {
      let found = false;
      for (const p of o.properties) {
        if (ts.isSpreadAssignment(p)) { if (key === undefined || !o.properties.some(q => nameOf(q.name) === key)) property(p.expression, key, at, env, depth + 1); found = true; continue; }
        if (key !== undefined && nameOf(p.name) !== key) continue;
        found = true;
        if (ts.isPropertyAssignment(p)) follow(p.initializer, env); else if (ts.isShorthandPropertyAssignment(p)) follow(p.name, env); else if (isFn(p)) for (const r of returns(p)) follow(r, NONE);
      }
      if (!found && o.properties.some(p => p.name && ts.isComputedPropertyName(p.name))) doubt(at, "a key that isn't written in the object");
      return;
    }
    if (ts.isIdentifier(o)) {
      const d = target(o);
      if (d && ts.isParameter(d) && env.has(d)) { const g = env.get(d)!; return property(g.node, key, at, g.env, depth + 1); }
      if (d && ts.isVariableDeclaration(d) && d.initializer) {
        for (const id of uses.get(o.text) ?? []) if (target(id) === d && ts.isCallExpression(id.parent) && id.parent.arguments[0] === id && text(id.parent.expression) === "Object.assign") doubt(id.parent, "more is put into the object here");
        else if (target(id) === d && (ts.isPropertyAccessExpression(id.parent) || ts.isElementAccessExpression(id.parent)) && ts.isBinaryExpression(id.parent.parent) && id.parent.parent.left === id.parent && id.parent.parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) follow(id.parent.parent.right, env);
        return property(d.initializer, key, at, NONE, depth + 1);
      }
      if (d && ts.isVariableDeclaration(d) && ts.isForOfStatement(d.parent.parent)) return elements(d.parent.parent.expression, key, at, env, depth + 1);
      if (d && ts.isParameter(d) && ts.isCallExpression(d.parent.parent) && ts.isPropertyAccessExpression(d.parent.parent.expression) && EACH.has(d.parent.parent.expression.name.text) && d.parent.parameters[0] === d) return elements(d.parent.parent.expression.expression, key, at, env, depth + 1);
      if (d && ts.isParameter(d) && !env.has(d)) return parameter(d, at, env, (a, e) => property(a, key, at, e, depth + 1));
      if (d && ts.isEnumDeclaration(d)) return;
    }
    if (ts.isPropertyAccessExpression(o)) { const inner = literalOf(o); if (inner) return property(inner, key, at, NONE, depth + 1); }
    if (ts.isConditionalExpression(o)) { property(o.whenTrue, key, at, env, depth + 1); return property(o.whenFalse, key, at, env, depth + 1); }
    if (ts.isElementAccessExpression(o)) return elements(o.expression, key, at, env, depth + 1);
    if (ts.isCallExpression(o)) {
      const fn = calleeOf(o);
      if (fn && returns(fn).length) { for (const r of returns(fn)) property(r, key, at, bind(fn, o.arguments, env), depth + 1); return; }
    }
    doubt(at, "a value that can't be followed");
  };
  /** The key of every element of a fixed list (or of every value of a fixed object). */
  const elements = (list: ts.Expression, key: string | undefined, at: ts.Node, env: Env, depth: number): void => { const l = strip(list); once(`each ${key} ${idOf(at)}`, l, env, () => each(l, key, at, env, depth)); };
  const each = (l: ts.Expression, key: string | undefined, at: ts.Node, env: Env, depth: number): void => {
    if (ts.isArrayLiteralExpression(l)) { for (const e of l.elements) if (ts.isSpreadElement(e)) elements(e.expression, key, at, env, depth + 1); else property(e, key, at, env, depth + 1); return; }
    if (ts.isObjectLiteralExpression(l)) { for (const p of l.properties) if (ts.isPropertyAssignment(p)) property(p.initializer, key, at, env, depth + 1); return; }
    if (ts.isIdentifier(l)) {
      const d = target(l);
      if (d && ts.isVariableDeclaration(d) && d.initializer) {
        elements(d.initializer, key, at, NONE, depth + 1);
        return putLater(d, l.text, env, (a, e) => property(a, key, at, e, depth + 1), (a, e) => elements(a, key, at, e, depth + 1));
      }
    }
    if (ts.isPropertyAccessExpression(l)) { const inner = literalOf(l); if (inner) return elements(inner, key, at, NONE, depth + 1); }
    if (ts.isCallExpression(l) && ts.isPropertyAccessExpression(l.expression) && (SAME.has(l.expression.name.text) || text(l.expression) === "Object.values")) return elements(text(l.expression) === "Object.values" ? l.arguments[0]! : l.expression.expression, key, at, env, depth + 1);
    doubt(at, "an element of a list that can't be followed");
  };
  /** A.b where A is a fixed object: the expression written for b. */
  const literalOf = (n: ts.PropertyAccessExpression): ts.Expression | undefined => {
    const o = strip(n.expression), d = ts.isIdentifier(o) ? target(o) : undefined;
    const from = d && ts.isVariableDeclaration(d) && d.initializer ? strip(d.initializer) : ts.isPropertyAccessExpression(o) ? literalOf(o) && strip(literalOf(o)!) : undefined;
    const p = from && ts.isObjectLiteralExpression(from) ? from.properties.find(q => nameOf(q.name) === n.name.text) : undefined;
    return p && ts.isPropertyAssignment(p) ? p.initializer : undefined;
  };

  /** Follows an expression to its pieces; what can't be followed is a doubt. */
  const follow = (expression: ts.Expression, env: Env): void => { const n = strip(expression); once("follow", n, env, () => piece(n, env)); };
  const piece = (n: ts.Expression, env: Env): void => {
    if (ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || ts.isBigIntLiteral(n) || ts.isRegularExpressionLiteral(n)) return;
    if ([ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(n.kind)) return;
    if (ts.isTemplateExpression(n)) { for (const s of n.templateSpans) follow(s.expression, env); return; }
    if (ts.isConditionalExpression(n)) { follow(n.whenTrue, env); return follow(n.whenFalse, env); }
    if (ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n) || ts.isTypeOfExpression(n) || ts.isVoidExpression(n)) return;   // a number or a yes/no
    if (ts.isArrayLiteralExpression(n)) { for (const e of n.elements) follow(ts.isSpreadElement(e) ? e.expression : e, env); return; }
    if (ts.isSpreadElement(n)) return follow(n.expression, env);
    if (ts.isBinaryExpression(n)) switch (n.operatorToken.kind) {
      case ts.SyntaxKind.PlusToken: case ts.SyntaxKind.BarBarToken: case ts.SyntaxKind.QuestionQuestionToken: follow(n.left, env); return follow(n.right, env);
      case ts.SyntaxKind.AmpersandAmpersandToken: case ts.SyntaxKind.CommaToken: case ts.SyntaxKind.EqualsToken: return follow(n.right, env);
      case ts.SyntaxKind.PlusEqualsToken: case ts.SyntaxKind.QuestionQuestionEqualsToken: case ts.SyntaxKind.BarBarEqualsToken: case ts.SyntaxKind.AmpersandAmpersandEqualsToken: follow(n.left, env); return follow(n.right, env);
      default: return;                                                                            // arithmetic and comparisons
    }
    if (ts.isArrowFunction(n) || ts.isFunctionExpression(n)) { for (const r of returns(n)) follow(r, env); return; }
    if (ts.isIdentifier(n)) {
      if (n.text === "undefined") return;
      const d = target(n);
      if (!d) return doubt(n, "a name that isn't declared in src");
      if (ts.isVariableDeclaration(d)) {
        if (d.initializer) follow(d.initializer, env);
        else if (ts.isForOfStatement(d.parent.parent)) follow(d.parent.parent.expression, env);
        else if (ts.isForInStatement(d.parent.parent)) return doubt(n, "a key of an object");
        return later(d, n.text, env);
      }
      if (ts.isBindingElement(d)) return pattern(d, n, env);
      if (ts.isParameter(d)) { parameter(d, n, env); return later(d, n.text, env); }
      if (ts.isFunctionDeclaration(d)) { for (const r of returns(d)) follow(r, NONE); return; }
      return doubt(n, "a name that can't be followed");
    }
    if (ts.isPropertyAccessExpression(n)) {
      if (["length", "size", "byteLength"].includes(n.name.text)) return;
      if (n.expression.kind === ts.SyntaxKind.ThisKeyword) return field(n);
      const o = strip(n.expression);
      if (ts.isIdentifier(o)) { const d = declared(o); if (d && ts.isNamespaceImport(d)) { const spec = d.parent.parent.moduleSpecifier, v = ts.isStringLiteral(spec) ? exported(moduleFile(n.getSourceFile().fileName, spec.text), n.name.text) : undefined; if (v && ts.isVariableDeclaration(v) && v.initializer) return follow(v.initializer, NONE); } }
      return property(n.expression, n.name.text, n, env);
    }
    if (ts.isElementAccessExpression(n)) {
      const k = strip(n.argumentExpression), o = strip(n.expression);
      if (ts.isIdentifier(o)) { const d = target(o); if (d && ts.isVariableDeclaration(d) && d.initializer && ts.isArrayLiteralExpression(strip(d.initializer))) return follow(o, env); }
      return property(n.expression, ts.isStringLiteralLike(k) ? k.text : undefined, n, env);
    }
    if (ts.isCallExpression(n)) return call(n, env);
    if (ts.isNewExpression(n)) { if (["Set", "Map", "Array"].includes(text(n.expression))) { for (const a of n.arguments ?? []) follow(a, env); return; } }
    doubt(n, "an expression that can't be followed");
  };
  /** Buffer.compare(…), Object.keys(…): the runtime's own, not a method of src. */
  const onBuiltIn = (c: ts.CallExpression) => { const o = strip((strip(c.expression) as ts.PropertyAccessExpression).expression); return ts.isIdentifier(o) && /^[A-Z]/.test(o.text) && !declared(o); };
  const extendsFrom = (c: ts.ClassLikeDeclaration | undefined, base: ts.ClassLikeDeclaration | undefined): boolean => {
    const e = c?.heritageClauses?.find(h => h.token === ts.SyntaxKind.ExtendsKeyword)?.types[0]?.expression, b = e && ts.isIdentifier(e) ? target(e) : undefined;
    return !!b && !!base && (b === base || ts.isClassLike(b) && extendsFrom(b, base));
  };
  const isInstance = (id: ts.Identifier, cls: ts.ClassLikeDeclaration | undefined) => {
    const d = target(id), t = d && (ts.isVariableDeclaration(d) || ts.isParameter(d)) ? d : undefined, made = t?.initializer && strip(t.initializer);
    return !!cls?.name && (t?.type?.getText() === cls.name.text || !!made && ts.isNewExpression(made) && ts.isIdentifier(made.expression) && target(made.expression) === cls);
  };
  /** this.x: what the class, and those that extend it, put there. */
  const field = (n: ts.PropertyAccessExpression): void => {
    const cls = classOf(n), name = n.name.text; let found = false;
    for (const m of cls?.members ?? []) {
      if (ts.isPropertyDeclaration(m) && nameOf(m.name) === name) { if (m.initializer) { found = true; follow(m.initializer, NONE); } }
      if (ts.isGetAccessorDeclaration(m) && nameOf(m.name) === name) { found = true; for (const r of returns(m)) follow(r, NONE); }
      if (ts.isConstructorDeclaration(m)) for (const p of m.parameters) if (ts.isIdentifier(p.name) && p.name.text === name && ts.getCombinedModifierFlags(p)) { found = true; parameter(p, n, NONE); }
    }
    for (const w of writes.get(name) ?? []) {
      const to = strip((w.left as ts.PropertyAccessExpression).expression), here = to.kind === ts.SyntaxKind.ThisKeyword;
      if (here ? classOf(w) === cls || extendsFrom(classOf(w), cls) : ts.isIdentifier(to) && isInstance(to, cls)) { found = true; follow(w.right, NONE); }
    }
    for (const f of files.values()) for (const c of f.classes) if (extendsFrom(c, cls)) for (const m of c.members) if (ts.isPropertyDeclaration(m) && nameOf(m.name) === name && m.initializer) { found = true; follow(m.initializer, NONE); }
    if (!found) doubt(n, "a field with no value in its class");
  };
  const call = (n: ts.CallExpression, env: Env): void => {
    const callee = strip(n.expression), whole = text(callee);
    if (ts.isIdentifier(callee)) {
      if (NUMBER_CALLS.has(callee.text)) return;
      if (callee.text === "String" && n.arguments[0]) return follow(n.arguments[0], env);
      const d = target(callee), fn = functionOf(d) ?? (d && ts.isParameter(d) && env.has(d) ? functionOf(strip(env.get(d)!.node)) : undefined);
      if (!fn) return doubt(n, "a function that can't be found");
      const results = returns(fn); if (!results.length) return doubt(n, "a function that returns nothing to follow");
      const inner = bind(fn, n.arguments, env); for (const r of results) follow(r, inner); return;
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const name = callee.name.text;
      if (whole.startsWith("Math.") || whole === "Date.now") return;
      if (whole === "Object.keys" && n.arguments[0]) { const o = strip(n.arguments[0]), d = ts.isIdentifier(o) ? target(o) : undefined, v = d && ts.isVariableDeclaration(d) && d.initializer ? strip(d.initializer) : o; if (ts.isObjectLiteralExpression(v) && v.properties.every(p => nameOf(p.name) !== undefined)) return; return doubt(n, "the keys of an object that isn't written in the code"); }
      if (whole === "Object.values" && n.arguments[0]) return follow(n.arguments[0], env);
      if (whole === "Array.from") { if (n.arguments[1]) return follow(n.arguments[1], env); return follow(n.arguments[0]!, env); }
      if (name === "map" || name === "flatMap") { const cb = strip(n.arguments[0]!); if (ts.isIdentifier(cb)) { follow(callee.expression, env); if (NUMBER_CALLS.has(cb.text) || cb.text === "String") return; const fn = functionOf(target(cb)); if (!fn) return doubt(n, "a function that can't be found"); const inner = new Map([[fn.parameters[0] as ts.Node, { node: callee.expression, env }]]); for (const r of returns(fn)) follow(r, inner); return; } return follow(cb, env); }
      if (name === "reduce") { for (const a of n.arguments) follow(a, env); return; }
      if (SAME.has(name)) return follow(callee.expression, env);
      if (PLUS_ARGS.has(name)) { if (whole.startsWith("Array(") || whole.startsWith("new Array(")) { for (const a of n.arguments) follow(a, env); return; } follow(callee.expression, env); for (const a of name === "repeat" ? [] : name.startsWith("replace") ? n.arguments.slice(1) : n.arguments) follow(a, env); return; }
      const fn = calleeOf(n);
      if (fn && returns(fn).length) { const inner = bind(fn, n.arguments, env); for (const r of returns(fn)) follow(r, inner); return; }
    }
    doubt(n, "a call that can't be followed");
  };

  const isSql = (a: ts.Expression): boolean => ts.isStringLiteralLike(a) ? SQL_START.test(a.text) : ts.isTemplateExpression(a) ? SQL_START.test(a.head.text) : ts.isBinaryExpression(a) ? isSql(leftmost(a)) : false;
  const leftmost = (a: ts.Expression): ts.Expression => { a = strip(a); while (ts.isBinaryExpression(a)) a = strip(a.left); return a; };
  let statements = 0, built = 0;
  const parts = new Map<string, SqlPart>();
  for (const f of files.values()) {
    const sinks = f.calls.flatMap(c => { const e = strip(c.expression); return ts.isPropertyAccessExpression(e) && SINKS.has(e.name.text) && c.arguments.length ? [{ c, on: text(e.expression), a: strip(c.arguments[0]!) }] : []; });
    for (const l of f.loose) {
      const on = text((l as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression); if (!DATABASE.test(on)) continue;
      statement = `${f.path}: ${text(l)}`; out = new Map(); doubt(l, "a database's prepare, exec or pragma is handed on, so its statements can't be seen"); for (const [k, v] of out) parts.set(k, v);
    }
    const databases = new Set(sinks.filter(x => isSql(x.a)).map(x => x.on));                       // what is given SQL once is a database in this file
    for (const { c, on, a } of sinks) {
      if (!databases.has(on) && !DATABASE.test(on) && !(ts.isIdentifier(a) && /sql|query|statement/i.test(a.text))) continue;   // RegExp.exec, a file store's prepare
      statements++; if (ts.isStringLiteralLike(a)) continue;
      built++; statement = `${f.path}: ${text(c).slice(0, 100)}`; out = new Map(); follow(a, NONE);
      for (const [k, v] of out) if (!parts.has(k)) parts.set(k, v);
    }
  }
  return { statements, built, parts: [...parts.values()] };
}
