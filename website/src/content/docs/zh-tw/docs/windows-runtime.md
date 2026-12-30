---
title: 在 Windows 上執行 Agent
---

<!-- Generated from docs/windows-runtime.zh-TW.md by scripts/build-site-docs.mjs. Edit that file, then run the script. -->

先決定 Agent 要使用哪台電腦的檔案和 CLI 帳號。在 WSL 執行 AgEnD 時，「使用 AgEnD 電腦 Windows 上的 CLI」會使用同一台電腦 Windows 端的 CLI。若檔案在另一台 Windows 電腦，請啟用配對，在那台電腦安裝 Runtime。兩種方式都由原本的 Fleet 保管儀表板、對話與管理權限，預設都關閉。

## 使用 AgEnD 電腦

Windows Runtime 為實驗性功能。本機 Windows CLI 與配對各有獨立開關，請依 Agent 實際執行的位置啟用。

先安裝 Windows 版 Node.js，並以執行 Agent 的 Windows 使用者登入支援的 CLI。管理員在本機儀表板開啟「設定 → Runtime」，啟用「使用 AgEnD 電腦 Windows 上的 CLI」並確認。在「AgEnD 電腦」卡片開啟 CLI 診斷，手動偵測 Windows CLI，核對版本和登入狀態，再建立使用 Windows 工作資料夾的 Agent。關閉此設定會停止本機進行中的 Windows 工作。

## 連接另一台電腦

無論使用 PowerShell 或 ZIP，請先在要連接的電腦安裝 支援的 Windows 版 Node.js（22.x 需為 22.14 以上，23.x 需為 23.6 以上，或使用 24 以上版本）。

1. 在「設定 → Runtime」開啟「允許其他 Windows 電腦配對」，按「連接電腦」。請填入另一台電腦能連到的 Fleet HTTPS 位址。若使用該電腦上的本機通道，才可填回送 HTTP 位址。
2. 在「Windows（PowerShell）」分頁複製一次性安裝指令，以已登入 CLI 的 Windows 使用者執行。指令會檢查安裝腳本的雜湊，並透過短效且限用一次的 token 直接連線。請妥善保管整行指令。
3. 若採手動 ZIP 安裝，請下載畫面上提供的 ZIP，在 Windows 解壓縮並執行 `connect-agend.bat`，從 Fleet 儀表板的「手動選項」取得一次性配對碼，再依提示輸入。確認 Runtime 視窗與「設定 → Runtime」顯示的配對指紋一致後，再核准這台電腦。若要求不是你發起的，請拒絕。
4. 選擇已連接的電腦卡片，更新 CLI 清單，並在建立 Agent 時選擇該電腦。工作資料夾與具名帳號都留在那台電腦。離線時卡片會顯示上次的清單；待重新連線後再派工作。

<img src="/AgEnD/assets/windows-runtime/approval.zh-TW.png" width="1366" height="846" alt="手動配對的核准視窗，顯示範例電腦和要與 Windows 終端機核對的指紋。" loading="lazy">

## 更新、復原與撤銷

以一行指令安裝、由 Fleet 管理的 Runtime 會向配對的 Fleet 檢查更新，驗證套件並等到閒置才切換版本。若在啟用前失敗，會回到先前已驗證的程式。請先查看「更新失敗」與「等你處理」的說明。ZIP 或非受管安裝可能需要從電腦卡片取得重新安裝指令；保留原本的設定檔資料夾，修復後即可沿用既有配對。

短暫斷線時，Runtime 會重新連線並回報執行狀態。若當機後工作顯示狀態不明，先在 Windows 確認處理程序已停止，再執行復原；復原會解除封鎖，不會重送原本的提示。要停用該電腦，先在「設定 → Runtime」核對電腦名稱與指紋並撤銷配對，再停止或中斷該電腦的 Runtime。
