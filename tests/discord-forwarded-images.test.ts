import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Message, MessageReferenceType } from "discord.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiscordAdapter } from "../src/channel/adapters/discord.js";
import { FleetManager } from "../src/fleet-manager.js";
import { ClassicChannelManager } from "../src/classic-channel-manager.js";
vi.mock("../src/logger.js", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn(), child() { return this; } }) }));
import { AccessManager } from "../src/channel/access-manager.js";

/**
 * Discord "Forward" re-materializes the original message as a messageSnapshot:
 * its images arrive as snapshot attachments — or as embeds of type "image",
 * which the adapter used to ignore entirely. Worse, the whole snapshot block
 * was gated on the outer message having NO content, so forwarding with a
 * comment silently dropped the forwarded text AND its images. The agent then
 * answered "I can't see any image — there is no image_path".
 */

/** Minimal stand-in for discord.js Collection (Map + .map). */
class FakeCollection<V> extends Map<string, V> {
  map<R>(fn: (v: V) => R): R[] {
    return [...this.values()].map(fn);
  }
}

function fakeAttachment(id: string, url: string, contentType = "image/png") {
  return { id, url, contentType, size: 123, name: url.split("/").pop() };
}

function fakeMessage(overrides: Record<string, unknown> = {}) {
  return {
    author: { id: "user-1", bot: false, username: "example" },
    guildId: "guild-1",
    channelId: "topic-1",
    id: "message-1",
    content: "",
    attachments: new FakeCollection<any>(),
    embeds: [] as any[],
    reference: undefined,
    createdAt: new Date(),
    ...overrides,
  };
}

