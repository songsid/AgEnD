/**
 * M-4386: a Discord snowflake (19 digits) or another 64-bit platform ID written without quotes is a YAML integer, and a
 * JS number keeps only 53 bits of it: the last digits change before anything can read them. The old guard quoted such
 * IDs line by line before parsing, so a flow list (`allowed_users: [1234567890123456789]`) or a trailing comment slipped
 * past it. This schema reads every decimal integer of 16 or more digits as its own text (a leading `+` dropped), wherever
 * it is written and whether its int tag is implied or explicit (`!!int`), and is otherwise js-yaml's default schema in
 * its own order.
 *
 * M-4565: without js-yaml's implicit timestamp type. AgEnD writes its times (a sub-topic's started_at, archived_at, …)
 * as ISO text, unquoted; that type read them back as Date objects, so a later string comparison threw (every sub-topic
 * sweep failed once a parent had two archived sub-topics) and a record's identity changed across a reload. A time now
 * reads back as the text that was written. An explicit `!!timestamp` is still a Date.
 */
import yaml from "js-yaml";

const LONG_INTEGER = /^[-+]?[0-9]{16,}$/;

// js-yaml 4 exports its built-in types as `types`; @types/js-yaml does not declare it.
type Builtin = yaml.Type & { resolve(data: unknown): boolean; construct(data: unknown): unknown; predicate?: (data: object) => boolean };
const types = (yaml as unknown as { types: Record<"null" | "bool" | "int" | "float" | "timestamp" | "merge" | "binary" | "omap" | "pairs" | "set", Builtin> }).types;

// The int type itself, so an explicit `!!int` takes the same path (js-yaml keeps one type per tag and kind). Dumping is
// not used with this schema, so only what loading needs is carried over.
const intKeepingLongIds = new yaml.Type("tag:yaml.org,2002:int", {
  kind: "scalar",
  resolve: (data: unknown) => types.int.resolve(data),
  construct: (data: unknown) => typeof data === "string" && LONG_INTEGER.test(data) ? data.replace(/^\+/, "") : types.int.construct(data),
});

// DEFAULT_SCHEMA is FAILSAFE + [null, bool, int, float] + [timestamp, merge]; this int stands in for js-yaml's, and the
// timestamp is explicit only (M-4565). A quoted value is a string already and never reaches an implicit type.
export const ID_SAFE_SCHEMA = yaml.FAILSAFE_SCHEMA.extend({
  implicit: [types.null, types.bool, intKeepingLongIds, types.float, types.merge],
  explicit: [types.timestamp, types.binary, types.omap, types.pairs, types.set],
});

/** js-yaml's load with long platform IDs kept as text (M-4386). */
export function loadYamlKeepingIds(source: string): unknown {
  return yaml.load(source, { schema: ID_SAFE_SCHEMA });
}
