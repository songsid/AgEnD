/**
 * M-4386: a Discord snowflake (19 digits) or another 64-bit platform ID written without quotes is a YAML integer, and a
 * JS number keeps only 53 bits of it: the last digits change before anything can read them. The old guard quoted such
 * IDs line by line before parsing, so a flow list (`allowed_users: [1234567890123456789]`) or a trailing comment slipped
 * past it. This schema reads every bare decimal integer of 16 or more digits as its own text, wherever it is written,
 * and is otherwise js-yaml's default schema in its own order.
 */
import yaml from "js-yaml";

const LONG_INTEGER = /^-?[0-9]{16,}$/;

// Its own tag: js-yaml keeps one implicit type per tag, so one sharing int's tag would be replaced by int itself.
const longIntegerAsText = new yaml.Type("tag:agend.dev,2026:long-id", {
  kind: "scalar",
  resolve: (data: unknown) => typeof data === "string" && LONG_INTEGER.test(data),
  construct: (data: string) => data,
});

// js-yaml 4 exports its built-in types as `types`; @types/js-yaml does not declare it.
const types = (yaml as unknown as { types: Record<"null" | "bool" | "int" | "float" | "timestamp" | "merge" | "binary" | "omap" | "pairs" | "set", yaml.Type> }).types;

// DEFAULT_SCHEMA is FAILSAFE + [null, bool, int, float] + [timestamp, merge]; the long-integer type goes before int so it
// wins for those scalars. A quoted value is a string already and never reaches an implicit type.
export const ID_SAFE_SCHEMA = yaml.FAILSAFE_SCHEMA.extend({
  implicit: [types.null, types.bool, longIntegerAsText, types.int, types.float, types.timestamp, types.merge],
  explicit: [types.binary, types.omap, types.pairs, types.set],
});

/** js-yaml's load with long platform IDs kept as text (M-4386). */
export function loadYamlKeepingIds(source: string): unknown {
  return yaml.load(source, { schema: ID_SAFE_SCHEMA });
}
