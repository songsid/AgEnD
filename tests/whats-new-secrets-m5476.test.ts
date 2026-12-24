/**
 * M-5476: a resumed Claude Code agent keeps the tool definitions saved in its conversation, so only this notice tells it
 * of reply's secret_request. ISO Flow Analyst went from 2.4.4 to 2.4.5 without a message in between: the 2.4.4 entry was
 * recorded as known and never shown.
 */
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { AGENT_WHATS_NEW, planWhatsNew, type WhatsNewAudience } from "../src/agent-whats-new.js";
import { ReplyArgs } from "../src/outbound-schemas.js";

const ID = "2.5-secrets-skill", OLD = "2.4-reply-secret-request", V = "2.5.0-beta.11";
const entry = AGENT_WHATS_NEW.find(e => e.id === ID)!;
const known = AGENT_WHATS_NEW.filter(e => e.id !== ID).map(e => e.id);
const plan = (announced: string[], version = V, roles: WhatsNewAudience[] = ["worker"], tools = ["reply"]) =>
  planWhatsNew({ record: { announced, version: "2.4.5-beta.2" }, fresh: false, version, roles, tools: new Set(tools) });
const told = (p: ReturnType<typeof plan>) => !!p && "notice" in p && p.notice.includes(entry.text);

it("an agent whose record says the 2.4.4 entry is known is told on 2.5.0, once", () => {
  expect(known).toContain(OLD);
  expect(told(plan(known))).toBe(true);
  expect(told(plan(known, "2.5.0"))).toBe(true);                     // also when it skips the betas
  expect(plan([...known, ID])).toBeNull();
  expect(plan(known, "2.5.0-beta.10")).toBeNull();                   // published without it
});
it("goes to General and workers with reply: those who have the secrets skill", () => {
  expect(told(plan(known, V, ["general"]))).toBe(true); expect(told(plan(known, V, ["worker", "coordinator"]))).toBe(true);
  expect(plan(known, V, ["classic"])).toEqual({ silent: [ID], version: V }); expect(plan(known, V, ["worker"], ["task"])).toEqual({ silent: [ID], version: V });
  const roles = /^roles: \[(.+)\]$/m.exec(readFileSync("src/general-knowledge/skills/secrets/SKILL.md", "utf8"))![1]!.split(", ");
  expect([...entry.audience!].sort()).toEqual([...roles].sort());
});
it("the parameter it names is one reply takes", () => {
  expect(entry.text).toContain("`secret_request: { name, for }`");
  expect(ReplyArgs.safeParse({ text: "The token, please.", secret_request: { name: "cloudflare", for: "Ann@dc#1" } }).success).toBe(true);
  expect(entry.text.length).toBeLessThan(500);
});
