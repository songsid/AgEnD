/**
 * M-5934: the text of a SQL statement is written in the code; values are bound with ? or @name.
 *
 * tests/support/sql-statement-parts.ts follows the text of every statement in src back to where it is written. This test
 * fails when a part can't be followed to fixed text or a number and is not on the list below.
 *
 * When it fails for your change:
 *  - A value (an id, a name, a search word, a date) belongs in .run/.get/.all, with ? or @name in the text.
 *  - A column, a table or an order: pick it from a fixed list in the code (a Record from the choice to the text).
 *  - A part that is safe but can't be followed: add it to APPROVED with its file, function, expression and the reason
 *    why no request can change it. Say so in the PR; it needs a security review.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import { sqlStatementParts } from "./support/sql-statement-parts.js";

/** "file › function › expression": why it is safe. No line numbers, so that moving code changes nothing here. */
const APPROVED: Record<string, string> = {
  "src/delivery-outbox.ts › DeliveryOutbox.observeWorkingState › this.db.pragma(\"busy_timeout\", { simple: true })": "The connection's own time-out, read from SQLite and put back: a number.",
  "src/host-monitoring-history-store.ts › HostHistoryStore.constructor › this.budget.maxPages": "A page count worked out by host-monitoring-history-policy.ts from fixed sizes: a number.",
  "src/hub/http/stream-authority.ts › compare › column": "A column of authorityTables, the fixed list at the top of that file.",
  "src/hub/http/stream-authority.ts › installRoomStreamTriggers › spec.compare ?? different": "Two functions of that file; they get the columns of authorityTables.",
  "src/hub/http/stream-authority.ts › installRoomStreamTriggers.bump › spec.row(image)": "A function of authorityTables that returns fixed text around OLD or NEW.",
  "src/hub/roles/cutover-inventory.ts › captureRoleCutoverInventory › c.name": "A column name read from the Hub database's own schema (PRAGMA table_info), then quoted.",
  "src/restore-archive.ts › snapshot › db.prepare(\"SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'\").pluck().all()": "A table name of a CLI's own database file; anything but letters, digits and _ is refused before it is used.",
  "src/view-api.ts › handleViewRequest › m[2]": "The picture slot from the address: the pattern above it lets only portrait or banner through.",
};

const root = join(import.meta.dirname, "..");
const sources = () => {
  const out = new Map<string, string>();
  for (const e of readdirSync(join(root, "src"), { recursive: true, withFileTypes: true })) {
    const path = relative(root, join(e.parentPath, e.name)).split(sep).join("/");
    if (e.isFile() && /\.(?:ts|mts|cts|js|mjs|cjs)$/.test(path) && !path.endsWith(".d.ts") && !path.startsWith("src/ui/")) out.set(path, readFileSync(join(root, path), "utf8"));   // src/ui runs in the browser
  }
  return out;
};

describe("SQL statements in src (M-5934)", () => {
  it("are made only of text and numbers written in the code, or of parts on the approved list", () => {
    const { statements, built, parts } = sqlStatementParts(sources());
    const found = new Map(parts.map(p => [`${p.file} › ${p.fn} › ${p.expr}`, `${p.why}; reached from ${p.statement}`]));
    const unknown = [...found].filter(([key]) => !Object.hasOwn(APPROVED, key)).map(([key, why]) => `${key}\n    ${why}`);
    expect(unknown, "Not fixed text. Bind the value, or see the top of this file").toEqual([]);
    expect(Object.keys(APPROVED).filter(key => !found.has(key)), "No longer needed: remove these from APPROVED").toEqual([]);
    // The follower must not have gone blind: src has about 3,000 statements, 360 of them put together.
    expect(statements).toBeGreaterThan(2_500); expect(built).toBeGreaterThan(300);
  }, 120_000);
});

