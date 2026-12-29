import type { RoomTicket } from "./contact-auth-types.js";
import { t } from "./locale.js";

const plain = (label: string) => label.replace(/[\p{Cc}\p{Cf}<>@*_~`[\]\\|]/gu, " ").trim();

export function roomCard(room: RoomTicket, destination: string, web: () => string) {
  const people = room.participants;
  const choices = [{ action: "approve", label: t("contactHeld.approve") }];
  let detail = t("contactHeld.unproven");
  if (people?.length) {
    const names = people.map(({ person: p }) => `${plain(p.label)} (${p.platform} · ${plain(p.userId)})`);
    const timed = names.map((name, i) => {
      const time = people[i].receivedAt;
      if (!time || !Number.isFinite(Date.parse(time))) return name;
      return name + " · " + t("contactHeld.received", new Date(time).toISOString().slice(0, 16).replace("T", " ") + " UTC");
    }).join("\n");
    const list = timed.length <= 760 ? timed : names.join("\n");
    if (list.length > 760) detail = t("contactHeld.overflow", people.length) + "\n" + web();
    else {
      detail = list + "\n" + t("contactHeld.roomSave", plain(destination));
      const label = people.length === 1 ? plain(people[0].person.label) : "";
      choices.push({ action: "people", label: label && label.length <= 24 ? t("contactHeld.named", label) : t("contactHeld.listed") },
        { action: "everyone", label: t("contactHeld.everyone") });
    }
  }
  choices.push({ action: "decline", label: t("contactHeld.decline") });
  return { detail, choices };
}
