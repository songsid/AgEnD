// M-4147 (user, hmsg-a920bf8b): only a Hub admin adds a whole AD group; everyone else picks people or teams.
// A module of its own, with its own words, so a tab that kept older copies of the room or subject-picker modules still
// links it and still shows the right choices (Prism #4796: a retained hub-room-new.js, room dictionary or SubjectPicker).
// The Hub refuses an AD group from a non-admin whatever a page offers (src/hub/group-admin.ts).
import { html, useState } from "/assets/app-html.js";
import { register, t } from "/assets/app-i18n.js";
import { PeopleSearch, TeamPick, subjectText } from "./hub-subject-picker.js";

register("hubPeopleChoices", {
  en: {
    addPeople: "Add people, teams, or AD groups: type a name to search",
    addPeopleTeams: "Add people or teams: type a name to search",
    peopleLimit: "This room would have {0} people, over the limit of {1}. Choose a smaller AD group or team instead.",
    peopleLimitTeams: "This room would have {0} people, over the limit of {1}. Choose a smaller team instead.",
    adGroupTag: "AD group",
  },
  "zh-TW": {
    addPeople: "加入人、團隊或 AD 群組：輸入名稱搜尋",
    addPeopleTeams: "新增人員或團隊：輸入名稱搜尋",
    peopleLimit: "這個房間會有 {0} 人，超過上限 {1} 人。請改選較小的 AD 群組或團隊。",
    peopleLimitTeams: "這個房間會有 {0} 人，超過上限 {1} 人。請改選較小的團隊。",
    adGroupTag: "AD 群組",
  },
});
export const choiceText = (key, ...args) => t(`hubPeopleChoices.${key}`, ...args);

/** The signed-in person is a Hub admin (hub-client's hubAdmin(); an older client without it: not one — fail closed). */
export const groupsOffered = (client) => typeof client?.hubAdmin === "function" && client.hubAdmin() === true;

/** The people kinds a room picker searches: AD groups only for a Hub admin. */
export const roomPeopleKinds = (client) => groupsOffered(client) ? ["person", "team", "group"] : ["person", "team"];

/** The room picker's placeholder and its over-limit hint, worded for those kinds (no "AD group" for anyone else). */
export const roomPeopleText = (client) => groupsOffered(client)
  ? { placeholder: choiceText("addPeople"), limit: (people, limit) => choiceText("peopleLimit", people, limit) }
  : { placeholder: choiceText("addPeopleTeams"), limit: (people, limit) => choiceText("peopleLimitTeams", people, limit) };

/**
 * "Allow access to <agent>" for someone who is not a Hub admin: a person, or a team when Teams is offered — never an AD
 * group, whichever SubjectPicker the tab holds. One choice (no Teams) is no choice: no selector, the person search only.
 * Props as SubjectPicker's (kind/onKind controlled by the dialog; onPick(kind, row); selected/onClear).
 */
export function MemberSubjectPicker({ personLabel, client, search, kind: controlled, onKind, onPick, selected, onClear, disabled = false, id = "hubGrant", label, resolve, onPickMany, already }) {
  const [local, setLocal] = useState("person");
  const teams = typeof client?.teams === "function" && (typeof client.teamsLive !== "function" || client.teamsLive());
  const kind = teams && controlled === "team" ? "team" : teams && !controlled ? local : "person";
  const picked = (row) => onPick?.(kind, row);
  const name = (row) => kind === "person" && personLabel ? personLabel(row) : row.name || row.displayName || row.login;
  return html`<div class="hub-subject-picker" data-member-subjects>
    ${teams ? html`<label class="field"><span>${label || subjectText("kind")}</span><select data-subject-kind data-grant-kind value=${kind} disabled=${disabled}
      onChange=${e => { setLocal(e.target.value); onKind?.(e.target.value); }}><option value="team">${subjectText("team")}</option><option value="person">${subjectText("person")}</option></select></label>` : null}
    ${selected ? html`<div class="s-row"><span class="hub-row-text"><strong>${name(selected)}</strong><small class="note"><code>${selected.login || ""}</code></small></span><button type="button" class="btn btn-sm" disabled=${disabled} onClick=${onClear}>${subjectText("change")}</button></div>`
      : kind === "team" ? html`<${TeamPick} client=${client} disabled=${disabled} onPick=${picked} />`
      : html`<${PeopleSearch} personLabel=${personLabel} search=${search} disabled=${disabled} id=${`${id}Person`} onPick=${picked}
          resolve=${resolve} onPickMany=${onPickMany} already=${already} />`}
  </div>`;
}
