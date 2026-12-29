// The words of a list's rows and its favourites, the same in the Fleet's sidebar (instance-nav.js) and the Hub's list (hub-room-list.js). In a file of their
// own because the Hub's page loads neither the sidebar nor View's words (#5595): there they were shown as their keys (M-5803).
import { register } from "./app-i18n.js";

register("agentRow", {
  en: { actions: "Actions for {0}", add: "Add to favorites", remove: "Remove from favorites", contextAdd: "Add to favorites", contextRemove: "Remove from favorites", noInfo: "No info" },
  "zh-TW": { actions: "{0} 的操作", add: "加入最愛", remove: "移出最愛", contextAdd: "加到我的最愛", contextRemove: "從我的最愛移除", noInfo: "無資訊" },
});
register("view", {
  en: { favorites: "Favorites", favEdit: "Edit", favDone: "Done", favUp: "Move {name} up", favDown: "Move {name} down", favFull: "Favorites are full ({max})", favFiltered: "Clear the filter to reorder favorites" },
  "zh-TW": { favorites: "最愛", favEdit: "編輯", favDone: "完成", favUp: "把 {name} 上移", favDown: "把 {name} 下移", favFull: "最愛已滿（{max} 個）", favFiltered: "清除篩選後才能調整最愛順序" },
});