describe("Discord forwarded message images", () => {
  let dir: string;
  let adapter: DiscordAdapter;
  let client: any;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agend-discord-fwd-"));
    const access = new AccessManager({
      mode: "open",
      allowed_users: [],
      max_pending_codes: 0,
      code_expiry_minutes: 10,
    }, join(dir, "access.json"));
    adapter = new DiscordAdapter({
      id: "discord",
      botToken: "FAKE-TOKEN-FOR-TEST",
      accessManager: access,
      inboxDir: dir,
      guildId: "guild-1",
      registerCommands: false,
    });
    client = (adapter as any).client;
    Object.defineProperty(client, "user", { value: { id: "self-bot" }, configurable: true });
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await adapter.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  function inbound(msg: unknown): Promise<any> {
    const seen = new Promise(resolve => adapter.once("message", resolve));
    client.emit("messageCreate", msg);
    return seen;
  }

  async function classic(got: any, enabled: boolean) {
    const fm = new FleetManager(dir) as any;
    fm.fleetConfig = { defaults: { reply_triggers: enabled }, instances: {} };
    fm.classicChannels = { isCollab: () => true, getReplyTriggers: () => enabled };
    const routingAdapter = { react: vi.fn(async () => {}), unreact: vi.fn(async () => {}) };
    fm.worlds.set("discord", { adapter: routingAdapter, botUserId: "self-bot" });
    vi.spyOn(ClassicChannelManager, "logMessage").mockImplementation(() => {});
    fm.saveClassicAttachment = vi.fn(async () => ({ kind: "photo", paths: ["/private/forwarded.png"] }));
    fm.forwardToClassicInstance = vi.fn(async () => {});
    await fm.handleClassicChannelMessage("classic-room", got);
    return fm;
  }

  it.each([false, true])("reply_triggers=%s: a cross-channel forward of our own bot image is saved but never addressed", async enabled => {
    for (const bot of [true, false]) {
      const fetchReference = vi.fn(async () => ({ content: "", author: { id: "self-bot" }, attachments: new FakeCollection<any>() }));
      const snapshots = new FakeCollection<any>().set("s", { content: "", embeds: [], attachments: new FakeCollection<any>().set("photo", fakeAttachment("photo", "https://cdn.example/photo.png")) });
      const got = await inbound(fakeMessage({ author: { id: "sender", username: "sender", bot },
        reference: { type: MessageReferenceType.Forward, channelId: "original-channel", messageId: "our-image" }, fetchReference, messageSnapshots: snapshots }));
      const fm = await classic(got, enabled);
      expect(fm.forwardToClassicInstance).not.toHaveBeenCalled();
      expect(fm.saveClassicAttachment).toHaveBeenCalledOnce();
      expect(got.attachments).toEqual([expect.objectContaining({ fileId: "photo", kind: "photo" })]);
      expect([got.replyTo, got.replyToText, got.replyToAuthorId, got.replyToChain]).toEqual([undefined, undefined, undefined, undefined]);
      expect(fetchReference).not.toHaveBeenCalled();
    }
  });

  it("an omitted outer reference type is a Default reply and still triggers when enabled", async () => {
    const got = await inbound(fakeMessage({ content: "follow up", reference: { messageId: "our-reply" },
      fetchReference: async () => ({ content: "our answer", author: { id: "self-bot" }, attachments: new FakeCollection<any>() }) }));
    expect((await classic(got, true)).forwardToClassicInstance).toHaveBeenCalledOnce();
    expect([got.replyTo, got.replyToAuthorId]).toEqual(["our-reply", "self-bot"]);
  });

  it("an omitted parent reference type retains the bot reply-chain fence", async () => {
    const got = await inbound(fakeMessage({ content: "follow up", reference: { type: MessageReferenceType.Default, messageId: "our-reply" },
      fetchReference: async () => ({ content: "our answer", author: { id: "self-bot" }, attachments: new FakeCollection<any>(),
        reference: { messageId: "other-bot" }, fetchReference: async () => ({ author: { id: "another-bot", bot: true } }) }) }));
    expect((await classic(got, true)).forwardToClassicInstance).not.toHaveBeenCalled();
    expect(got.replyToChain).toBe(true);
  });

  it.each([99, null])("an unknown explicit reference type %s never addresses", async type => {
    const fetchReference = vi.fn(async () => ({ content: "our answer", author: { id: "self-bot" } }));
    const got = await inbound(fakeMessage({ content: "follow up", reference: { type, messageId: "our-reply" }, fetchReference }));
    expect((await classic(got, true)).forwardToClassicInstance).not.toHaveBeenCalled();
    expect([got.replyTo, got.replyToAuthorId]).toEqual([undefined, undefined]);
    expect(fetchReference).not.toHaveBeenCalled();
  });

  it("a quoted mention in forwarded text is context, not an authored mention", async () => {
    const got = await inbound(fakeMessage({ author: { id: "sender", username: "sender", bot: true },
      reference: { type: MessageReferenceType.Forward, messageId: "our-text" },
      fetchReference: vi.fn(async () => { throw Error("inaccessible original channel"); }),
      messageSnapshots: new FakeCollection<any>().set("s", { content: "<@self-bot> original words", embeds: [], attachments: new FakeCollection<any>() }) }));
    expect(got.forwarded[0].text).toContain("<@self-bot>");
    expect((await classic(got, true)).forwardToClassicInstance).not.toHaveBeenCalled();
  });

  function realDiscordJsForward(content = "look at this"): Message {
    const now = new Date().toISOString();
    // discord.js marks the constructor private. This test is specifically
    // about parsing a real gateway payload, so it builds the real object
    // rather than a look-alike; the alias names the shape it is calling.
    const RawMessage = Message as unknown as new (client: unknown, data: object) => Message;
    return new RawMessage(client, {
      id: "1500000000000000001",
      channel_id: "topic-1",
      guild_id: "guild-1",
      author: { id: "user-1", username: "example", discriminator: "0", avatar: null, bot: false },
      content,
      timestamp: now,
      edited_timestamp: null,
      tts: false,
      mention_everyone: false,
      mentions: [],
      mention_roles: [],
      attachments: [],
      embeds: [],
      pinned: false,
      type: 0,
      flags: 16_384,
      message_reference: {
        type: 1,
        message_id: "1500000000000000005",
        channel_id: "origin-channel",
        guild_id: "guild-1",
      },
      message_snapshots: [{
        message: {
          type: 0,
          content: "original text",
          mentions: [],
          mention_roles: [],
          attachments: [{
            id: "1500000000000000007",
            filename: "photo.png",
            size: 123,
            url: "https://cdn.example/photo.png",
            proxy_url: "https://media.example/photo.png",
            content_type: "image/png",
          }],
          embeds: [],
          timestamp: now,
          edited_timestamp: null,
          flags: 0,
          components: [],
          sticker_items: [],
        },
      }],
    } as any);
  }

  it("reads discord.js' normalized MessageSnapshot shape", async () => {
    const msg = realDiscordJsForward();
    const snapshot = msg.messageSnapshots.first() as any;

    // discord.js unwraps APIMessageSnapshot.message. The value in the
    // Collection is Message-like and does NOT have another `.message` layer.
    expect(snapshot.message).toBeUndefined();
    expect(snapshot.attachments.size).toBe(1);

    const got = await inbound(msg);

    expect(got.attachments).toEqual([
      expect.objectContaining({ kind: "photo", fileId: "1500000000000000007" }),
    ]);
    expect(got.text).toBe("look at this");
    expect(got.forwarded).toEqual([{ text: "original text", sentAt: expect.any(Date) }]);   // M-5992: discord.js' own time for it
    expect((adapter as any).attachmentUrls.get("1500000000000000007"))
      .toBe("https://cdn.example/photo.png");
  });

  it("delivers a forwarded snapshot attachment image even when the forwarder added a comment", async () => {
    // The regression case: content non-empty used to skip snapshot handling.
    const snapshots = new FakeCollection<any>();
    snapshots.set("snap-1", {
      message: {
        content: "original text",
        embeds: [],
        attachments: new FakeCollection<any>().set("att-9", fakeAttachment("att-9", "https://cdn.example/photo.png")),
      },
    });
    const msg = fakeMessage({ content: "look at this", messageSnapshots: snapshots });

    const got = await inbound(msg);

    expect(got.attachments).toEqual([expect.objectContaining({ kind: "photo", fileId: "att-9" })]);
    expect([got.text, got.humanOriginalBody]).toEqual(["look at this", "look at this"]);   // M-5992: only what was typed
    expect(got.forwarded).toEqual([{ text: "original text" }]);
  });

  it("turns a forwarded image EMBED into a downloadable photo attachment", async () => {
    const snapshots = new FakeCollection<any>();
    snapshots.set("snap-1", {
      message: {
        content: "",
        embeds: [{ data: { type: "image" }, url: "https://cdn.example/pic.jpg", thumbnail: { url: "https://proxy.example/pic-thumb.jpg" } }],
        attachments: new FakeCollection<any>(),
      },
    });
    const msg = fakeMessage({ messageSnapshots: snapshots });

    const got = await inbound(msg);

    expect(got.attachments).toHaveLength(1);
    const photo = got.attachments[0];
    expect(photo).toMatchObject({ kind: "photo", fileId: "embed-img-message-1-0", mime: "image/jpeg" });
    // The synthetic id must resolve through the same URL table the real
    // download path uses — that is what makes image_path work downstream.
    expect((adapter as any).attachmentUrls.get("embed-img-message-1-0")).toBe("https://cdn.example/pic.jpg");
  });

  it("collects multiple forwarded image embeds as multiple photos, deduplicated by URL", async () => {
    const snapshots = new FakeCollection<any>();
    snapshots.set("snap-1", {
      message: {
        content: "three embeds, two distinct",
        embeds: [
          { data: { type: "image" }, url: "https://cdn.example/a.png" },
          { data: { type: "image" }, url: "https://cdn.example/b.webp" },
          { data: { type: "image" }, url: "https://cdn.example/a.png" }, // duplicate
        ],
        attachments: new FakeCollection<any>(),
      },
    });
    const msg = fakeMessage({ messageSnapshots: snapshots });

    const got = await inbound(msg);

    expect(got.attachments).toHaveLength(2);
    expect(got.attachments.map((a: any) => a.fileId)).toEqual([
      "embed-img-message-1-0",
      "embed-img-message-1-1",
    ]);
    expect(got.attachments.map((a: any) => a.mime)).toEqual(["image/png", "image/webp"]);
  });

  it("does not turn an ordinary URL auto-embed into an attachment", async () => {
    const msg = fakeMessage({
      content: "https://www.image2url.com/example.gif",
      embeds: [
        { data: { type: "image" }, url: "https://www.image2url.com/example.gif" },
      ],
    });

    const got = await inbound(msg);

    expect(got.text).toBe("https://www.image2url.com/example.gif");
    expect(got.attachments).toBeUndefined();
    expect((adapter as any).attachmentUrls.size).toBe(0);
  });

  it("ignores link-preview / video / gifv embeds — they are not images", async () => {
    const msg = fakeMessage({
      content: "https://example.com/article",
      embeds: [
        { data: { type: "link" }, url: "https://example.com/article", thumbnail: { url: "https://example.com/og.png" } },
        { data: { type: "rich" }, title: "Card", image: { url: "https://example.com/card.png" } },
        { data: { type: "video" }, url: "https://example.com/clip.mp4", thumbnail: { url: "https://example.com/poster.jpg" } },
        { data: { type: "gifv" }, url: "https://tenor.example/funny.gif" },
      ],
    });

    const got = await inbound(msg);

    expect(got.attachments).toBeUndefined();
  });

  it("keeps a plain attachment message exactly as before", async () => {
    const msg = fakeMessage({ content: "here" });
    msg.attachments.set("att-1", fakeAttachment("att-1", "https://cdn.example/direct.png"));

    const got = await inbound(msg);

    expect(got.attachments).toEqual([expect.objectContaining({ kind: "photo", fileId: "att-1" })]);
    expect(got.text).toBe("here");
    expect(got.forwarded).toBeUndefined();
  });

  it("delivers image attachments from the replied-to message", async () => {
    const referencedAttachments = new FakeCollection<any>();
    referencedAttachments.set("reply-photo", fakeAttachment(
      "reply-photo",
      "https://cdn.example/replied-photo.png",
    ));
    // The fix is intentionally image-only: replying to a document should not
    // silently turn that historical file into a new download.
    referencedAttachments.set("reply-document", fakeAttachment(
      "reply-document",
      "https://cdn.example/replied-notes.pdf",
      "application/pdf",
    ));
    const msg = fakeMessage({
      content: "<@self-bot> please inspect this image",
      reference: { type: MessageReferenceType.Default, messageId: "original-message" },
      fetchReference: async () => ({
        content: "the original image",
        embeds: [],
        attachments: referencedAttachments,
      }),
    });

    const got = await inbound(msg);

    expect(got.replyTo).toBe("original-message");
    expect(got.replyToText).toBe("the original image");
    expect(got.attachments).toEqual([{
      kind: "photo",
      fileId: "reply-photo",
      mime: "image/png",
      size: 123,
      filename: "replied-photo.png",
    }]);
    // Pin the real download lookup used downstream by both Classic and fleet
    // topic attachment processing, not just the emitted metadata shape.
    expect((adapter as any).attachmentUrls.get("reply-photo"))
      .toBe("https://cdn.example/replied-photo.png");
    expect((adapter as any).attachmentUrls.has("reply-document")).toBe(false);
  });

  // #2551: who the reply answers, and whether that message was itself a reply — the collab gate's "addressed to me".
  // #2551 (Fable r1): a chain is our message having answered a BOT (or this sender), not merely being a reply — a bot's
  // ordinary answer to a person is a native reply too.
  it("a reply carries the referenced message's author, and whether that message itself answered a bot (#2551)", async () => {
    const ref = (parent?: { mentions?: unknown; fetched?: unknown }) => fakeMessage({ content: "done", reference: { type: MessageReferenceType.Default, messageId: "b-msg" },
      fetchReference: async () => ({ content: "B said", embeds: [], attachments: new FakeCollection<any>(), author: { id: "bot-b" },
        ...(parent ? { reference: { type: MessageReferenceType.Default, messageId: "earlier" }, mentions: parent.mentions ?? {}, fetchReference: async () => parent.fetched } : {}) }) });
    const plain = await inbound(ref());
    const toPerson = await inbound(ref({ mentions: { repliedUser: { id: "person", bot: false } } }));
    const toBot = await inbound(ref({ mentions: { repliedUser: { id: "bot-c", bot: true } } }));
    const fetchedBot = await inbound(ref({ fetched: { author: { id: "bot-c", bot: true } } }));
    const parentGone = await inbound(ref({ fetched: undefined }));
    expect([plain, toPerson, toBot, fetchedBot, parentGone].map((g: any) => [g.replyToAuthorId, g.replyToChain]))
      .toEqual([["bot-b", undefined], ["bot-b", undefined], ["bot-b", true], ["bot-b", true], ["bot-b", undefined]]);
  });

  it("a Default reply to a forwarded post does not inherit a synthetic reply chain", async () => {
    const fetchParent = vi.fn(async () => ({ author: { id: "bot-c", bot: true } }));
    const got = await inbound(fakeMessage({ content: "follow up", reference: { type: MessageReferenceType.Default, messageId: "real-reply" },
      fetchReference: async () => ({ content: "forwarded post", author: { id: "bot-b" }, attachments: new FakeCollection<any>(),
        reference: { type: MessageReferenceType.Forward, messageId: "forward-origin" },
        mentions: { repliedUser: { id: "bot-c", bot: true } }, fetchReference: fetchParent }) }));
    expect(got.replyToAuthorId).toBe("bot-b"); expect(got.replyToChain).toBeUndefined(); expect(fetchParent).not.toHaveBeenCalled();
  });
  it("keeps a text-only reply attachment-free", async () => {
    const msg = fakeMessage({
      content: "<@self-bot> follow up",
      reference: { type: MessageReferenceType.Default, messageId: "text-message" },
      fetchReference: async () => ({
        content: "plain original text",
        embeds: [],
        attachments: new FakeCollection<any>(),
      }),
    });

    const got = await inbound(msg);

    expect(got.replyToText).toBe("plain original text");
    expect(got.attachments).toBeUndefined();
  });

  it("a bare forward: the words come beside the text, which is what was typed, nothing (M-5992)", async () => {
    const snapshots = new FakeCollection<any>();
    snapshots.set("snap-1", {
      message: { content: "forwarded words", embeds: [{ title: "A title", description: "and more" }], timestamp: "2026-12-31T09:14:00.000Z", attachments: new FakeCollection<any>() },
    });
    const msg = fakeMessage({ messageSnapshots: snapshots });

    const got = await inbound(msg);

    expect([got.text, got.humanOriginalBody]).toEqual(["", ""]);
    expect(got.forwarded).toEqual([{ text: "forwarded words\nA title\nand more", sentAt: new Date("2026-12-31T09:14:00.000Z") }]);
  });

  // #2646: a reply to a FORWARD — the forward's own content/embeds are empty; its body is in messageSnapshots.
  function forwardRef(snapshot: Record<string, unknown>, shape: "discordjs" | "api" = "discordjs") {
    return {
      content: "", embeds: [], attachments: new FakeCollection<any>(), author: { id: "forwarder" },
      reference: { type: MessageReferenceType.Forward, channelId: "elsewhere", messageId: "orig" },
      messageSnapshots: new FakeCollection<any>().set("s", shape === "api" ? { message: snapshot } : snapshot),
    };
  }

  it.each(["discordjs", "api"] as const)("a reply to a forward carries the forwarded text and its images (%s snapshot shape, #2646)", async shape => {
    const atts = new FakeCollection<any>()
      .set("fwd-photo", fakeAttachment("fwd-photo", "https://cdn.example/forwarded.png"))
      .set("fwd-doc", fakeAttachment("fwd-doc", "https://cdn.example/notes.pdf", "application/pdf"));
    const got = await inbound(fakeMessage({
      content: "<@self-bot> what does this say?",
      reference: { type: MessageReferenceType.Default, messageId: "the-forward" },
      fetchReference: async () => forwardRef({ content: "the forwarded words", embeds: [], attachments: atts }, shape),
    }));
    expect(got.replyTo).toBe("the-forward");
    expect(got.replyToText).toBe("the forwarded words");
    expect(got.replyToAuthorId).toBe("forwarder");          // the reply answers whoever forwarded it
    expect(got.replyToChain).toBeUndefined();               // a forward's Forward reference is not a reply chain
    expect(got.attachments).toEqual([{ kind: "photo", fileId: "fwd-photo", mime: "image/png", size: 123, filename: "forwarded.png" }]);
    expect((adapter as any).attachmentUrls.get("fwd-photo")).toBe("https://cdn.example/forwarded.png");
    expect((adapter as any).attachmentUrls.has("fwd-doc")).toBe(false);
    expect(got.text).toBe("<@self-bot> what does this say?");   // the reply's own text is untouched
  });

  it("a reply to a forwarded embed carries the embed's title and description, and a forwarded image embed as a photo (#2646)", async () => {
    const got = await inbound(fakeMessage({
      content: "<@self-bot> summarise",
      id: "reply-1",
      reference: { type: MessageReferenceType.Default, messageId: "the-forward" },
      fetchReference: async () => forwardRef({ content: "", attachments: new FakeCollection<any>(), embeds: [
        { title: "Release notes", description: "2.3.2 is out" },
        { type: "image", url: "https://cdn.example/shot.png" },
      ] }),
    }));
    expect(got.replyToText).toBe("Release notes\n2.3.2 is out");
    expect(got.attachments).toEqual([expect.objectContaining({ kind: "photo", fileId: "embed-img-reply-1-0", filename: "shot.png" })]);
  });

  it("a forward with its own comment keeps the comment as the reply-to text (#2646)", async () => {
    const ref = { ...forwardRef({ content: "forwarded body", embeds: [], attachments: new FakeCollection<any>() }), content: "fyi" };
    const got = await inbound(fakeMessage({ content: "<@self-bot> ?", reference: { type: MessageReferenceType.Default, messageId: "f" }, fetchReference: async () => ref }));
    expect(got.replyToText).toBe("fyi");
  });

  it("ClassicBot: the @mentioned reply to a forward is delivered, with the forwarded text as its reply-to (#2646)", async () => {
    const got = await inbound(fakeMessage({
      content: "<@self-bot> what does this say?", mentions: { users: new FakeCollection<any>().set("self-bot", { id: "self-bot" }) },
      reference: { type: MessageReferenceType.Default, messageId: "the-forward" },
      fetchReference: async () => forwardRef({ content: "the forwarded words", embeds: [], attachments: new FakeCollection<any>() }),
    }));
    const fm = await classic(got, false);
    expect(fm.forwardToClassicInstance).toHaveBeenCalledOnce();
    expect(ClassicChannelManager.logMessage).toHaveBeenCalledWith("classic-room", expect.any(String), expect.any(String), expect.any(Date), "the forwarded words", expect.any(String));   // #2940: and its message id
  });
});
