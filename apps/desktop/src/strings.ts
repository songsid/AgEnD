/**
 * The words of the shell's own window, in English and Traditional Chinese. The dashboard has its own.
 * The main process picks the table from the system language and hands it to the window's page.
 */
import type { BrowserState } from "./agent-browser/manager.js";
import type { FleetState } from "./controller.js";
import type { BlockedBrowserFact } from "./daemon-runtime.js";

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
    /** How many agents are not listed, and why. `{count}` is the number. */
    unlisted: string;
    /** S-467: under the file's path for an agent that AgEnD itself gives the browser's tools, in place of the manual steps. */
    automatic: string;
    /** S-467: why a Windows agent gets no browser, and what the person can do. Shown in the agent's row, without On. */
    blocked: Record<BlockedBrowserFact, string>;
    /** Another desktop app on this computer holds this AgEnD home's agent browsers. */
    otherApp: string;
    /** It could not be made sure that no other desktop app holds them. */
    cannotHold: string;
    /** This system has no way yet to make sure of that (macOS): no agent browser is offered there. */
    notOnThisSystem: string;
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
    confirmTitle: "Let {agent} use its own browser?",
    unconfirmed: "This fleet cannot be confirmed right now, so no browser can be turned on.",
    confirmDetail: "- It can open any website and any service on this computer, and a page may tell it what to do.\n"
      + "- It can already read every file you can read. With a browser, it could also type that into a page.\n"
      + "- It could work around its tools, change your files and gain all your rights on this computer.\n"
      + "- It can use any account you sign in to in that browser. On a PC managed by a company, the browser may sign in to your company account by itself.\n\n"
      + "\"Read only\" cannot be enforced here. To stop, turn the browser off.",
    configLabel: "Config file:",
    howTo: "Start this agent's Playwright MCP with --config and this file.",
    restartNote: "After turning the browser off and on, restart the agent's Playwright MCP. The file's content is new each time.",
    copy: "Copy path",
    unlisted: "Not listed: {count} agent(s) whose name holds letters that cannot be used for a folder here. They get no browser.",
    automatic: "This agent has the browser's tools from its next message, and loses them when you turn the browser off. Nothing needs to be set up.",
    blocked: {
      "read-only": "This agent's file access is read-only. A browser can click and type on websites, so it is only for agents with file access \"workspace-write\". You can change that in the agent's settings in the dashboard.",
      persistent: "This agent runs as a persistent terminal. A browser is not available for it yet, only for agents that run once per message.",
      "other-cli": "So far a browser is only for agents that use Claude Code.",
      "other-computer": "This agent runs on another computer. A browser is only for agents on this computer.",
      "same-name": "Another agent's name differs from this one's only in capital letters. On Windows the two would share one folder, so neither gets a browser.",
      "work-folder": "This agent cannot use a browser, because its work folder overlaps the folder where AgEnD keeps the browser settings, so it could turn on a browser by itself. Choose another work folder in the agent's settings in the dashboard.",
      unknown: "It cannot be confirmed right now whether this agent may use a browser, so none is offered for now.",
      "detect-again": "AgEnD has not yet checked whether this computer's Claude Code can be given a browser. In the dashboard, open Settings → Runtime and press Detect again on the This PC card.",
      "cli-too-old": "This computer's Claude Code is too old for the agent browser. Update Claude Code, then press Detect again in the dashboard (Settings → Runtime, the This PC card).",
      "sign-in": "Claude Code on this computer is not signed in. Sign in, then press Detect again in the dashboard (Settings → Runtime, the This PC card).",
    },
    otherApp: "Another AgEnD desktop app is managing these browsers. Close it first, then open this app again.",
    cannotHold: "AgEnD could not make sure that no other AgEnD desktop app is managing these browsers, so none can be turned on here.",
    notOnThisSystem: "Agent browsers are not available on macOS yet.",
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
    confirmTitle: "要讓 {agent} 使用自己的瀏覽器嗎？",
    unconfirmed: "目前無法確認這個 Fleet，所以不能開啟瀏覽器。",
    confirmDetail: "- 它可以打開任何網站和這台電腦上的服務，也可能照著網頁上的指示做事。\n"
      + "- 它本來就能讀取你能讀取的所有檔案，之後也可能把內容輸入到網頁裡。\n"
      + "- 它可能繞過自己的工具，更改你的檔案，並取得你在這台電腦上的所有權限。\n"
      + "- 你在那個瀏覽器登入的帳號，它也能使用。在公司管理的電腦上，瀏覽器可能會自動登入你的公司帳號。\n\n"
      + "這裡無法限制成「唯讀」。要停止，請關閉這個瀏覽器。",
    configLabel: "設定檔：",
    howTo: "啟動這個 Agent 的 Playwright MCP 時，用 --config 指定這個檔案。",
    restartNote: "關閉再開啟瀏覽器之後，請重新啟動這個 Agent 的 Playwright MCP。設定檔的內容每次都是新的。",
    copy: "複製路徑",
    unlisted: "未列出：有 {count} 個 Agent 的名稱含有這裡無法用於資料夾的字元，它們不能使用瀏覽器。",
    automatic: "從下一則訊息開始，這個 Agent 就能使用瀏覽器工具。關閉瀏覽器後就不能再用。不需要另外設定。",
    blocked: {
      "read-only": "這個 Agent 的檔案存取是唯讀。瀏覽器可以在網站上點擊和輸入，所以只提供給檔案存取為「workspace-write」的 Agent。你可以在儀表板的 Agent 設定裡更改。",
      persistent: "這個 Agent 以常駐終端執行，目前還不能使用瀏覽器。瀏覽器只提供給每則訊息執行一次的 Agent。",
      "other-cli": "目前只有使用 Claude Code 的 Agent 可以使用瀏覽器。",
      "other-computer": "這個 Agent 在另一台電腦上執行。瀏覽器只提供給這台電腦上的 Agent。",
      "same-name": "另一個 Agent 的名稱和這個只差在英文字母大小寫。在 Windows 上兩者會共用同一個資料夾，所以都不能使用瀏覽器。",
      "work-folder": "這個 Agent 不能使用瀏覽器，因為它的工作資料夾和 AgEnD 存放瀏覽器設定的資料夾重疊，它可能會自己開啟瀏覽器。請在儀表板的 Agent 設定中選擇其他工作資料夾。",
      unknown: "目前無法確認這個 Agent 能不能使用瀏覽器，所以先不提供。",
      "detect-again": "AgEnD 還沒確認這台電腦的 Claude Code 能不能使用瀏覽器。請在儀表板開啟「設定 → Runtime」，按「本機」卡片的「重新偵測」。",
      "cli-too-old": "這台電腦的 Claude Code 版本太舊，不能使用 Agent 瀏覽器。請更新 Claude Code，再到儀表板的「設定 → Runtime」按「本機」卡片的「重新偵測」。",
      "sign-in": "這台電腦的 Claude Code 尚未登入。請先登入，再到儀表板的「設定 → Runtime」按「本機」卡片的「重新偵測」。",
    },
    otherApp: "另一個 AgEnD 桌面應用程式正在管理這些瀏覽器。請先關閉它，再重新開啟這個應用程式。",
    cannotHold: "無法確認是否有其他 AgEnD 桌面應用程式正在管理這些瀏覽器，所以這裡不能開啟瀏覽器。",
    notOnThisSystem: "macOS 上目前還不能使用 Agent 瀏覽器。",
  },
};

/** `locale` as the system reports it, e.g. `zh-TW`, `zh-Hant-TW`, `en-US`. Traditional Chinese regions get zh-TW; everything else English. */
export function stringsFor(locale: string): Strings {
  return /^zh(?:[-_]|$)(?!.*(Hans|CN|SG))/i.test(locale) ? zhTW : en;
}
