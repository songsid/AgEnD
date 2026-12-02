import { register } from "/assets/app-i18n.js";

// M-4053: each list filter's own words, registered with the panel that reads them (an open tab may keep an older
// settings-strings.js, which has none of them).
register("settings", {
  en: {
    searchAgents: "Filter agents…", searchChat: "Filter connections and ClassicBot rooms…",
    noConnectionMatch: "No connections match \"{0}\".", noRoomMatch: "No ClassicBot rooms match \"{0}\".", clearFilter: "Clear filter",
  },
  "zh-TW": {
    searchAgents: "篩選 Agent…", searchChat: "篩選連線與 ClassicBot 房間…",
    noConnectionMatch: "沒有符合「{0}」的連線。", noRoomMatch: "沒有符合「{0}」的 ClassicBot 房間。", clearFilter: "清除篩選",
  },
});
