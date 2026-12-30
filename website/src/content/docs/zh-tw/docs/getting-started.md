---
title: 快速開始
description: 安裝 AgEnD、接上 bot，用手機跑第一個 agent。
---

AgEnD 把你的 AI coding agent 變成系統服務，放進 Telegram 或 Discord。一個 bot、一個專案一個 agent，全部從手機操作。

[在 Windows 上執行 Agent](../windows-runtime/)

## 環境需求

- Node.js 和 npm。在 macOS（11 以上）和 glibc 2.28 以上的 Linux（x64 或 arm64）上，AgEnD 會安裝並使用自己的 Node 22，不論執行 npm 的是哪個 Node。其他環境需要 Node 22.14+、23.6+ 或 24+。
- tmux：AgEnD 內建，不需要自行安裝
- 要從 Telegram 或 Discord 聊天：Telegram bot token（跟 [@BotFather](https://t.me/BotFather) 要）或 Discord bot token。沒有 bot 也能只用網頁儀表板，見[網頁使用說明](/AgEnD/zh-tw/docs/web-guide/)。
- 至少一個已安裝並登入的 AI coding CLI — 見[安裝後端](#安裝後端)

支援 macOS 和 Linux。不支援 musl Linux（例如 Alpine）與沒有 systemd 的 Linux 主機：AgEnD 也許裝得起來，但沒有測試過，也不保證能用。原生 Windows 支援是實驗性功能：可以使用 AgEnD 電腦的 Windows CLI 和已配對的 Windows 電腦（見**設定 → Runtime**）。否則請在 WSL 裡執行 AgEnD，[Windows 安裝指南](/AgEnD/zh-tw/install-windows/)會幫你設好。

## 安裝

```bash
curl -fsSL https://songsid.github.io/AgEnD/install.sh | bash
```

沒有 Node.js 或版本太舊時，會用 nvm 裝 Node.js 22，接著裝 tmux、裝 `agend`，然後提示你執行 `agend quickstart`。腳本在互動式終端機裡執行（不是透過管線）時，會詢問要不要直接開始。

在 Windows 上，改在 PowerShell 執行這一行。它會裝好 WSL 2 和 Ubuntu，在裡面裝 AI 後端和 AgEnD，再串接你的 bot。過程中會詢問一次系統管理員權限；WSL 需要重新開機時，重開後再執行同一行即可接續。詳見 [Windows 安裝指南](/AgEnD/zh-tw/install-windows/)。

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://songsid.github.io/AgEnD/install.ps1 | iex"
```

Windows 全新安裝要試用 beta：先在同一個 PowerShell 視窗執行 `$env:AGEND_VERSION = 'beta'`，再執行上面的安裝指令。也接受 `latest` 或完整版本號，例如 `2.4.0`。未設定時使用 latest；取得系統管理員權限和重新開機接續時都會保留選擇。已安裝的 AgEnD 請用 `agend update --beta`。

已經有 Node：

```bash
npm install -g --allow-scripts=@songsid/agend @songsid/agend
```

`--allow-scripts=@songsid/agend` 讓 npm 12 執行 AgEnD 的安裝步驟（檢查自帶的 Node）。npm 12 預設會略過套件的安裝腳本，略過後 AgEnD 無法啟動。舊版 npm 也接受這個參數，照常執行。

在 WSL 上，安裝腳本會避開 PATH 裡的 Windows `node.exe`。如果指令還是指到 Windows 的執行檔，在 `/etc/wsl.conf` 加上這段。設定在這個 Linux 下次啟動時生效；只想重新啟動這一個，就在 PowerShell 執行 `wsl --terminate <發行版名稱>`（裡面的 AgEnD 也會停止，回到 Linux 後執行 `agend start`）：

```ini
[interop]
appendWindowsPath=false
```

## 安裝後端

AgEnD 是驅動你本來就在用的 CLI。先裝一個並登入，再跑設定。

| 後端 | 安裝 | 登入 |
|---|---|---|
| Claude Code | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude` |
| OpenAI Codex | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex` |
| Kiro CLI | `curl -fsSL https://cli.kiro.dev/install \| bash` | `kiro-cli login` |
| Antigravity CLI | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy` |
| Grok Build | `curl -fsSL https://x.ai/cli/install.sh \| bash` | `grok` |
| Meta Muse Code | `mkdir -p "$HOME/.local/bin" && curl -fsSL https://api.meta.ai/muse-launcher.sh -o "$HOME/.local/bin/muse" && chmod +x "$HOME/.local/bin/muse" && MUSE_LAUNCHER_INSTALL=1 "$HOME/.local/bin/muse"` | `muse login` |
| OpenCode（1.x） | `curl -fsSL https://opencode.ai/install \| bash` | `opencode` |
| OpenCode 2 | 設定 → **AI 帳號與金鑰** 或 `/login opencode2`（`~/.opencode/agend-v2`） | 在 OpenCode 2 內設定供應商 |

往下走之前先確認你選的那個能用：

```bash
agend backend doctor claude-code
```

fleet 跑起來之後，也可以在聊天裡做這件事：在 General 用 `/login`，會安裝缺少的 CLI 並登入（Claude Code、Codex、Kiro CLI、Grok），不需要 SSH。OpenCode（1.x）、OpenCode 2 和 Muse 在那裡只能安裝，Antigravity 帳號在**設定 → AI 帳號與金鑰 → 帳號**連接。

## 設定

```bash
agend quickstart
```

它會先問你要怎麼使用 AgEnD：

- **1. Web only（只用網頁）**（預設——直接按 Enter）：不用 bot、不用 token。它會設定你的 AI coding CLI、你的第一個 agent（名稱，以及它自己的工作區或你指定的資料夾）和專案位置，寫好沒有聊天連線的 fleet，最後顯示 `agend web --code` 的裝置登入碼（或網址加上那個指令），讓你登入網頁儀表板。其他事情——更多 agent、排程、設定——都在那裡完成；之後也可以在設定裡加上 Telegram 或 Discord bot。接著會請第一個 Agent 簡短回答一句，它回答後才會顯示設定完成。
- **2. 接 Discord 或 Telegram bot**：照下面四步。

接 bot 時分四步：

1. 找出你已安裝的 AI coding CLI，有好幾個時讓你選。
2. 問你要用 Telegram、Discord 還是兩者都要。Discord 是內建的，不用另外裝東西。
3. 檢查你的 bot token。Telegram 會在你到群組裡傳 `/start` 後找出那個群組和你的 user ID。Discord 會列出 bot 所在的伺服器；如果它還不在任何伺服器，就請你貼上伺服器 ID。接著最多等 30 秒，從你在該伺服器或 bot 私訊送出的訊息偵測帳號，再請你確認顯示的 username 與 ID。偵測失敗或拒絕採用時，必須手動輸入有效的 17–20 位 user ID。另需 General 頻道 ID（開發者模式 → 複製 ID），並可選擇設定 ClassicBot。
4. 問你的專案放在哪裡。

它會寫好 `~/.agend/fleet.yaml`（存取權鎖定給你的 user ID），bot token 則寫進 `~/.agend/.env`。最後它會提議把 fleet 裝成系統服務並啟動，接著告訴你網頁儀表板在哪裡，再請第一個 Agent 簡短回答一句，它回答後設定才算完成。中途停止時，再執行一次 `agend quickstart`，就會從停下的地方繼續，並保留你的回答。

逐步的 bot 設定教學：[Telegram](/AgEnD/zh-tw/setup-telegram/)、[Discord](/AgEnD/zh-tw/setup-discord/)。

之後要在現有設定加第二個平台或 Discord persona bot，再跑一次 `agend quickstart`；加上第二個平台時，它會詢問是否為該平台建立專屬的 General。要讓更多人使用 bot，請在儀表板的「設定 → 聊天與連線 → 該 bot → **允許使用者**」新增。把使用者加進這份名單，也會讓對方能在這個連線上使用 Fleet 管理指令。

想用手機設定而不是在終端機設定，見 [`agend setup --tunnel`](/AgEnD/zh-tw/docs/cli/#web-儀表板)。設定頁（`agend setup`）也有 **Web only (no bot)**：不用 token，只寫入第一個 agent，其餘都在網頁儀表板完成。用 Telegram 或 Discord bot 時，你設定的第一個 agent 若工作目錄留空，就是 fleet 的 General，會在聊天的 General topic 或頻道回覆；填了目錄時它是那個專案的 worker，fleet 會自己另外建立 General。

## 啟動 fleet

如果 quickstart 已經裝好系統服務，fleet 已經在跑了。否則：

```bash
agend start
```

`agend start` 會啟動整個 fleet。要只啟動一個 instance，請用 `agend fleet start <name>`。

要讓它重開機後也活著，裝成系統服務：

```bash
agend install
```

## 送出第一則訊息

在 **General** topic（Telegram）或 General 頻道（Discord）傳一則訊息。General 會把它路由給該處理的 agent，也能為你的專案建立新的 agent。之後每個 agent 各有自己的 topic 或 thread。

ClassicBot 可以把 agent 掛到其他任何頻道。Discord 上用 `/start` 在那裡開一個 agent、`/chat <訊息>` 跟它說話、`/stop` 結束它。在 Telegram 群組裡，由 ClassicBot 管理員用 `/start@YourBot` 開啟。其他人在不在 ClassicBot 名單上的新 server、群組或私人對話開啟時，會先在 General 請你核准。

## 打開網頁儀表板

fleet 也會在 `http://localhost:19280/` 提供儀表板。裡面有和你的 bot 一樣的對話、列出所有在等你處理的事的 **等你處理** 清單，還有設定頁，可以新增 bot、agent 或 token。

登入用的是一次性裝置登入碼，不是帶著密碼的連結。兩種方式都能拿到：

```bash
agend web          # 在 AgEnD 電腦上：印出裝置登入碼並打開登入頁
agend web --code   # 只印出來
```

或在 General 傳 `/web`（fleet 管理員）。bot 會私訊給你連結和裝置登入碼。手機連不到 AgEnD 電腦時，也可以選臨時公開連結。裝置登入碼只能用一次、5 分鐘內有效。直接連到儀表板的登入預設維持 48 小時。透過公開連結的登入最多維持 8 小時（閒置 30 分鐘），連結關閉時也會結束 — 用自己的網域可以更久（`web.session.public_link`）。

儀表板只聽 `127.0.0.1`。要用手機開啟，以及登入期限和登出，見[網頁使用說明](/AgEnD/zh-tw/docs/web-guide/)。

在 AgEnD 電腦完成新設定後，儀表板會顯示「完成設定」的三個步驟：**準備 AI 工具**（或**登入 AI 工具**）、**建立第一個 Agent**，以及**得到第一個回答**（按「現在就問」）。按「稍後」會把卡片從聊天隱藏，之後隨時可以到「設定 → AI 帳號與金鑰」繼續完成。收到第一個回答後，卡片會變成「設定完成」，提供幾個輕點就能試的 General 範例，直到你按「關閉」。

如果都沒有回應，先看 fleet 的狀況：

```bash
agend health
```

## 更新

在 General 或任何網頁聊天傳 `/update`（fleet 管理員），或在主機上執行。儀表板也會有 **Update now** 橫幅，**設定 → 更新** 可以 **Check for updates**。

```bash
agend update
```

它會留在你安裝的頻道（beta 就留在 beta），安裝新版、檢查它，然後重啟 fleet。使用預設 npm 設定時，沒有網路的更新約一分鐘內就會停止，不做任何變更。從 2.4.x 升級，請先看[2.5 更新重點](/AgEnD/zh-tw/docs/whats-new/)。從 2.3.x 升級，請先看[2.4 更新重點](/AgEnD/zh-tw/docs/whats-new-2-4/)。從 2.2.x 升級，請先看[從 2.2 升級到 2.3](https://github.com/songsid/AgEnD/blob/main/docs/upgrade-2.3.zh-TW.md)和[2.3 更新重點](/AgEnD/zh-tw/docs/whats-new-2-3/)，裡面有 root 與 WSL 類主機的說明：那裡的 `agend update` 需要設定 `XDG_RUNTIME_DIR`。從 2.1 升級，請先看[從 2.1 升級到 2.2](https://github.com/songsid/AgEnD/blob/main/docs/upgrade-2.2.zh-TW.md)。從 2.1.0–2.1.11 升級，或主機沒有 AgEnD 內建的 Node 時，請改照它的手動步驟。

在 Windows 上，桌面捷徑 **AgEnD 儀表板**（打開儀表板並帶入裝置登入碼）和 **AgEnD 重新啟動**（先詢問再重啟）是由 Windows 安裝程式建立的。如果你是之前安裝的，再貼一次 [Windows 一行安裝指令](/AgEnD/zh-tw/install-windows/)：它會偵測到 AgEnD 已經裝好，只提供新增或更新捷徑。也可以在 WSL 裡執行 `agend shortcuts`。在還沒有捷徑的 WSL 終端機裡執行 `agend update` 之後，會出現一行提示，只會出現一次；除非你自己執行上面其中一種方式，否則不會在桌面上放任何東西。如果是 `agend` 指令本身不能用了（例如更新中途被打斷，出現 `agend: command not found`），同一行指令也會就地修復，保留 fleet 的設定和資料，不會再問任何設定的問題。

如果更新進行到一半時機器停止（斷電或作業系統強制重新開機），之後服務起不來（systemd 回報 `status=203/EXEC`，或 npm 全域目錄下 `@songsid/agend` 的檔案都是 0 bytes）：先執行 `systemctl --user reset-failed com.agend.fleet`，再執行一次安裝指令（或只執行安裝程式：`npm exec --yes --package @songsid/agend@<版本> -- agend-install`；直接 `npm install -g` 在這裡可能以 `ENOTEMPTY` 失敗）。安裝程式會先把 npm 移到旁邊、仍然完整的那份（`@songsid/.agend-…`）放回去，再安裝並啟動服務；若 fleet 仍未執行，執行 `agend restart`。設定與資料都會保留。

## 下一步

- [網頁使用說明](/AgEnD/zh-tw/docs/web-guide/) — 登入、用手機開啟、登出
- [功能](/AgEnD/zh-tw/docs/features/) — fleet 能做什麼
- [CLI 參考](/AgEnD/zh-tw/docs/cli/) — 所有指令
- [設定](/AgEnD/zh-tw/docs/configuration/) — `fleet.yaml` 完整參考
