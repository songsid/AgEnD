/**
 * M-5945: how a one-to-one question entered the Hub, in a signed statement of its own beside the question's v1 identity.
 * The Hub decides it from the door the request came through (never from anything the client says), keeps it with the
 * question, and signs it together with every field of that identity. It is sent only on a link that agreed on
 * question-source-v2, and there every question must carry it: one without it is refused, not read as an old one.
 *
 * It says which door, never who was at the keyboard, and it gives no permission: a dishonest Hub can still lie about it.
 */
import { z } from "zod";
import type Database from "better-sqlite3";
import { HubProtocolError } from "./validation.js";
import type { HubAskerEnvelope, HubRequestContext } from "./types.js";

/** Travels on the connect header (HUB_HEADER_FEATURES), both ways. */
export const HUB_QUESTION_SOURCE_CAPABILITY = "question-source-v2";
/** `unknown`: a test, a poll's result, a question from before this version, or any other way in. */
export const questionSourceKind = z.enum(["hub-web", "ai-app", "unknown"]);
export type HubQuestionSourceKind = z.infer<typeof questionSourceKind>;
export const questionSourceSchema = z.strictObject({ v: z.literal(2), source: questionSourceKind, signature: z.string().regex(/^[A-Za-z0-9_-]{86}$/) });
export type HubQuestionSource = z.infer<typeof questionSourceSchema>;

/** Null: not proven. An AI app's grant wins, so a context that carries both is never read as the person's own page. */
export function questionEntry(ctx: Pick<HubRequestContext, "application" | "door">): "hub-web" | "ai-app" | null {
  return ctx.application ? "ai-app" : ctx.door === "hub-web" ? "hub-web" : null;
}
/** What a stored question says; anything but the two proven values, an older row's null included, is unknown. */
export const storedSource = (entry: string | null | undefined): HubQuestionSourceKind => entry === "hub-web" || entry === "ai-app" ? entry : "unknown";

/** The statement for a question about to be sent on this link; nothing for a Fleet that never agreed. */
export function sourceFor(link: { features: ReadonlySet<string> }, issuer: { signQuestionSource?(identity: HubAskerEnvelope, source: HubQuestionSourceKind): HubQuestionSource },
  identity: HubAskerEnvelope, source: HubQuestionSourceKind): { source?: HubQuestionSource } {
  if (!link.features.has(HUB_QUESTION_SOURCE_CAPABILITY)) return {};
  if (!issuer.signQuestionSource) throw new HubProtocolError("incompatible");   // agreed, but nothing here can sign it: never sent without
  return { source: issuer.signQuestionSource(identity, source) };
}

/** Untyped here on purpose: identity.ts loads this file, and naming the Hub server's own type would lead the setup host to the whole Fleet. */
export const HUB_QUESTION_ENTRY_MIGRATION = Object.freeze({ component: "s3-question-entry", version: 1, up(db: Database.Database) {
  db.exec("ALTER TABLE hub_messages ADD COLUMN entry TEXT CHECK(entry IN ('hub-web','ai-app'))");
} });
