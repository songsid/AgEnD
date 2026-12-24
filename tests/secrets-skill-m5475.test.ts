/**
 * M-5475: the secrets skill tells agents how to ask for a secret and use it. Its examples are run through the real
 * parser and schema, and what it quotes must stay shipped text, so a change there fails here instead of leaving it stale.
 */
import { PassThrough } from "node:stream";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentSecretError } from "../src/agent-secrets.js";
import { runAgentSecretCommand } from "../src/agent-secret-cli.js";
import { AGENT_SECRET_EXPECTED_LABEL, AGENT_SECRET_FIELD_LIMIT } from "../src/agent-secret-segments.js";
import { agentSecretMask } from "../src/agent-secret-mask.js";
import { ReplyArgs } from "../src/outbound-schemas.js";
import { SECRET_ASKS_PER_HOUR, SECRET_REQUEST_TTL_MS } from "../src/secret-requests.js";

const read = (path: string) => readFileSync(join(__dirname, "..", path), "utf8");
const file = read("src/general-knowledge/skills/secrets/SKILL.md"), skill = file.replace(/\s+/g, " ");

/** The words of one example command; only the quoting the skill uses. */
const words = (line: string) => [...line.matchAll(/'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2]!);
/** Every store call says "not found": a command that parses ends with 3 before anything runs, a wrong one with 2. */
async function run(args: string[]): Promise<number> {
  const missing = () => { throw new AgentSecretError("not_found"); };
  const store = { list: () => [], get: missing, inspect: missing, split: missing, admitTest: missing, use: missing } as any;
  return runAgentSecretCommand(args, { store: () => store, output: new PassThrough().resume(), errors: new PassThrough().resume() });
}

describe("the secrets skill", () => {
  it("reaches General and workers, and starts with the rule", () => {
    expect(file).toMatch(/^---\nname: secrets\n/); expect(file).toMatch(/\nroles: \[general, worker\]\n/);
    expect(skill).toContain("**Never ask anyone to type a password, API key or token in a chat, a card or a file.**");
  });
  it("its request example is one the reply tool takes", () => {
    const code = /```\n(reply\([\s\S]*?\))\n```/.exec(file)![1]!, reply = vi.fn();
    new Function("reply", code)(reply);
    const args = ReplyArgs.parse(reply.mock.calls[0]![0]);
    expect(args.secret_request).toMatchObject({ name: "cloudflare", for: "Ann@dc#123456789" });
    for (const label of args.secret_request!.expects!) expect(label).toMatch(AGENT_SECRET_EXPECTED_LABEL);
  });
  it("every command it shows is one agend secret takes", async () => {
    const commands = [...file.matchAll(/^agend secret (.+)$/gm), ...file.matchAll(/`agend secret ((?:list|inspect|split|test|get)\b[^`]*)`/g)].map(m => m[1]!);
    expect(commands.length).toBeGreaterThanOrEqual(7);
    for (const command of commands) expect(await run(words(command)), command).toBe(command === "list" ? 0 : 3);
    expect(await run(words("exec --all cloudflare -- true"))).toBe(3);
    expect(await run(words("exec --env cloudflare.api_token -- true"))).toBe(2);                    // the stand-in tells them apart
  });
  it("its numbers are the product's", async () => {
    expect(SECRET_REQUEST_TTL_MS).toBe(15 * 60_000); expect(SECRET_ASKS_PER_HOUR).toBe(5); expect(AGENT_SECRET_FIELD_LIMIT).toBe(12);
    expect(skill).toContain("one open request per person, 15 minutes to answer, 5 requests an hour"); expect(skill).toContain("(up to 12 labels)");
    expect(read("src/agent-secret-store.ts")).toContain("testRuns.length >= 10"); expect(skill).toContain("At most 10 tests an hour");
    const mask = agentSecretMask([{ reference: "name.field", value: "12345678" }, { reference: "name.short", value: "1234567" }]);
    mask.end("a 12345678 b 1234567 c"); expect(Buffer.concat(await mask.toArray()).toString()).toBe("a «name.field» b 1234567 c");
  });
  it("what it quotes is shipped text", () => {
    const fleet = read("src/fleet-manager.ts"), cli = read("src/agent-secret-cli.ts"), locale = read("src/locale.ts");
    const quotes: Array<[string, string]> = [
      ["hasn't answered your last ask yet", fleet], ["at most 5 asks an hour", fleet], ["can't talk to you here", fleet],
      ["can't send a secret from the web", fleet], ["didn't answer your ask", fleet], ["this agent can't keep secrets here", fleet],
      ["This secret is top secret", cli], ["AgEnD is finishing an update", locale]];
    for (const [quote, source] of quotes) { expect(skill, quote).toContain(`"${quote}"`); expect(source, quote).toContain(quote); }
    expect(cli).toContain('unsplit: "Waiting to be split"'); expect(skill).toContain("**Waiting to be split?**");
  });
});
