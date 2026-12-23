/**
 * The reasons the app shows under its bar, in Traditional Chinese.
 *
 * A reason is written where it arises, in the main process, in English: it is also what goes into a log. For the
 * window it is put into the person's language here, by the sentence. A reason this table does not know stays as it
 * is: an English sentence is better than none. AgEnD's own words (what `fleet stop` prints) are AgEnD's and are
 * never translated here.
 */
const ZH_TW: ReadonlyArray<readonly [RegExp, string]> = [
  // Cannot confirm
  [/What answers on this fleet's address did not prove that it is this fleet\. An AgEnD older than this app cannot do that\. Update AgEnD, or check which program uses this address/,
    "在這個 Fleet 位址回應的程式沒有證明自己就是這個 Fleet。比這個 App 舊的 AgEnD 無法做到這件事。請更新 AgEnD，或檢查是哪個程式使用這個位址"],
  [/The program on the fleet's address did not answer when asked who it is/, "在這個 Fleet 位址上的程式沒有回答它是誰"],
  [/The fleet's web token cannot be read, so the program on its address cannot be asked who it is/, "無法讀取這個 Fleet 的 web token，所以無法詢問位址上的程式是誰"],
  [/fleet\.pid and the fleet's lock name different programs/, "fleet.pid 和這個 Fleet 的鎖定檔指向不同的程式"],
  [/fleet\.pid names a running program that may be a fleet, but the fleet's lock is missing/, "fleet.pid 指向一個可能是 Fleet 的執行中程式，但找不到這個 Fleet 的鎖定檔"],
  [/The fleet's lock or pid file cannot be read/, "無法讀取這個 Fleet 的鎖定檔或 pid 檔"],
  [/The fleet's lock file is not a lock this app understands/, "這個 App 看不懂這個 Fleet 的鎖定檔"],
  [/The program that holds the fleet's lock cannot be inspected/, "無法檢查佔用這個 Fleet 鎖定檔的程式"],
  [/An AgEnD update holds this fleet's folder/, "AgEnD 正在更新，佔用了這個 Fleet 的資料夾"],
  [/AgEnD's setup holds this fleet's folder/, "AgEnD 的設定程式佔用了這個 Fleet 的資料夾"],
  [/The fleet could not be looked at/, "無法查看這個 Fleet 的狀態"],
  // A fleet.yaml that cannot be used (Windows' first page comes before it): what is wrong, and what to do
  [/fleet\.yaml cannot be read, so the fleet's address is unknown\. Repair the file, then close this app and open it again/, "無法讀取 fleet.yaml，所以不知道這個 Fleet 的位址。請修好這個檔案，然後關閉這個 App 再重新開啟"],
  [/fleet\.yaml cannot be read as YAML, so the fleet's address is unknown\. Repair the file, then close this app and open it again/, "fleet.yaml 的內容不是正確的 YAML，所以不知道這個 Fleet 的位址。請修好這個檔案，然後關閉這個 App 再重新開啟"],
  [/fleet\.yaml has a health_port that is not a port number\. Repair the file, then close this app and open it again/, "fleet.yaml 裡的 health_port 不是連接埠號碼。請修好這個檔案，然後關閉這個 App 再重新開啟"],
  [/This system gives no way to confirm which program answers on the fleet's address/, "這個系統無法確認是哪個程式在 Fleet 的位址回應"],
  // A start that failed, or a lock nobody answers for
  [/The fleet did not start\. Its output is in (.+)$/, "Fleet 沒有啟動。它的輸出在 $1"],
  [/The fleet did not answer after it was started\. Its output is in (.+)$/, "Fleet 啟動後沒有回應。它的輸出在 $1"],
  [/A process holds AgEnD's lock and nothing answers\. Start lets AgEnD itself decide whether a fleet is there/, "有一個程式佔用 AgEnD 的鎖定檔，但沒有任何回應。按「啟動」會由 AgEnD 自己判斷是否已有 Fleet 在執行"],
  [/AgEnD was not found: (.+) did not answer\. Is AgEnD installed\?/, "找不到 AgEnD：$1 沒有回應。AgEnD 安裝了嗎？"],
  [/AgEnD's entry, as the configuration names it, is not there/, "設定裡指定的 AgEnD 程式不存在"],
  [/AgEnD's Node cannot be found on disk/, "在磁碟上找不到 AgEnD 的 Node"],
  [/The start command could not be run/, "無法執行啟動指令"],
  // A stop that was refused or did not work
  [/The fleet is still running after it was asked to stop/, "已要求停止，但 Fleet 仍在執行"],
  [/The fleet changed while it was being stopped, so nothing was sent/, "停止的過程中 Fleet 有變動，所以沒有送出任何要求"],
  [/The stop command failed/, "停止指令失敗"],
  // A sign-in that failed
  [/The fleet refused the sign-in request \(HTTP (\d+)\)/, "Fleet 拒絕了登入要求（HTTP $1）"],
  [/The fleet did not answer the sign-in request \(([A-Za-z]+)\)/, "Fleet 沒有回應登入要求（$1）"],
  [/The program answering on the fleet's address could not be confirmed to be this fleet, so no sign-in was asked for/, "無法確認在 Fleet 位址回應的程式就是這個 Fleet，所以沒有要求登入"],
  [/The fleet's web token cannot be read\. Is the fleet running\?/, "無法讀取這個 Fleet 的 web token。Fleet 有在執行嗎？"],
];

/** A reason in the window's language. `lang` is the strings table's own tag. */
export function localizeReason(reason: string, lang: string): string {
  if (lang !== "zh-TW" || reason === "") return reason;
  let text = reason;
  for (const [english, chinese] of ZH_TW) text = text.replace(english, chinese);
  return text;
}
