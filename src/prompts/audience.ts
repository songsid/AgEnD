type ActorCheck = (userId: string) => boolean;

/** Each owning service supplies its current membership or authority check. */
export type PromptAudience =
  | { rule: "fleet-admin" | "authority-admin" | "model-admin" | "allowed-users" | "room-member"; current: ActorCheck }
  | { rule: "opener" | "addressee"; userId: string }
  | { rule: "anyone" }
  | { rule: "web-viewer"; visible: () => boolean };

export function mayPress(audience: PromptAudience, userId: string | undefined): boolean {
  switch (audience.rule) {
    // A session allowed to read the agent's message can answer its buttons or polls.
    // This includes guests who can already type the answer. The agent sees who pressed.
    case "web-viewer": return audience.visible();
    case "anyone": return !!userId;
    case "opener":
    case "addressee": return audience.userId === userId;
    default: return !!userId && audience.current(userId);
  }
}

export function maySee(
  audience: PromptAudience,
  userId: string | undefined,
  view: "same-as-press" | "posted-message",
  seesPostedMessage: boolean,
): boolean {
  return view === "posted-message" ? !!userId && seesPostedMessage : mayPress(audience, userId);
}
