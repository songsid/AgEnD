/**
 * The words of the shell's own window, in English and Traditional Chinese. The dashboard has its own.
 * The main process picks the table from the system language and hands it to the window's page.
 */
import type { BrowserState } from "./agent-browser/manager.js";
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
  /** The panel for the agents' browsers. */
  browsers: {
    /** The bar's button that opens the panel, and the one that goes back to the dashboard. */
    open: string;
    close: string;
    intro: string;
    /** In place of the list while the fleet is not running and proven: its agents are not read before that. */
    notRunning: string;
    none: string;
    state: Record<BrowserState, string>;
    turnOn: string;
    turnOff: string;
    /** In place of the intro's promise while the fleet cannot be confirmed: nothing can be turned on meanwhile. */
    unconfirmed: string;
    /** Asked before the first On for an agent. `{agent}` is replaced by its name. */
    confirmTitle: string;
    confirmDetail: string;
    configLabel: string;
    /** How the file is used, and that the agent's tool must be restarted after Off and On. */
    howTo: string;
    restartNote: string;
    copy: string;
  };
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
  browsers: {
    open: "Agent browsers",
    close: "Back",
    intro: "Each agent can have a browser of its own, separate from yours. All are off until you turn one on here, and off again when this app closes.",
    notRunning: "The agents are listed once this fleet is running.",
    none: "This fleet has no agents yet.",
    state: { off: "Off", starting: "Starting…", on: "On", stopping: "Closing…", failed: "Could not start" },
    turnOn: "Turn on",
    turnOff: "Turn off",
    confirmTitle: "Turn on a browser for {agent}?",
    unconfirmed: "This fleet cannot be confirmed right now, so no browser can be turned on.",
    confirmDetail: "This agent can then open any website, and services on this computer. \"Read only\" cannot be enforced in this browser. An agent that works around its tool can also read and change your files, and could gain all your rights on this computer that way. It can also use any account you sign in to in that browser. Turn it off to end this.",
    configLabel: "Config file:",
    howTo: "Start this agent's Playwright MCP with --config and this file.",
    restartNote: "After turning the browser off and on, restart the agent's Playwright MCP. The file's content is new each time.",
    copy: "Copy path",
  },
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
  confirmStopDetail: "這個 Fleet 裡的所有 Agent 都會停止工作，直到你再次啟動。",
  cancel: "取消",
  signinFailed: "無法以已登入的狀態開啟儀表板。",
  dashboardNotOpen: "儀表板未開啟。",
  retry: "再試一次",
  browsers: {
    open: "Agent 瀏覽器",
    close: "返回",
    intro: "每個 Agent 都可以有自己的瀏覽器，和你的瀏覽器分開。你在這裡開啟之前全部都是關閉的，這個 App 關閉後也會全部關閉。",
    notRunning: "這個 Fleet 執行後才會列出 Agent。",
    none: "這個 Fleet 還沒有 Agent。",
    state: { off: "已關閉", starting: "啟動中…", on: "已開啟", stopping: "關閉中…", failed: "無法啟動" },
    turnOn: "開啟",
    turnOff: "關閉",
    confirmTitle: "要為 {agent} 開啟瀏覽器嗎？",
    unconfirmed: "目前無法確認這個 Fleet，所以不能開啟瀏覽器。",
    confirmDetail: "開啟後，這個 Agent 可以打開任何網站，以及這台電腦上的服務。這個瀏覽器無法強制「唯讀」。Agent 若繞過自己的工具，也能讀取和更改你的檔案，並可能因此取得你在這台電腦上的所有權限。你在那個瀏覽器登入的帳號，它也能使用。關閉瀏覽器即可停止。",
    configLabel: "設定檔：",
    howTo: "啟動這個 Agent 的 Playwright MCP 時，用 --config 指定這個檔案。",
    restartNote: "關閉再開啟瀏覽器之後，請重新啟動這個 Agent 的 Playwright MCP。設定檔的內容每次都是新的。",
    copy: "複製路徑",
  },
};

/** `locale` as the system reports it, e.g. `zh-TW`, `zh-Hant-TW`, `en-US`. Traditional Chinese regions get zh-TW; everything else English. */
export function stringsFor(locale: string): Strings {
  return /^zh(?:[-_]|$)(?!.*(Hans|CN|SG))/i.test(locale) ? zhTW : en;
}
