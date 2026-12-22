/**
 * The words of the shell's own window, in English and Traditional Chinese. The dashboard has its own.
 * The main process picks the table from the system language and hands it to the window's page.
 */
import type { FleetState } from "./controller.js";

export interface Strings {
  /** BCP 47 tag of this table, for the page's `lang`. */
  lang: string;
  title: string;
  state: Record<FleetState, string>;
  hint: Record<FleetState, string>;
  start: string;
  stop: string;
  closeNote: string;
  confirmStopTitle: string;
  confirmStopDetail: string;
  cancel: string;
  signinFailed: string;
  /** What the page says, in place of "opening", once the dashboard has failed to open. */
  dashboardNotOpen: string;
  retry: string;
}

const en: Strings = {
  lang: "en",
  title: "AgEnD",
  state: {
    stopped: "Stopped", starting: "Starting…", running: "Running", stopping: "Stopping…", foreign: "Not this fleet", unclear: "Cannot confirm", failed: "Problem",
  },
  hint: {
    stopped: "The fleet is not running. Start it to open the dashboard.",
    starting: "The fleet is starting. The dashboard opens when it is ready.",
    running: "Opening the dashboard…",
    stopping: "The fleet is stopping.",
    foreign: "Another program answers on this fleet's address. The dashboard is not opened, and no sign-in data is sent to that program.",
    unclear: "The app cannot confirm that what holds this fleet's folder or address is this fleet. The dashboard is not opened, and no sign-in data is sent there.",
    failed: "The fleet is not running.",
  },
  start: "Start",
  stop: "Stop",
  closeNote: "Closing this window does not stop the fleet.",
  confirmStopTitle: "Stop the fleet?",
  confirmStopDetail: "Every agent in this fleet stops working until you start it again.",
  cancel: "Cancel",
  signinFailed: "The dashboard could not be opened signed in.",
  dashboardNotOpen: "The dashboard is not open.",
  retry: "Try again",
};

const zhTW: Strings = {
  lang: "zh-TW",
  title: "AgEnD",
  state: {
    stopped: "已停止", starting: "啟動中…", running: "執行中", stopping: "停止中…", foreign: "不是這個 Fleet", unclear: "無法確認", failed: "發生問題",
  },
  hint: {
    stopped: "Fleet 尚未啟動。啟動後會開啟儀表板。",
    starting: "Fleet 啟動中，準備好後會開啟儀表板。",
    running: "正在開啟儀表板…",
    stopping: "Fleet 停止中。",
    foreign: "這個 Fleet 的位址由其他程式回應。不會開啟儀表板，也不會把登入資料傳給那個程式。",
    unclear: "無法確認佔用這個 Fleet 資料夾或位址的程式就是這個 Fleet。不會開啟儀表板，也不會把登入資料傳到那裡。",
    failed: "Fleet 尚未啟動。",
  },
  start: "啟動",
  stop: "停止",
  closeNote: "關閉視窗不會停止 Fleet。",
  confirmStopTitle: "要停止 Fleet 嗎？",
  confirmStopDetail: "這個 Fleet 裡的所有 agent 都會停止工作，直到你再次啟動。",
  cancel: "取消",
  signinFailed: "無法以已登入的狀態開啟儀表板。",
  dashboardNotOpen: "儀表板未開啟。",
  retry: "再試一次",
};

/** `locale` as the system reports it, e.g. `zh-TW`, `zh-Hant-TW`, `en-US`. Traditional Chinese regions get zh-TW; everything else English. */
export function stringsFor(locale: string): Strings {
  return /^zh(?:[-_]|$)(?!.*(Hans|CN|SG))/i.test(locale) ? zhTW : en;
}
