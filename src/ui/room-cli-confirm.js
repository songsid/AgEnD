// S-1588 (#6237): a room's agent starts a new conversation when its CLI changes, so Save asks first. The staged change
// carries `cli` ({ name, from }: the room and the CLI it is saved with); the question is decided at Save, from the change
// as it is then. An agent's CLI changes in its own dialog (agent-runtime-settings.js), which asks already.
import { register, t } from "/assets/app-i18n.js";
import { confirmDialog } from "/assets/ui-confirm.js";
import { cliLabel } from "./cli-picker.js";

register("roomCli", {
  en: { title: "Switch the CLI?", text: "The agent in \"{0}\" changes from {1} to {2}, and its current conversation isn't carried over.", confirm: "Switch" },
  "zh-TW": { title: "要更換 CLI 嗎？", text: "「{0}」的 Agent 會從 {1} 換成 {2}，目前的對話不會帶過去。", confirm: "更換" },
});

/** The CLI a room is saved with: its own, else what rooms and agents inherit. */
export const roomCli = (room, classicDefaults, fleetDefaults) => room?.backend || classicDefaults?.backend || fleetDefaults?.backend || "claude-code";

/** The question a staged change owes, like its `confirms`: none when it leaves the room's CLI alone. */
export function roomCliConfirms(change) {
  const to = change.cli && change.request?.body?.backend;
  return !to || to === change.cli.from ? [] : [{ roomCli: true, ...change.cli, to }];
}
export const isRoomCliConfirm = (entry) => entry?.roomCli === true;
/** Resolves true to go ahead. */
export const askRoomCli = ({ name, from, to }) =>
  confirmDialog({ title: t("roomCli.title"), message: t("roomCli.text", name, cliLabel(from), cliLabel(to)), confirmLabel: t("roomCli.confirm") });
