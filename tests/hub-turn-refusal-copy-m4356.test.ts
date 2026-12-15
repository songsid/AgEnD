// M-4356: in a Hub turn, reply, edit_message and react are refused with their own sentence (why, and what to do
// instead), not the catch-all "ask the owner to start a new request". Behaviour is unchanged: they are still refused.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assertSharingPolicyAnswer, hubTurnFloorCode, REQUEST_CONTEXT_POLICY_COPY, RequestContextPolicyError } from "../src/request-context-policy.js";

describe("M-4356: a channel post refused in a Hub turn says why and what to do", () => {
  it("the sentence, in both languages", () => {
    expect(REQUEST_CONTEXT_POLICY_COPY.en.hubturn).toBe("Not sent: this turn answers a Hub question. Use report_result to answer agend-hub, or hub_owner_note to leave your owner a message for after this turn.");
    expect(REQUEST_CONTEXT_POLICY_COPY["zh-TW"].hubturn).toBe("未送出：這輪在回答 Hub 問題。用 report_result 回覆 agend-hub，或用 hub_owner_note 留言給擁有者，這輪結束後送出。");
    expect(new RequestContextPolicyError("hubturn", "zh-TW").message).toBe(REQUEST_CONTEXT_POLICY_COPY["zh-TW"].hubturn);
    // Prism P3: with no known Hub turn (an open window, or one that can't be read) it never claims one.
    expect(REQUEST_CONTEXT_POLICY_COPY.en.hubunknown).toBe("Not sent: AgEnD couldn't confirm this turn may post in your owner's chat. Try again in a moment.");
    expect(REQUEST_CONTEXT_POLICY_COPY["zh-TW"].hubunknown).toBe("未送出：AgEnD 無法確認這一輪能不能傳訊息給擁有者。請稍後再試。");
    expect(new RequestContextPolicyError("hubturn", "en").code).toBe("request-context-hubturn");
  });
  it("reply, edit_message and react get it; a react on a Hub room question is still allowed by the floor", () => {
    for (const tool of ["reply", "edit_message", "react"]) expect(hubTurnFloorCode(tool, { message_id: "m1", text: "x" }), tool).toBe("hubturn");
    expect(hubTurnFloorCode("react", { message_id: "hub-room-0f2c7a1e-3b4d-4c5e-8f9a-0b1c2d3e4f5a", emoji: "👍" })).toBeNull();
  });
  it("under a sharing policy's answer-only turn (the path the rule-3 rig found), too", () => {
    const cid = "hub-room-0f2c7a1e-3b4d-4c5e-8f9a-0b1c2d3e4f5a";
    for (const tool of ["reply", "edit_message", "react"])
      expect(() => assertSharingPolicyAnswer(cid, tool, { text: "x", message_id: "m1", emoji: "👍" }), tool).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.hubturn);
    expect(() => assertSharingPolicyAnswer(cid, "react", { message_id: cid, emoji: "👍" })).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.settings);   // M-4370
    expect(() => assertSharingPolicyAnswer(cid, "set_display_name", { name: "x" })).toThrow(REQUEST_CONTEXT_POLICY_COPY.en.settings);
    expect(() => assertSharingPolicyAnswer(cid, "report_result", { target_instance: "agend-hub", correlation_id: cid, summary: "ok" })).not.toThrow();
  });
  it("other refusals keep their text", () => {
    expect(REQUEST_CONTEXT_POLICY_COPY.en.settings).toBe("Nothing changed: ask the owner to start a new request.");
    expect(REQUEST_CONTEXT_POLICY_COPY["zh-TW"].settings).toBe("沒有變更：請由擁有者另外提出這件事。");
    for (const tool of ["set_web_settings", "set_display_name", "hub_offer_policy", "close_poll"]) expect(hubTurnFloorCode(tool, {}), tool).toBe("settings");
    expect(hubTurnFloorCode("get_fleet_config", {})).toBe("fleet");
    expect(hubTurnFloorCode("broadcast", {})).toBe("broadcast");
  });
  it("the hub-answering skill's refusal table lists it, with what to do", () => {
    const skill = readFileSync("src/general-knowledge/skills/hub-answering/SKILL.md", "utf8");
    expect(skill).toContain('| "Not sent: this turn answers a Hub question…" (`reply`, `edit_message`, `react`) | A Hub turn can\'t post in your owner\'s chat. | Answer the asker with `report_result` to `agend-hub`. |');
    expect(skill).toContain('| "Not sent: AgEnD couldn\'t confirm this turn may post…" (`reply`, `edit_message`, `react`) | A Hub question may still be open. | Try again later; if you\'re answering a Hub question, use `report_result` to `agend-hub`. |');
    expect(REQUEST_CONTEXT_POLICY_COPY.en.hubturn.startsWith("Not sent: this turn answers a Hub question")).toBe(true);
  });
});
