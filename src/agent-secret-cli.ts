import { constants as osConstants } from "node:os";
import { finished } from "node:stream/promises";
import type { Writable } from "node:stream";
import type { Command } from "commander";
import { join } from "node:path";
import { spawn } from "./child-process.js";
import { loadFleetConfig } from "./config.js";
import { getLocale, t } from "./locale.js";
import { AgentSecretError, validSecretName } from "./agent-secrets.js";
import { AGENT_SECRET_FIELD } from "./agent-secret-segments.js";
import { agentSecretMask, type AgentSecretMaskValue } from "./agent-secret-mask.js";
import { agentSecretStore } from "./agent-secret-target.js";
import { queueAgentSecretNotice } from "./agent-secret-notice.js";
import { takeSharedLease, type Lease } from "./state-lease.js";
import { readCurrent } from "./update-journal.js";
import { reservedSecretEnvKey, SECRET_ENV_KEY } from "./secret-store.js";
import type { AgentSecretStore, AgentSecretUse } from "./agent-secret-store.js";

type Selection = { all: string } | { variable: string; name: string; field: string };
type CliArgs =
  | { op: "list"; json: boolean }
  | { op: "get"; name: string; field: string }
  | { op: "inspect"; name: string }
  | { op: "split"; name: string; map: string }
  | { op: "test"; name: string; command: string[] }
  | { op: "exec"; select: Selection[]; command: string[] };

const copy = {
  en: {
    usage: "Use agend secret --help for the command syntax.",
    agent: "Run this command from a local AgEnD agent session.",
    missing: "The secret or field was not found.",
    refused: "This operation is unavailable for the secret in its current state.",
    top: "This secret is top secret. Use agend secret exec.",
    limit: "This secret has reached the limit of 10 tests per hour. Try again later.",
    store: "AgEnD couldn't read or update the agent's secret store.",
    child: "AgEnD couldn't start the command.",
    secret: "Secret", top_secret: "Top secret", broken: "Unreadable",
    unsplit: "Waiting to be split", split: "Split", passed: "Test passed", failed: "Test failed", none: "Untested",
  },
  "zh-TW": {
    usage: "請執行 agend secret --help 查看指令用法。",
    agent: "請在這台電腦上的 AgEnD Agent 工作階段執行這個指令。",
    missing: "找不到這筆機密或指定的欄位。",
    refused: "這筆機密目前無法執行這項操作。",
    top: "這是極機密。請使用 agend secret exec。",
    limit: "這筆機密已達每小時 10 次的測試上限，請稍後再試。",
    store: "AgEnD 無法讀取或更新 Agent 的機密。",
    child: "AgEnD 無法啟動這個指令。",
    secret: "機密", top_secret: "極機密", broken: "無法讀取",
    unsplit: "等待整理", split: "已整理", passed: "測試通過", failed: "測試失敗", none: "尚未測試",
  },
} as const;

const USAGE = `agend secret list [--json]
agend secret get <name>.<field>
agend secret inspect <name>
agend secret split <name> --map '#1=value'
agend secret exec [--env VAR=name.field]… [--all name] -- <cmd> [args…]
agend secret test <name> -- <cmd> [args…]`;

function reference(text: string): { name: string; field: string } | null {
  const dot = text.lastIndexOf(".");
  if (dot <= 0) return null;
  const name = text.slice(0, dot), field = text.slice(dot + 1);
  return validSecretName(name) && AGENT_SECRET_FIELD.test(field) ? { name, field } : null;
}

function parse(args: string[]): CliArgs | null {
  const [op, ...rest] = args;
  if (op === "list" && (!rest.length || rest.length === 1 && rest[0] === "--json")) return { op, json: rest.length === 1 };
  if (op === "get" && rest.length === 1) {
    const target = reference(rest[0]!);
    return target && { op, ...target };
  }
  const name = rest[0];
  if (op === "inspect" && rest.length === 1 && validSecretName(name)) return { op, name };
  if (op === "split" && rest.length === 3 && validSecretName(name) && rest[1] === "--map" && rest[2]) return { op, name, map: rest[2] };
  const cut = rest.indexOf("--"), command = rest.slice(cut + 1);
  if (cut < 0 || !command[0]) return null;
  if (op === "test" && cut === 1 && validSecretName(name)) return { op, name, command };
  if (op !== "exec" || cut % 2 !== 0) return null;
  const select: Selection[] = [];
  for (let i = 0; i < cut; i += 2) {
    const flag = rest[i], value = rest[i + 1]!;
    if (flag === "--all" && validSecretName(value)) { select.push({ all: value }); continue; }
    if (flag !== "--env") return null;
    const equal = value.indexOf("=");
    if (equal < 1) return null;
    const variable = value.slice(0, equal), ref = reference(value.slice(equal + 1));
    if (!ref || !usableVariable(variable)) return null;
    select.push({ variable, ...ref });
  }
  return { op, select, command };
}

