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
  /** The first page: where AgEnD runs on this PC (Windows only). */
  setup: {
    open: string;
    title: string;
    intro: string;
    windowsName: string;
    windowsText: string;
    useWindows: string;
    wslName: string;
    wslText: string;
    useWsl: string;
    pcTitle: string;
    pcSystem: string;
    pcWsl: string;
    pcChrome: string;
    pcAgend: string;
    found: string;
    notFound: string;
    /** `{version}` is replaced. */
    foundVersion: string;
    wslNotInstalled: string;
    /** `{systems}` is replaced by the names of the WSL 2 systems. */
    wslInstalledWith: string;
    wslInstalledEmpty: string;
    wslNote: string;
    wslSteps: readonly string[];
  };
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
  setup: {
    open: "Setup",
    title: "Where should AgEnD run on this PC?",
    intro: "AgEnD's agents work in the background on this PC. Choose where. You can change this later.",
    windowsName: "Windows",
    windowsText: "AgEnD runs directly on Windows, without WSL. Agents work with your Windows files and programs. This way is new: some AI tools and functions do not work yet.",
    useWindows: "Use Windows",
    wslName: "WSL",
    wslText: "AgEnD runs in a Linux system that Windows provides (WSL 2). This is how AgEnD has run on Windows until now. Agents work with the files inside that Linux system. Agents there can also reach your Windows files, through the drives Windows shares with the Linux system. All of AgEnD's functions work here. If WSL is not installed yet, Windows may need to restart.",
    useWsl: "Use WSL",
    pcTitle: "This PC",
    pcSystem: "Windows",
    pcWsl: "WSL 2",
    pcChrome: "Chrome",
    pcAgend: "AgEnD",
    found: "found",
    notFound: "not found",
    foundVersion: "found, version {version}",
    wslNotInstalled: "not installed",
    wslInstalledWith: "installed, with {systems}",
    wslInstalledEmpty: "installed, with no WSL 2 system yet",
    wslNote: "This version cannot connect to AgEnD in WSL yet. Below is what it would do.",
    wslSteps: [
      "Check that WSL 2 is installed and which Linux system it has.",
      "Put AgEnD into a folder of its own inside that Linux system.",
      "Start AgEnD there, and show its dashboard in this window.",
      "Stop it from here.",
    ],
  },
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
    confirmDetail: "This agent can then open any website, and services on this computer. \"Read only\" cannot be enforced in this browser. An agent that works around its tool can also read and change your files, and could gain all your rights on this computer that way. It can also use any account you sign in to in that browser. On a PC managed by a company, this browser may be signed in with your company account by itself. Turn it off to end this.",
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
  setup: {
    open: "設定",
    title: "AgEnD 要在這台電腦的哪裡執行？",
    intro: "AgEnD 的 Agent 會在這台電腦的背景工作。請選擇執行的位置，之後可以更改。",
    windowsName: "Windows",
    windowsText: "AgEnD 直接在 Windows 上執行，不需要 WSL。Agent 使用你的 Windows 檔案和程式。這是新的執行方式，部分 AI 工具和功能還不能使用。",
    useWindows: "使用 Windows",
    wslName: "WSL",
    wslText: "AgEnD 在 Windows 提供的 Linux 系統（WSL 2）裡執行。這是 AgEnD 到目前為止在 Windows 上的執行方式。Agent 使用的是那個 Linux 系統裡的檔案。那裡的 Agent 也能透過 Windows 分享給 Linux 系統的磁碟機存取你的 Windows 檔案。AgEnD 的所有功能都能在這裡使用。如果尚未安裝 WSL，Windows 可能需要重新啟動。",
    useWsl: "使用 WSL",
    pcTitle: "這台電腦",
    pcSystem: "Windows",
    pcWsl: "WSL 2",
    pcChrome: "Chrome",
    pcAgend: "AgEnD",
    found: "已找到",
    notFound: "找不到",
    foundVersion: "已找到，版本 {version}",
    wslNotInstalled: "尚未安裝",
    wslInstalledWith: "已安裝，有 {systems}",
    wslInstalledEmpty: "已安裝，還沒有 WSL 2 系統",
    wslNote: "這個版本還不能連線到 WSL 裡的 AgEnD。以下是它會做的事。",
    wslSteps: [
      "確認已安裝 WSL 2，以及裡面有哪個 Linux 系統。",
      "把 AgEnD 放進那個 Linux 系統裡的專屬資料夾。",
      "在那裡啟動 AgEnD，並在這個視窗顯示它的儀表板。",
      "從這裡停止它。",
    ],
  },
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
    confirmDetail: "開啟後，這個 Agent 可以打開任何網站，以及這台電腦上的服務。這個瀏覽器無法強制「唯讀」。Agent 若繞過自己的工具，也能讀取和更改你的檔案，並可能因此取得你在這台電腦上的所有權限。你在那個瀏覽器登入的帳號，它也能使用。在公司管理的電腦上，這個瀏覽器可能會自動以你的公司帳號登入。關閉瀏覽器即可停止。",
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
