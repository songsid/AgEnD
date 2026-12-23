import type Database from "better-sqlite3";
import { z } from "zod";
import { htmlFences, htmlTitle, PAGE_SHARE_LIMITS } from "../page-share.js";
import { shownFileName } from "./attachments/limits.js";
import type { HubHttpDeps } from "./http/deps.js";
import { HubProtocolError, uuid } from "./validation.js";

export const previewPageSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fence"), index: z.number().int().min(0).max(1000) }),
  z.strictObject({ kind: z.literal("file"), id: uuid }),
]);
export type PreviewPage = z.infer<typeof previewPageSchema>;

export function previewSharePage(
  db: Database.Database, deps: Pick<HubHttpDeps, "attachments" | "content">, room: string, answer: string, ref: string,
  payload: "answer" | "question", page: PreviewPage,
): { html: string; title: string; attachment?: string } {
  if (page.kind === "fence") {
    const fence = htmlFences(deps.content.get(ref)?.[payload] ?? "")[page.index];
    if (!fence?.terminated) throw new HubProtocolError("not-found");
    return { html: fence.code, title: htmlTitle(fence.code) };
  }
  const store = deps.attachments, row = store?.row(db, page.id);
  if (!store || !row || row.room_id !== room || row.message_id !== answer || row.state !== "bound" ||
      row.direction !== "answer" || !(/\.html?$/i.test(row.name) || row.mime === "text/html") || row.size > PAGE_SHARE_LIMITS.maxBytes)
    throw new HubProtocolError("not-found");
  try { return { html: new TextDecoder("utf-8", { fatal: true }).decode(store.read(db, row.sha256)), title: shownFileName(row.name), attachment: row.id }; }
  catch { throw new HubProtocolError("not-found"); }
}