const usableVariable = (name: string): boolean =>
  SECRET_ENV_KEY.test(name) && !reservedSecretEnvKey(name.toUpperCase()) && !/^(?:AGEND_|LD_|DYLD_)/iu.test(name);
function chosenValues(input: Selection[], use: (name: string) => AgentSecretUse): Array<AgentSecretMaskValue & { variable: string }> {
  const names = new Set<string>();
  const loaded = new Map<string, AgentSecretUse>();
  const get = (name: string): AgentSecretUse => {
    const found = loaded.get(name) ?? use(name);
    loaded.set(name, found);
    return found;
  };
  const chosen = input.flatMap(item => {
    if ("all" in item) {
      const { fields } = get(item.all);
      const prefix = item.all.toUpperCase().replace(/[^A-Z0-9_]/gu, "_");
      // raw is retained for re-splitting. A split secret's test uses only the chosen fields.
      return Object.entries(fields).filter(([field]) => field !== "raw" || Object.keys(fields).length === 1).map(([field, value]) => ({
        variable: `${/^\d/u.test(prefix) ? "_" : ""}${prefix}_${field.toUpperCase()}`, reference: `${item.all}.${field}`, value,
      }));
    }
    const { fields } = get(item.name);
    if (!Object.hasOwn(fields, item.field)) throw new AgentSecretError("not_found");
    return [{ variable: item.variable, reference: `${item.name}.${item.field}`, value: fields[item.field]! }];
  });
  for (const { variable } of chosen) {
    if (!usableVariable(variable) || names.has(variable)) throw new AgentSecretError("invalid_value");
    names.add(variable);
  }
  return chosen;
}

async function runChild(command: string[], values: Array<AgentSecretMaskValue & { variable: string }>, output: Writable, errors: Writable): Promise<number> {
  const env = { ...process.env, ...Object.fromEntries(values.map(({ variable, value }) => [variable, value])) };
  const child = spawn(command[0]!, command.slice(1), { env, stdio: ["inherit", "pipe", "pipe"], shell: false });
  const closed = new Promise<number>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code, signal) => resolve(code ?? (signal ? 128 + (osConstants.signals[signal] ?? 1) : 1)));
  });
  const outMask = agentSecretMask(values), errMask = agentSecretMask(values);
  child.stdout!.pipe(outMask).pipe(output, { end: false });
  child.stderr!.pipe(errMask).pipe(errors, { end: false });
  const [code] = await Promise.all([closed, finished(outMask, { cleanup: true }), finished(errMask, { cleanup: true })]);
  return code;
}

