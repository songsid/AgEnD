/**
 * M-4144 (#4811 capture): an answer to an image sent with no words quotes that message. The quote read empty (a bar and
 * an arrow); it now says what the message held instead of words, as the Fleet chat does: [Photo] or [File]. A caption of
 * spaces alone counts as no words (Prism, #4811: the spaces were passed on and the label was skipped).
 */
import { afterEach, beforeAll, expect, it } from "vitest";
import { page, settle } from "./helpers/app-harness.js";
import { installDom } from "./helpers/mini-dom.js";

let chatThread: any, i18n: any;
beforeAll(async () => {
  // @ts-expect-error — a JS module of the app, with no types
  await import("../src/ui/chat-render.js");
  const base = installDom({ storage: { agend_tour_done: "1" } });
  chatThread = await import("/ui/js/chat-thread.js"); await import("/ui/js/chat-strings.js"); i18n = await import("/assets/app-i18n.js");
  base.restore();
});
afterEach(() => { i18n.setLang("en", { store: false }); });

const person = { kind: "person", id: "me", name: "Reader" }, agent = { kind: "agent", id: "notes", name: "Notes" };
const file = (mime: string, name: string) => ({ id: "0b6f3a52-1c7e-4d2a-9f41-3e5d8c7b2a10", name, size: 768, mime, url: "/hub/v1/rooms/r/files/0b6f3a52-1c7e-4d2a-9f41-3e5d8c7b2a10" });
const question = (text: string, files: unknown[]) => ({ id: "q", roomId: "r", at: 1, author: person, text, mentions: [], stage: "answered", receiptStage: "answered", files });
// Something of mine in between: an answer right under its question has no quote (M-5893).
const between = { id: "p", roomId: "r", at: 1.5, author: person, text: "And one more thing", mentions: [], stage: "answered", receiptStage: "answered" };
const answer = { id: "q:answer", roomId: "r", at: 2, author: agent, text: "Example answer", mentions: [], answerTo: "q", replyTo: "q" };

/** The answer's quote, as projected and as the thread draws it. */
async function quoteOf(q: unknown, lang = "en") {
  const pg = page({ storage: { agend_tour_done: "1" } });
  try {
  i18n.setLang(lang, { store: false });
  const { toThreadMessages } = await import("/ui/js/hub-room-thread.js");
  const msgs = toThreadMessages([q, between, answer], { meId: "me", ids: new Map(), direct: true });
  const doc = pg.document as any, scroller = doc.createElement("div"), list = doc.createElement("div");
  scroller.append(list); doc.body.append(scroller);
  const th = chatThread.createThread(list, scroller, { t: (k: string) => i18n.t(k), tf: (k: string, ...a: unknown[]) => i18n.t(k, ...a), isUser: (x: any) => x.role === "user",
    onJump() {}, onEmpty() {}, setPreviewOptIn() {}, copyText: async () => true, download() {}, toggleWrap() {} });
  th.render(msgs); await settle();
  const label = list.querySelector(".msg.agent .msg-quote .quote-text")?.textContent ?? list.querySelector(".msg.agent .msg-quote")?.textContent;
  return { projected: msgs.find((m: any) => m.roomMessage === "q:answer")!.replyTo, label: String(label ?? "").trim() };
  } finally { pg.restore(); }
}

it.each([["en", "[Photo]", "[File]"], ["zh-TW", "[圖片]", "[檔案]"]])("%s: an image or a file with no words is quoted by its kind; words stay words", async (lang, photo, doc) => {
  const img = await quoteOf(question("", [file("image/png", "chart.png")]), lang);
  expect(img.projected).toMatchObject({ text: "", media: "photo" }); expect(img.label).toContain(photo);
  const spaces = await quoteOf(question("   ", [file("image/png", "chart.png")]), lang);
  expect(spaces.projected).toMatchObject({ text: "", media: "photo" }); expect(spaces.label).toContain(photo);   // Prism: spaces are no words
  const pdf = await quoteOf(question(" ", [file("application/pdf", "report.pdf")]), lang);
  expect(pdf.projected).toMatchObject({ text: "", media: "document" }); expect(pdf.label).toContain(doc);
  const worded = await quoteOf(question("See the chart", [file("image/png", "chart.png")]), lang);
  expect(worded.projected.text).toBe("See the chart"); expect(worded.projected.media).toBeUndefined(); expect(worded.label).toContain("See the chart");
  expect((await quoteOf(question("No file", []), lang)).projected.media).toBeUndefined();
});