/** What is reported for one piece of code; `body` is a name for whatever a request sends. */
const report = (code: string, more: Record<string, string> = {}) => sqlStatementParts(new Map([["src/a.ts", code], ...Object.entries(more)])).parts.map(p => p.expr);
const inHandler = (code: string) => `export function handle(db: Database, body: any, res: any) {\n${code}\n}\nserver.on("request", (req, res) => handle(db, JSON.parse(req.body), res));`;

describe("the follower reports a request's text in a statement", () => {
  it.each<[string, string]>([
    ["in a template", "db.prepare(`SELECT * FROM t WHERE id='${body.id}'`).get();"],
    ["added with +", "db.prepare(\"SELECT * FROM t WHERE id='\" + body.id + \"'\").get();"],
    ["through a name", "const sql = `DELETE FROM t WHERE id=${body.id}`; db.prepare(sql).run();"],
    ["set later", "let order = 'id'; if (body.order) order = body.order; db.prepare(`SELECT * FROM t ORDER BY ${order}`).all();"],
    ["added later with +=", "let sql = 'SELECT * FROM t'; sql += ` WHERE a=${body.a}`; db.prepare(sql).all();"],
    ["as one of two choices", "db.prepare(`SELECT * FROM t ${body.all ? '' : body.filter}`).all();"],
    ["pushed into a filter list", "const where = ['a=?']; where.push(`b='${body.b}'`); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all(1);"],
    ["pushed by a local helper", "const where: string[] = []; const add = (part: string) => { where.push(part); }; add('a=1'); add(body.part); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["pushed by a function the list is handed to", "const where: string[] = []; fill(where, body); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();\nfunction fill(list: string[], from: any) { list.push(from.part); }"],
    ["handed to a function nobody can see", "const where: string[] = []; outside(where, body); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["as the keys of what was sent", "const cols = Object.keys(body); db.prepare(`INSERT INTO t(${cols.join(',')}) VALUES(1)`).run();"],
    ["as the column of a pair", "const set: Array<[string, unknown]> = []; for (const k in body) set.push([k, body[k]]); db.prepare(`UPDATE t SET ${set.map(([k]) => `${k}=?`).join(',')}`).run();"],
    ["as keys read back from an object that was filled from it", "const set: Record<string, unknown> = {}; for (const k in body) set[k] = body[k]; db.prepare(`UPDATE t SET ${Object.keys(set).map(k => `${k}=?`).join(',')} WHERE id=?`).run(...Object.values(set), 1);"],
    ["as keys put in with Object.assign", "const set: Record<string, unknown> = {}; Object.assign(set, body); db.prepare(`UPDATE t SET ${Object.keys(set).map(k => `${k}=?`).join(',')}`).run(...Object.values(set));"],
    ["as keys put in through a second name or a helper", "const set: Record<string, unknown> = {}; const s = set; keep(s); db.prepare(`UPDATE t SET ${Object.keys(set).join('=?,')}=?`).run();\nfunction keep(to: any) { for (const k of Object.keys(body)) to[k] = 1; }"],
    ["as the keys of its entries", "db.prepare(`UPDATE t SET ${Object.entries(body).map(([k]) => `${k}=?`).join(',')}`).run(...Object.values(body));"],
    ["pushed through a second name of the list", "const where = ['a=1']; const w = where; w.push(body.part); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["on a handle that isn't called a database, with the text from a function", "const build = (b: any) => `SELECT * FROM t WHERE ${b.where}`; res.conn.prepare(build(body)).all();"],
    ["on a handle that isn't called a database, with a spliced beginning", "const start = 'SELECT *'; res.conn.prepare(`${start} FROM t WHERE ${body.where}`).all();"],
    ["on a handle that is only declared as a database", "const conn: Database.Database = open(); conn.prepare(make(body)).all();"],
    ["the values in place of ? marks", "db.prepare(`SELECT * FROM t WHERE id IN (${body.ids.map((id: string) => `'${id}'`).join(',')})`).all();"],
    ["returned by a function", "const order = (o: string) => o || 'id'; db.prepare(`SELECT * FROM t ORDER BY ${order(body.order)}`).all();"],
    ["taken apart first", "const { order = 'id' } = body; db.prepare(`SELECT * FROM t ORDER BY ${order}`).all();"],
    ["set together with others", "let order = 'id', n = 1; [order, n] = body.both; db.prepare(`SELECT * FROM t ORDER BY ${order}`).all(n);"],
    ["put into an object", "const by = { sql: 'id' }; by.sql = body.order; db.prepare(`SELECT * FROM t ORDER BY ${by.sql}`).all();"],
    ["in a pragma", "db.pragma(`user_version = ${body.v}`);"],
    ["in exec", "db.exec(`CREATE TABLE ${body.name}(id)`);"],
    ["cast to a fixed type", "const slot = body.slot as 'portrait' | 'banner'; db.prepare(`UPDATE t SET ${slot}=?`).run(1);"],
    ["when prepare itself is handed on", "const run = db.prepare.bind(db); run(`SELECT ${body.x}`);"],
  ])("%s", (_name, code) => { expect(report(inHandler(code))).not.toEqual([]); });

  it.each<[string, string]>([
    ["a list by its index", "const where = ['a']; where[where.length] = body.x; db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a spread list", "const where = ['a', ...body.list]; db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a push for each part", "const where = ['a']; body.list.forEach((p: string) => where.push(p)); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["push.apply", "const where = ['a']; where.push.apply(where, body.list); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["Array.prototype.push.call", "const where = ['a']; Array.prototype.push.call(where, body.x); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a rest parameter", "const where = ['a']; const add = (...p: string[]) => where.push(...p); add(body.x); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a list inside an object", "const q = { where: ['a'] }; q.where.push(body.x); db.prepare(`SELECT * FROM t WHERE ${q.where.join(' AND ')}`).all();"],
    ["a list taken out of an object", "const q = { where: ['a'] }; q.where.push(body.x); const { where } = q; db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a Set", "const s = new Set(['a']); s.add(body.x); db.prepare(`SELECT ${[...s].join(',')} FROM t`).all();"],
    ["a Set's second name", "const s = new Set(['a']); const z = s; z.add(body.x); db.prepare(`SELECT ${[...s].join(',')} FROM t`).all();"],
    ["the keys of a Map", "const m = new Map<string, number>(); m.set(body.x, 1); db.prepare(`SELECT ${[...m.keys()].join(',')} FROM t`).all();"],
    ["a list inside a Map", "const m = new Map([['w', ['a']]]); m.get('w')!.push(body.x); db.prepare(`SELECT * FROM t WHERE ${m.get('w')!.join(' AND ')}`).all();"],
    ["a function in replace", "const sql = 'SELECT * FROM t WHERE $x'.replace('$x', () => body.x); db.prepare(sql).all();"],
    ["reduce", "const sql = body.list.reduce((a: string, b: string) => a + ' AND ' + b, 'SELECT * FROM t WHERE 1'); db.prepare(sql).all();"],
    ["arguments[0]", "function f() { return db.prepare('SELECT ' + arguments[0]).all(); } f(body.x);"],
    ["a function that sets a name outside it", "let order = 'id'; const pick = () => { order = body.o; }; pick(); db.prepare(`SELECT * FROM t ORDER BY ${order}`).all();"],
    ["a generator", "function* parts() { yield 'a'; yield body.x; } db.prepare(`SELECT ${[...parts()].join(',')} FROM t`).all();"],
    ["a list a function hands out", "const where = ['a']; const get = () => where; get().push(body.x); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a list inside a list", "const where = ['a']; const all = [where]; all[0].push(body.x); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a list inside an object made on the spot", "const where = ['a']; ({ w: where }).w.push(body.x); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["?? with a fixed fallback", "const where = body.where ?? ['a']; db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["an object inside an object", "const by = { a: { sql: 'x' } }; by.a.sql = body.o; db.prepare(`SELECT ${by.a.sql}`).all();"],
    ["an object's second name", "const by = { sql: 'x' }; const z = by; z.sql = body.o; db.prepare(`SELECT ${by.sql}`).all();"],
    ["a function that changes an object", "const by = { sql: 'x' }; const f = (o: any) => { o.sql = body.o; }; f(by); db.prepare(`SELECT ${by.sql}`).all();"],
    ["Object.assign over a fixed key", "const by = { sql: 'x' }; Object.assign(by, body); db.prepare(`SELECT ${by.sql}`).all();"],
    ["Object.defineProperty", "const by: any = {}; Object.defineProperty(by, 'sql', { value: body.x }); db.prepare(`SELECT ${by.sql}`).all();"],
    ["a spread after a fixed key", "const by = { sql: 'x', ...body }; db.prepare(`SELECT ${by.sql}`).all();"],
    ["a copy of the whole request", "const cols = { ...body }; db.prepare(`SELECT ${Object.keys(cols).join(',')} FROM t`).all();"],
    ["concat", "const a = ['x']; const where = a.concat(body.list); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["filter", "const where = [body.x, 'a'].filter(Boolean); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["unshift after sort", "const where = ['a'].sort(); where.unshift(body.x); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["a switch", "let sql = 'SELECT 1'; switch (body.k) { case 1: sql = `SELECT ${body.x}`; } db.prepare(sql).all();"],
    ["a comma expression", "let o = 'id'; o = (0, body.x); db.prepare(`SELECT * FROM t ORDER BY ${o}`).all();"],
    ["await", "const o = await Promise.resolve(body.x); db.prepare(`SELECT * FROM t ORDER BY ${o}`).all();"],
    ["then", "Promise.resolve('id').then(o => db.prepare(`SELECT * FROM t ORDER BY ${o + body.x}`).all());"],
    ["a tagged template", "const t = (s: any, ...v: any[]) => s[0] + v[0]; db.prepare(t`SELECT ${body.x}`).all();"],
    ["function.call", "const build = (x: string) => `SELECT ${x}`; db.prepare(build.call(null, body.x)).all();"],
    ["a number nobody checked", "db.prepare(`SELECT * FROM t LIMIT ${body.n}`).all();"],
    ['db["prepare"]', "db['prepare'](`SELECT ${body.x}`).all();"],
    ["{ prepare } taken out of the database", "const { prepare } = db; prepare(`SELECT ${body.x}`);"],
    ["keys pushed from Object.entries", "const where: string[] = []; for (const [k, v] of Object.entries(body)) where.push(`${k}=?`); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
    ["String() after a reset", "const where = ['a']; where.length = 0; where.push(String(body.x)); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all();"],
  ])("the less usual ways: %s", (_name, code) => { expect(report(inHandler(code))).not.toEqual([]); });
  it.each<[string, string]>([
    ["a list in a field", "export class S { private where = ['a']; add(p: string) { this.where.push(p); } all(db: any) { return db.prepare(`SELECT * FROM t WHERE ${this.where.join(' AND ')}`).all(); } } const s = new S(); server.on('x', (r: any) => s.add(r.x));"],
    ["a field set from outside", "export class S { table = 'a'; all(db: any) { return db.prepare(`SELECT * FROM ${this.table}`).all(); } } const s = new S(); server.on('x', (r: any) => { s.table = r.x; });"],
    ["a setter", "export class S { private t = 'a'; set table(v: string) { this.t = v; } all(db: any) { return db.prepare(`SELECT * FROM ${this.t}`).all(); } } const s = new S(); server.on('x', (r: any) => { s.table = r.x; });"],
  ])("%s", (_name, code) => { expect(report(code)).not.toEqual([]); });
  it("a fixed list that another file adds to", () => {
    expect(report("export const LIST = ['a']; export const all = (db: any) => db.prepare(`SELECT ${LIST.join(',')}`).all();", { "src/b.ts": "import { LIST } from './a.js'; server.on('x', (r: any) => LIST.push(r.x));" })).not.toEqual([]);
  });

  it("through a helper in another file, at the caller that sends it", () => {
    const helper = "export function read(db: Database, sql: string, ...values: unknown[]) { return db.prepare(sql).all(...values); }";
    expect(report("import { read } from './b.js'; export const ok = (db: any) => read(db, 'SELECT 1');", { "src/b.ts": helper })).toEqual([]);
    expect(report("import { read as rows } from './b.js'; export const bad = (db: any, body: any) => rows(db, `SELECT ${body.x}`); route(bad);", { "src/b.ts": helper })).not.toEqual([]);
  });
  it("through a helper that is also called as part of its whole module, or by a name from import()", () => {
    const helper = "export function read(db: Database, sql: string) { return db.prepare(sql).all(); }\nexport const all = (db: Database) => read(db, 'SELECT 1');";
    for (const call of ["import * as b from './b.js'; export const bad = (db: any, body: any) => b.read(db, `SELECT ${body.x}`); route(bad);",
      "export const bad = async (db: any, body: any) => { const b = await import('./b.js'); b.read(db, `SELECT ${body.x}`); }; route(bad);",
      "export const bad = async (db: any, body: any) => { const { read } = await import('./b.js'); read(db, `SELECT ${body.x}`); }; route(bad);",
      "export { read as rows } from './b.js';"]) expect(report(call, { "src/b.ts": helper }), call).not.toEqual([]);
    expect(report("import * as b from './b.js'; export const ok = (db: any) => b.read(db, 'SELECT 2');", { "src/b.ts": helper })).toEqual([]);
  });
  it("through a field of a class, also one set by a class that extends it", () => {
    const store = "export class Store { protected table = 'a'; constructor(private db: any) {} all() { return this.db.prepare(`SELECT * FROM ${this.table}`).all(); } }";
    expect(report(store)).toEqual([]);
    expect(report(`${store}\nclass Other extends Store { protected table = process.argv[2]!; }`)).not.toEqual([]);
  });
});

describe("the follower lets through what is written in the code", () => {
  it.each<[string, string]>([
    ["? marks for a list", "db.prepare(`SELECT * FROM t WHERE id IN (${body.ids.map(() => '?').join(',')})`).all(...body.ids);"],
    ["a filter list with bound values", "const where: string[] = [], args: unknown[] = []; if (body.a) { where.push('a=?'); args.push(body.a); } db.prepare(`SELECT * FROM t ${where.length ? `WHERE ${where.join(' AND ')}` : ''} LIMIT ?`).all(...args, 5);"],
    ["columns from a fixed list, with the values bound", "const set: Array<[string, unknown]> = []; for (const key of ['name', 'role'] as const) if (key in body) set.push([key, body[key]]); db.prepare(`UPDATE t SET ${set.map(([k]) => `${k}=@${k}`).join(',')}`).run(Object.fromEntries(set));"],
    ["keys read back from an object with fixed keys", "const set: Record<string, unknown> = { at: 1 }; set.a = body.a; if (body.b) set['b'] = body.b; db.prepare(`UPDATE t SET ${Object.keys(set).map(k => `${k}=?`).join(',')} WHERE id=?`).run(...Object.values(set), 1);"],
    ["a list with a second name that gets fixed text", "const where = ['a=1']; const w = where; w.push('b=?'); db.prepare(`SELECT * FROM t WHERE ${where.join(' AND ')}`).all(body.b);"],
    ["an order picked from a fixed map", "const ORDER = Object.freeze({ new: 'at DESC', old: 'at' }); db.prepare(`SELECT * FROM t ORDER BY ${ORDER[body.order as 'new']}`).all();"],
    ["numbers", "const LIMIT = 50; db.prepare(`SELECT * FROM t LIMIT ${Math.min(LIMIT, 10) + 1} OFFSET ${Number(body.from)}`).all();"],
    ["a fixed helper for a schema change", "const column = (table: string, name: string) => db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} TEXT`); column('t', 'a'); column('t', 'b');"],
    ["a regular expression's exec, and a prepare that isn't a database's", "/a(b)/.exec(body.text); res.files.prepare(body.name);"],
  ])("%s", (_name, code) => { expect(report(inHandler(code))).toEqual([]); });
});