export async function runAgentSecretCommand(args: string[], deps: {
  store: () => AgentSecretStore;
  output: Writable;
  errors: Writable;
  takeWriteLease?: () => Lease | null;
}): Promise<number> {
  const words = copy[getLocale()];
  const warn = (line: string, exit: number) => { deps.errors.write(line + "\n"); return exit; };
  if (args.length === 1 && ["--help", "-h"].includes(args[0]!)) { deps.output.write(USAGE + "\n"); return 0; }
  const parsed = parse(args);
  if (!parsed) return warn(words.usage, 2);
  let lease: Lease | null = null;
  try {
    if (parsed.op === "exec" || parsed.op === "list" || parsed.op === "split" || parsed.op === "test") {
      lease = deps.takeWriteLease?.() ?? null;
      if (deps.takeWriteLease && !lease && parsed.op !== "list") return warn(t("secret.updating"), 4);
    }
    const store = deps.store();
    if (parsed.op === "list") {
      const list = store.list(!deps.takeWriteLease || lease !== null);
      if (parsed.json) deps.output.write(JSON.stringify(list) + "\n");
      else for (const row of list) {
        if (!("level" in row)) { deps.output.write(`${row.name}  ${words.broken}\n`); continue; }
        const fields = Object.entries(row.fields).map(([field, { length }]) => `${field} (${length})`);
        const test = row.test.state === "none" ? words.none : `${words[row.test.state]} ${new Date(row.test.at).toLocaleTimeString(getLocale(), { hour: "2-digit", minute: "2-digit" })}`;
        deps.output.write(`${row.name}  ${[words[row.level], ...fields, words[row.state], test].join(" · ")}\n`);
      }
      return 0;
    }
    if (parsed.op === "get") { deps.output.write(store.get(parsed.name, parsed.field)); return 0; }
    if (parsed.op === "inspect") {
      for (const row of store.inspect(parsed.name)) {
        deps.output.write(row.kind === "label" ? `#${row.number} label ${row.label}\n`
          : `#${row.number} value ${row.length} ${row.class}${row.marker ? ` marker ${row.marker}` : ""}\n`);
      }
      return 0;
    }
    if (parsed.op === "split") {
      const result = store.split(parsed.name, parsed.map);
      const fields = Object.keys(result.fields).filter(field => field !== "raw");
      queueAgentSecretNotice(store, { kind: "split", name: parsed.name, level: result.level, fields });
      deps.output.write(fields.join(", ") + "\n");
      return 0;
    }
    const test = parsed.op === "test" ? store.admitTest(parsed.name) : null;
    const selected: AgentSecretUse[] = [];
    const values = chosenValues(test ? [{ all: test.name }] : parsed.op === "exec" ? parsed.select : [], name => {
      const item = test ?? store.use(name);
      selected.push(item);
      return item;
    });
    store.recordUses(selected, parsed.command[0]!);
    if (!test) { lease?.release(); lease = null; }
    let status: number, startFailed = false;
    try { status = await runChild(parsed.command, values, deps.output, deps.errors); }
    catch { status = 5; startFailed = true; }
    if (test) {
      const result = store.finishTest(test.name, test.revision, parsed.command.join(" "), status);
      if (result?.test.state === "passed" || result?.test.state === "failed") {
        queueAgentSecretNotice(store, { kind: "test", name: test.name, level: test.level, ...result.test });
      }
    }
    return startFailed ? warn(words.child, status) : status;
  } catch (error) {
    if (error instanceof AgentSecretError) {
      if (error.code === "not_found") return warn(words.missing, 3);
      if (error.code === "limit") return warn(words.limit, 4);
      if (error.code === "refused") return warn(parsed.op === "get" ? words.top : words.refused, 4);
      if (error.code === "invalid_name" || error.code === "invalid_value") return warn(words.usage, 2);
    }
    return warn(words.store, 5);
  } finally { lease?.release(); }
}

export function registerAgentSecretCommand(program: Command, home: string): void {
  program.command("secret")
    .description("List and use the current agent's secrets")
    .allowUnknownOption(true)
    .passThroughOptions()
    .helpOption(false)
    .argument("[arguments...]")
    .action(async (args: string[]) => {
      const instance = process.env.AGEND_INSTANCE_NAME;
      if (!instance && !(args.length === 1 && ["--help", "-h"].includes(args[0]!))) {
        process.stderr.write(copy[getLocale()].agent + "\n"); process.exitCode = 4; return;
      }
      const dataDir = process.env.AGEND_FLEET_DATA_DIR || home;
      process.exitCode = await runAgentSecretCommand(args, { output: process.stdout, errors: process.stderr,
        takeWriteLease: () => {
          // Avoid waiting on the updater's exclusive lock. The shared lease rechecks the journal after locking.
          if (readCurrent(dataDir).state !== "none") return null;
          const claimed = takeSharedLease(dataDir, "secret", { busyMs: 0 });
          return claimed.ok ? claimed.lease : null;
        },
        store: () => {
          const config = process.env.AGEND_FLEET_CONFIG_PATH || join(dataDir, "fleet.yaml");
          return agentSecretStore(dataDir, loadFleetConfig(config).instances, instance ?? "");
        } });
    });
}
