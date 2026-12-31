/**
 * #6243: over the fixed public link, what outlasts the browser that did it — an assistant token, a saved Claude credential — is
 * only for a verified admin signed in with their own chat account, and that account is told privately (FleetManager.linkChatAdmin).
 */
export interface LinkChatAdmin {
  /** The web session, by its handle. */
  readonly handle: string;
  /** The browser as the sign-in list names it. */
  readonly browser: string;
  readonly actor: { readonly adapterId: string; readonly userId: string };
  /** Write to that account privately. Rejects when it could not be sent. */
  tell(text: string): Promise<void>;
}
/** A name somebody typed, in a notice: one line, no hidden characters, nothing that turns into a link or other formatting. */
export function noticeName(name: string): string {
  return `"${name.replace(/[\p{C}\p{Z}\s]+/gu, " ").replace(/:\/\//g, ": ").replace(/[[\]()<>`*|~\\"]/g, "").trim().slice(0, 64) || "?"}"`;
}
