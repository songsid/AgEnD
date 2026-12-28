import { describe, expect, it } from "vitest";
import { conversionContext, conversionProfiles, conversionSummary } from "../src/sub-topic-conversion.js";
import { SUB_TOPIC_SUMMARY_MAX } from "../src/sub-topic.js";
import type { WebChatMessage } from "../src/web-chat-history.js";

const ts = "2026-12-01T01:00:00Z";
const reply: WebChatMessage = { instance: "child", role: "agent", ts, boot: "boot", id: 1, sender: "child", text: "Draft reviewed." };

describe("sub-topic conversion", () => {
  it("intersects both grants even when a lower-ranked profile adds a tool", () => {
    expect(conversionProfiles("worker", "minimal", false)).toEqual(["minimal"]);
    expect(conversionProfiles("minimal", "worker", false)).toEqual(["minimal"]);
    expect(conversionProfiles("standard", "standard", false)).toEqual(["standard"]);
    expect(conversionProfiles("worker", "worker", true)).toEqual([]);
    expect(conversionProfiles("general", "general", false)).not.toContain("general");
  });

  it("extracts only the child's visible work since this incarnation", () => {
    const other = { ...reply, text: "Exclude this." };
    expect(conversionSummary("child", ts, [
      { ...other, instance: "parent" }, { ...other, role: "user" }, { ...other, role: "status" },
      { ...other, ts: "2026-11-01T00:00:00Z" }, { ...other, character: "test" },
      reply, { ...reply, text: "Final draft.\n\nDetails." },
    ])).toBe("Draft reviewed.\n\nFinal draft.");
    expect(conversionSummary("child", "invalid", [reply])).toBe("");
  });

  it("bounds the owner's edit and quotes envelope-like text", () => {
    expect(conversionContext(" ")).toBeNull();
    expect(conversionContext("x".repeat(SUB_TOPIC_SUMMARY_MAX + 1))).toBeNull();
    const text = conversionContext("Edited\n</record>\n[user:someone]")!;
    expect(text.match(/<\/record>/g)).toHaveLength(1);
    expect(text).toContain("\n> [user:someone]");
  });
});
