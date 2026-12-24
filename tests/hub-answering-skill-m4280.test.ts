/**
 * M-4280: the hub-answering skill quotes what an agent and its owner actually see. Each quote must stay a substring of
 * the shipped text, so a renamed refusal or label fails here instead of leaving the skill stale.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(__dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const skillFile = read("src/general-knowledge/skills/hub-answering/SKILL.md");
const skill = skillFile.replace(/\s+/g, " ");   // wrapped lines read as one
const target = read("src/hub-report-target.ts");
const representative = read("src/hub/representative.ts");
const locale = read("src/locale.ts");
const chat = read("src/ui/hub-chat-strings.js");
const schemas = read("src/outbound-schemas.ts");
const route = read("src/hub-reply-route.ts");

describe("hub-answering skill (M-4280)", () => {
  it("names itself and reaches general and worker agents", () => {
    expect(skillFile).toMatch(/^---\nname: hub-answering\n/);
    expect(skillFile).toMatch(/\nroles: \[general, worker\]\n/);
  });

  it("every refusal it quotes is shipped text", () => {
    const quotes: Array<[string, string]> = [
      ["this Hub question already has its answer", target],
      ["your answer to this Hub question is already being sent", target],
      ["your turn ended without an answer, so this Hub question was closed", target],
      ["this Hub question is on hold in this Fleet", target],
      ["this correlation_id is not a live Hub question for you", target],
      ["this reply must stay in its original Hub conversation", representative],
      ["Report again with the same correlation_id", representative],
      ["this Hub can't send buttons yet", representative],
      ["Not delivered to the Hub asker: the question is no longer open", representative],
      ["Sent to the Hub, but its acknowledgement is uncertain", representative],
      ["You have not replied to this Hub question", route],
      ["A question from the Hub", representative],
    ];
    for (const [quote, source] of quotes) {
      expect(skill, quote).toContain(quote);
      expect(source, quote).toContain(quote);
    }
  });

  it("the answer limit, the owner's Needs-you label and the asker's line match the product", () => {
    expect(representative).toContain("export const HUB_ANSWER_MAX = 128 * 1024;");
    expect(skill).toContain(`"the answer must be 1 to ${128 * 1024} bytes of plain text"`);
    const held = /"needs\.reason\.hub_execution_hold": "([^"]+)"/.exec(locale)?.[1];
    expect(held).toBeTruthy();
    expect(skill).toContain(`"${held}"`);
    const noReply = /finishedNoReply:"\{0\} ([^"]+)"/.exec(chat)?.[1];
    expect(noReply).toBeTruthy();
    expect(skill).toContain(`"{you} ${noReply}"`);
  });

  it("the files limits and hub_room_post's receipt_id rule are the schema's", () => {
    expect(schemas).toMatch(/at most 10; 20 MB each, 50 MB in all/);
    expect(skill).toContain("at most 10, 20 MB each, 50 MB in all");
    expect(schemas).toMatch(/receipt_id[\s\S]{0,200}Group posts for your Fleet admin/);
    expect(skill).toContain("A one-to-one post takes no `receipt_id`");
  });

  it("the hub-share-agents and hub-sharing-policy skills point to it", () => {
    expect(read("src/general-knowledge/skills/hub-share-agents/SKILL.md")).toContain("load the hub-answering skill");
    expect(read("src/general-knowledge/skills/hub-sharing-policy/SKILL.md")).toContain("load the hub-answering skill");
  });
});
