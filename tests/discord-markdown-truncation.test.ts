import { describe, expect, it, vi } from "vitest";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";

const FENCED_MESSAGE = `before\n\`\`\`ts\n${"const value = 1;\n".repeat(180)}\`\`\`\nafter`;

function makeAdapter() {
  const edit = vi.fn().mockResolvedValue(undefined);
  const adapter = Object.create(DiscordAdapter.prototype) as DiscordAdapter;
  (adapter as any)._fetchTextChannel = vi.fn(async () => ({
    messages: { fetch: vi.fn(async () => ({ edit })) },
  }));
  return { adapter, edit };
}

describe("Discord markdown-safe truncation wiring", () => {
  it("editMessage closes a fence before applying Discord's 2000-char cap", async () => {
    const { adapter, edit } = makeAdapter();
    await adapter.editMessage("chat", "2".repeat(17), FENCED_MESSAGE);

    const output = edit.mock.calls[0][0] as string;
    expect(output.length).toBeLessThanOrEqual(2000);
    expect(output).toMatch(/\n```$/);
  });

  it("editMessageRemoveButtons keeps fenced content balanced", async () => {
    const { adapter, edit } = makeAdapter();
    await adapter.editMessageRemoveButtons("chat", "message", FENCED_MESSAGE);

    const output = edit.mock.calls[0][0].content as string;
    expect(output.length).toBeLessThanOrEqual(2000);
    expect(output).toMatch(/\n```$/);
    expect(edit.mock.calls[0][0].components).toEqual([]);
  });

  it("editAlert keeps a long fenced alert renderable", async () => {
    const { adapter, edit } = makeAdapter();
    await adapter.editAlert("chat", "message", { type: "cancel", instanceName: "demo", message: FENCED_MESSAGE });

    const output = edit.mock.calls[0][0].content as string;
    expect(output.length).toBeLessThanOrEqual(2000);
    expect(output).toMatch(/\n```$/);
  });
});
