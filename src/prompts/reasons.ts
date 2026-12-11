import { t } from "../locale.js";

const REASON_KEYS = {
  unknown: "prompt.reason.unknown",
  "wrong-place": "prompt.reason.wrong_place",
  busy: "prompt.reason.busy",
  posting: "prompt.reason.posting",
  "queued-offline": "prompt.reason.queued_offline",
  "ended-expired": "prompt.reason.expired",
  "ended-answered": "prompt.reason.answered",
  "invalid-answer": "prompt.reason.invalid_answer",
  "fleet-admin": "prompt.audience.fleet_admin",
  "authority-admin": "prompt.audience.authority_admin",
  "model-admin": "prompt.audience.model_admin",
  opener: "prompt.audience.opener",
  "menu-opener": "menu.only_opener",
  "menu-place": "menu.wrong_place",
  "menu-option": "menu.option_unavailable",
  addressee: "prompt.audience.addressee",
  "allowed-users": "prompt.audience.allowed_users",
  "room-member": "prompt.audience.room_member",
  anyone: "prompt.audience.anyone",
  "web-viewer": "prompt.audience.web_viewer",
  "verified-admin": "prompt.audience.verified_admin",
} as const;

export type PromptReason = keyof typeof REASON_KEYS;

export function promptReason(reason: PromptReason, ...fields: (string | number)[]): string {
  return t(REASON_KEYS[reason], ...fields);
}
