---
title: 網頁使用說明
description: 登入 AgEnD 網頁儀表板、用手機開啟，以及登出。
---

Fleet 會在 AgEnD 電腦上提供網頁儀表板。網頁聊天和你在 Telegram 或 Discord 的聊天是同一段對話。完全沒有聊天 bot 的 fleet，也可以只用儀表板操作。

[儀表板的存取與日常操作](../dashboard-access/)

## 登入

在 General 傳 **`/web`**（fleet 管理員），再按登入按鈕：

- **💻 AgEnD 電腦登入（取碼）**：用 AgEnD 電腦本身的瀏覽器開啟。
- **🌐 其他裝置登入（臨時公開）**：用手機或其他電腦開啟。請先看[用手機開啟](#用手機開啟)。

bot 會私訊給你連結和裝置登入碼；裝置登入碼不會出現在 General。打開連結、輸入裝置登入碼即可。裝置登入碼只能用**一次**、**5 分鐘**內有效，而且只有最新的一組有效。

在 Telegram，你要先開過和 bot 的私訊，它才能傳訊息給你。如果傳不到，按**開啟私訊**，在 Telegram 按**開始**，再在那裡選登入按鈕。

**沒有聊天 bot？** 在 AgEnD 電腦上執行：

```bash
agend web          # 印出裝置登入碼並打開登入頁
agend web --code   # 只印出來
```

如果瀏覽器沒有打開（伺服器，或沒有瀏覽器的 WSL），請用它印出的登入頁和裝置登入碼。Windows 上點桌面的 **AgEnD 儀表板** 捷徑，會開啟登入頁並帶上新的裝置登入碼。裝置登入碼無效或已失效時，AgEnD 電腦上的登入頁也會指向這個捷徑。

## 在對話中

開啟輸入框下方的「專注」，就能隱藏工具步驟和 Agent 之間的往來。這個瀏覽器的所有對話和分頁都會沿用這項選擇。按「顯示全部」就能再看到隱藏的內容。開啟時，對話最上方會浮著「只顯示給你的訊息 · 已隱藏 N 則」列，它會跟 ↓「最新」按鈕一起出現、一起淡出，不會推動訊息。列還在時仍可按「顯示全部」。

已驗證的管理員可在本機非 Windows Agent 的對話中選「📎 → 傳送機密」。無法附加檔案時，請按鑰匙按鈕。填好名稱，把內容貼進遮罩欄位（可以是多行），再選擇等級：「機密」是 Agent 可以讀取，「極機密」是 Agent 只能使用、不能讀取。AgEnD 會加密機密，並存放在 Agent 工作區之外，Agent 會收到名稱和使用方式。只有儲存極機密的人能在之後允許 Agent 讀取，位置在這個 Agent 的「設定 → 工作目錄 → 機密」。Discord 和 Telegram 會引導你開啟這個網頁表單。

「high（預設）」表示這個 Agent 沒有指定推理強度，CLI 回報目前使用 high。你指定的強度會優先顯示。支援推理強度的 Agent 在你未指定、CLI 也未回報時會顯示「auto」。

側欄、聊天標題列和「Fleet 概覽」都會顯示每個 Agent 用的 CLI，點聊天標題列上的 CLI 就能切換。手機上，Agent 名稱旁會改成小的 CLI 圖示，點一下就能看到 CLI 和模型。精簡 Agent 清單中沒有資訊可顯示的列會顯示「無資訊」，讓每一列的 CLI 圖示都在同一欄。側欄底部的一列放搜尋框和篩選按鈕，「狀態」和「CLI」收在它的選單裡，按鈕上的數字顯示選了幾個。手機上排序和「+」也在這一列。

一則訊息最多可以附 100 個檔案，可以按 📎、貼上或拖進來。預設每個檔案上限 50 MB，每則訊息合計上限 100 MB。沒有送到 Agent 的訊息會顯示「沒有送到」並附上「重新傳送」。

Agent 工作時，輸入框上方那一列會顯示。只有 Agent 已暫停、已停止、已當掉、啟動中或等待啟動時，聊天標題列才會顯示狀態。

HTML 預覽的工具列寬度足夠時會和標題排在同一列。面板較窄時，點「⋯」可查看其他選項。

刪除 Agent 時，如果它自己的 worktree 有尚未提交的變更，刪除對話框會說有幾項，刪除就會捨棄這些變更。分支和已提交的內容一律保留。開啟對話框後檔案又有變動時，AgEnD 會保留 Agent，請你再次確認變更。

儀表板只在必要時重新載入新版本：閒置的分頁會在你離開時自動更新，重新載入會保留未送出的訊息，附加了檔案時會先問你。訊息、工作列和確認卡現在會平順地出現與收合。開啟系統的「減少動態效果」時，這些變化會立即完成。

開啟 **⋯ → 檔案與變更** 可以唯讀檢視 Agent 的工作資料夾。在 **比較起點** 選擇尚未提交的變更、這個任務開始以來或相對 `origin/main` 的全部分支變更，對變更的行、整個檔案或整體變更留言，再按 **送出留言** 整理成一則聊天訊息送給 Agent（不會送到 GitHub）。也可以選 **沒問題** 用聊天訊息交代下一步。在手機上，長行會自動換行，點一下有變更的行就能一邊看程式碼一邊留言，審查列會留在底部。

## 常用訊息

在「常用訊息」儲存常傳的訊息：Agent 的常用訊息在它的「設定 → 基本資料」，團隊的在「Fleet → 團隊 → 編輯」。它們會在網頁聊天中該 Agent 的輸入框上方排成一排，輕點一下就能傳送，放不下時可以左右滑動。每個清單預設最多 3 則，管理員可以在「常用訊息」旁設成 1 到 10 則。在 Telegram，bot 在 Agent 主題下一次發訊息後，常用訊息會以按鈕顯示在輸入框下方。在 Discord 輸入 `/q` 再選擇即可。

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/web-guide/quick-replies.zh-TW.png" width="1020" height="166" alt="訊息輸入框上方有三則常用訊息排成一排。" loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/web-guide/quick-replies-dark.zh-TW.png" width="1020" height="166" alt="訊息輸入框上方有三則常用訊息排成一排。" loading="lazy">
</p>

## 子主題

可以把對話分出一個子聊天：在訊息上選「從這裡開子主題」，或在聊天標題列按「新增子主題」。填好「標題」和選填的「說明」，再按「開始」。

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics.zh-TW.png" width="326" height="236" alt="側欄裡的 Agent「Web dev」，下方是它的兩個進行中的子主題。" loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics-dark.zh-TW.png" width="326" height="236" alt="側欄裡的 Agent「Web dev」，下方是它的兩個進行中的子主題。" loading="lazy">
  <img class="dark:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics-menu.zh-TW.png" width="326" height="236" alt="這個 Agent 的「⋯」選單，裡面有「收合子主題」。" loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/whats-new-2.5/sub-topics-menu-dark.zh-TW.png" width="326" height="236" alt="這個 Agent 的「⋯」選單，裡面有「收合子主題」。" loading="lazy">
</p>

- 子主題是這個 Agent 的副本，有自己的 worktree 和分支（Agent 的資料夾不在 git 裡時，則是自己的資料夾）。沒有指定專案資料夾的 Agent 也能開子主題。資料夾還沒有 Git 提交紀錄時，子主題會有自己的空資料夾，有提交紀錄時則從 Agent 目前的提交開始。它從最近的訊息和你的說明開始（Agent 提議開的子主題則從 Agent 的摘要開始），設定沿用原本的 Agent。
- 進行中的子主題會直接列在側欄所屬 Agent 下方，沒有列內的展開鍵，狀態點和未讀藍點都保留。要收合或展開，請開啟該 Agent 的「⋯」選單，選擇「收合子主題」或「展開子主題」。
- 按「封存子主題」時，會先請子主題為原本的 Agent 寫一份結論。結論沒有寫完時，會直接封存子主題。資料夾和分支都會保留，按「重新開啟」就能繼續。閒置的子主題會在 2 小時後暫停（傳訊息就能喚醒），7 天沒有活動會封存且不寫結論。閒置 6 天時，子主題的聊天會收到一次提醒，附上「保持開啟」和「立即封存」。「保持開啟」也在它的「⋯」選單裡，開啟後不會因為閒置而封存或刪除，但仍會暫停，也仍計入下面的上限。封存的子主題通常在 30 天沒有活動、且封存滿 7 天後才會刪除。原本的 Agent 已不存在的子主題，以及每個 Agent 超過最近 20 個的封存，可能會更早清除。資料夾有未提交的變更時，不會用這種方式清除。有尚未提交的變更時會先問你，而且只有你本人可以捨棄變更。
- Agent 也可以提議開子主題，要等人按「開始」才會開（Fleet 管理員也可以在 Agent 的 Discord 頻道按「開始」或「先不要」）。Agent 的 Discord 文字頻道開啟「Web 同步」時，新的子主題可以用「分享到 Discord」開成公開討論串（看得到該頻道的人都能閱讀），訊息和回覆會雙向同步。Fleet 管理員也能在 Agent 的 Discord 文字頻道，或在 Bot 所屬伺服器的 ClassicBot 房間用 `/subtopic` 開子主題，頻道要先開啟「Web 同步」。ClassicBot 房間也支援子主題，並遵守房間的聯絡規則。每個 Agent 最多 6 個進行中，每個 Fleet 最多 30 個。訪客無法開啟子主題。

## 等你處理

「等你處理」列出所有在等你的事。它在側欄上方。用手機時，請按底部的「待處理」分頁；在 Agent 的聊天裡，則按「⋯ → 待處理」。

- 「知道了」會隱藏提醒，內容改變時會再次顯示。需要決定的項目按「標為已讀」後，不再計入你的未讀數，項目和按鈕仍會保留。
- 無法確認是否送達的訊息會依 Agent 彙整。按「全部確認」會確認這一組列出的訊息，之後才出現的會留在清單上。
- 用量已達上限的 Agent 會依帳號合併成一行。可以展開看是哪些 Agent，按「知道了」就先收起來，狀態有變化時會再出現。
- 「訊息送不到這個 Agent」表示 Agent 看起來閒置，但 AgEnD 無法確認它可以接收，訊息已經等了超過 10 分鐘。請打開這個 Agent 的「檢視」，看看畫面上停在什麼地方。如果項目一直沒有消失，請重新啟動這個 Agent。
- AgEnD 暫停的危險指令會顯示「危險指令已暫停：請檢查」。
- 安裝成 App 後，儀表板圖示會顯示「等你處理」的項目數，Hub 圖示會顯示你的未讀訊息數。數量歸零時，數字標記會消失。

## 用手機開啟

儀表板只在 AgEnD 電腦上監聽（`127.0.0.1`），所以手機打不開 💻 的連結。**🌐 其他裝置登入（臨時公開）** 會透過 Cloudflare 開一個臨時公開連結：

- 按下去之前，什麼都不會公開。用自己的網域並開啟「AgEnD 啟動時重新開啟公開連結」時，重新啟動後也會自行開啟。
- TLS 由 Cloudflare 處理，Cloudflare 看得到流量。連結打開的是登入頁，**能做什麼取決於登入的身分**：Fleet 管理員可使用儀表板的管理功能，包括終端機、檔案與設定，但少數操作須在 AgEnD 電腦上或從儀表板本身的網址進行；訪客（須開啟訪客登入）只能使用訪客權限允許的聊天。不要轉傳連結或裝置登入碼。
- 連結 **2 小時**後自動關閉（可在設定改成 1–480 分鐘）。用自己的網域（具名 Cloudflare tunnel，`web.public_link.hostname`）時，網址每次都相同，連結最長可以開到 7 天，或直到你關掉為止。要提早關閉，按私訊或新的 `/web` 選單裡的**關閉公開連結**，或傳 `/web revoke`。
- 透過它的每一次登入都會在 General 通知。

公開連結關閉時（`web.public_link.allow_public: false`）不會有這個按鈕。這時請用你自己管理的連線，例如 SSH port forward 或 Tailscale：見[從別的裝置連線](https://github.com/songsid/AgEnD/blob/main/docs/web-dashboard.zh-TW.md#從別的裝置連線)。

## 登入期限與登出

- 在 AgEnD 電腦上的登入維持 **48 小時**，閒置 48 小時也會結束。兩者都可以在**設定 → 存取與安全**修改。
- 透過公開連結的登入最多維持 8 小時（閒置 30 分鐘就結束），連結關閉時也會結束。用自己的網域時，`web.session.public_link` 可以延長（總共 1–168 小時，閒置 5 分鐘–24 小時）。
- 用 `/web` 裝置登入碼登入過的瀏覽器，下次登入頁會出現**傳一組新的裝置登入碼給我**，不用再回聊天室取碼。
- 側欄最下方改為「設定」寬按鈕在前，旁邊是「已登入」小按鈕。點「已登入」會開啟**登入狀態**選單，它會顯示你的角色，並有「**管理裝置**」連結，連到設定 → 存取與安全 → 裝置與登入。那張卡列出 fleet 已登入的裝置（每台都有**登出**），也有**全部登出**。

<p align="center">
  <img class="dark:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom.zh-TW.png" width="260" height="300" alt="側欄最下方：上面是篩選欄位，下面是「設定」寬按鈕，旁邊是登入狀態按鈕。" loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom-dark.zh-TW.png" width="260" height="300" alt="側欄最下方：上面是篩選欄位，下面是「設定」寬按鈕，旁邊是登入狀態按鈕。" loading="lazy">
  <img class="dark:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom-mobile.zh-TW.png" width="390" height="360" alt="手機上的同一個位置，篩選欄位旁邊有排序和 + 按鈕。" loading="lazy">
  <img class="light:sl-hidden" src="/AgEnD/assets/web-guide/sidebar-bottom-mobile-dark.zh-TW.png" width="390" height="360" alt="手機上的同一個位置，篩選欄位旁邊有排序和 + 按鈕。" loading="lazy">
</p>

看到不是你做的登入？讓所有瀏覽器登出：

| 在哪裡 | 怎麼做 |
|---|---|
| Telegram | `/web revoke` |
| Discord | `/web`，選 **`action: revoke`** |
| 瀏覽器 | 設定 → 存取與安全 → 裝置與登入 →**全部登出** |
| AgEnD 電腦 | `agend web-token rotate` |

## `/view` 預設公開

`/view` 會顯示每個 agent 的即時終端機、名單和用量。以 ACP 執行的 Agent 沒有終端機可以顯示。預設讀取它**不需要登入**（`web.view_access: open`）：連得到儀表板連接埠的人都能看你的 agent。只有你連得到的機器上沒問題；否則請要求登入：

```yaml
web:
  view_access: session
```

編輯 agent 的個人資料一定要登入；透過公開連結看 `/view` 也一定要登入。

## Windows（WSL）

AgEnD 在 WSL 裡執行。用 Windows 的瀏覽器開儀表板連結即可。

**只有在** Windows 打不開儀表板時（例如更新後），才需要確認是哪一邊有回應。先關掉儀表板分頁，再用同一個連接埠執行下面兩個指令：19280 是預設的 `health_port`，如果你改過，請換成你的。

```sh
# WSL 內
curl --noproxy '*' --max-time 5 -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:19280/health
```

```powershell
# Windows
curl.exe --noproxy "*" --max-time 5 -sS -o NUL -w "%{http_code}\n" http://127.0.0.1:19280/health
```

WSL 內 **200**、Windows **000**（完全沒有回應），指向 Windows 與 WSL 之間的轉送或連線問題，而不是儀表板登入的問題。一再重啟 fleet 不一定能修好。請保存兩邊的結果，以及 Windows 和 WSL 的版本，交給管理員。這段期間可以：

- 繼續用聊天；
- 或用 **🌐 其他裝置登入（臨時公開）** 從別的裝置登入；
- 或用你已經有的 SSH 連線進 WSL。

不要為了繞過它而把儀表板開放到網路上，或關掉登入。原因和管理員的處理選項見[完整說明](https://github.com/songsid/AgEnD/blob/main/docs/web-dashboard.zh-TW.md#windowswsllinux-有回應windows-卻連不到-dashboard)。

## 更多

其他內容（聊天、檔案、HTML 預覽、Fleet、等你處理和設定）見[網頁儀表板完整說明](https://github.com/songsid/AgEnD/blob/main/docs/web-dashboard.zh-TW.md)。
