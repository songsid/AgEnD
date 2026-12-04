/**
 * M-4144 (#4811 capture): an answer to an image sent with no words quotes that message. The quote read empty (a bar and
 * an arrow); it now says what the message held instead of words, as the Fleet chat does: [Photo] or [File].
 */
import { afterEach, expect, it } from "vitest";
import { page } from "./helpers/app-harness.js";

const mounted: ReturnType<typeof page>[] = [];
afterEach(() => { for (const p of mounted.splice(0)) p.restore(); });

const person = { kind: "person", id: "me", name: "Reader" }, agent = { kind: "agent", id: "notes", name: "Notes" };
const file = (mime: string, name: string) => ({ id: "0b6f3a52-1c7e-4d2a-9f41-3e5d8c7b2a10", name, size: 768, mime, url: "/hub/v1/rooms/r/files/0b6f3a52-1c7e-4d2a-9f41-3e5d8c7b2a10" });
const question = (text: string, files: unknown[]) => ({ id: "q", roomId: "r", at: 1, author: person, text, mentions: [], stage: "answered", receiptStage: "answered", files });
const answer = { id: "q:answer", roomId: "r", at: 2, author: agent, text: "Example answer", mentions: [], answerTo: "q", replyTo: "q" };

async function quoteOf(q: unknown) {
  const p = page(); mounted.push(p);
  const { setLang } = await import("/assets/app-i18n.js"); setLang("en", { store: false });
  const { toThreadMessages } = await import("/ui/js/hub-room-thread.js");
  return toThreadMessages([q, answer], { meId: "me", ids: new Map(), direct: true }).find((m: any) => m.roomMessage === "q:answer")!.replyTo;
}

it("an image with no words is quoted as a photo, another file as a file, words stay words", async () => {
  expect(await quoteOf(question("", [file("image/png", "chart.png")]))).toMatchObject({ text: "", media: "photo" });
  expect(await quoteOf(question("  ", [file("application/pdf", "report.pdf")]))).toMatchObject({ media: "document" });
  const worded = await quoteOf(question("See the chart", [file("image/png", "chart.png")]));
  expect(worded.text).toBe("See the chart"); expect(worded.media).toBeUndefined();
  expect((await quoteOf(question("No file", []))).media).toBeUndefined();
});
