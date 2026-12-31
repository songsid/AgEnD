# 已配對的 Windows Runtime：連接電腦與一行安裝

這一頁說明如何把另一台 Windows 電腦接上你的 AgEnD，以及 **Windows（PowerShell）一行安裝**。若要比較本機 Windows CLI 與另一台電腦上的 Runtime，請先看[在 Windows 上執行 Agent](windows-runtime.zh-TW.md)。

[English](remote-runtime.md)

預設的介面卡仍是逐則執行的 **exec**。2.3.5 alpha 系列中可選用的常駐 Codex／Claude 窗格，請見[Windows 常駐 Agent](windows-persistent-panes.zh-TW.md)。它的中斷、停止與撤銷規則，取代下面只適用於 exec 的生命週期。一般 runtime client 結束時，這些常駐窗格會保留。

配對的 Runtime 讓原生 Windows 電腦可以**向外**連到中央的 AgEnD coordinator。它從 2.4.0 起就在穩定版中，但仍是實驗性功能，預設關閉。該電腦回報已安裝的 coding CLI，並執行指派給它的 Agent。它自己的 CLI 登入、檔案系統、ADB 與序列埠裝置都留在那台電腦上。從另一台電腦開啟儀表板，並不能提供那個瀏覽器所在電腦的本機工具。

coordinator 仍然掌管共用的 Fleet、Agent 設定、任務看板、委派、聊天與權限。Runtime 掌管本機程序與有上限的執行日誌。Agent 固定在它所選的電腦上。電腦斷線時，絕不會自動把該 Agent 的提示改到另一台電腦重跑。

設計參考、原始碼審查範圍與隨附的授權聲明，記錄在 [Remote Runtime 來源說明](remote-runtime-provenance.md)。

## Runtime 版本回報

目前的 Runtime 在連線時會回報自己的套件版本、程式碼 Build ID、支援的協定版本與傳輸能力。開啟電腦卡片的**電腦資訊**選單即可查看。`agend-runtime --version` 會印出同一個安裝的資訊，不連線、也不讀取它的私人設定檔。`status --json` 則會把它和每個 profile 的狀態一起列出。

程式碼 Build ID 是對已安裝的固定 Runtime 模組（包括窗格輔助腳本）與套件版本做的雜湊。它用來區分同一個 alpha 版本號下不同的程式建置。它不是簽章，也不是可下載 ZIP 的 SHA-256，而且不包含使用者設定檔、CLI 安裝或 runtime 相依套件。不完整的程式安裝沒有 Build ID。無法讀取的套件中繼資料會保持未知，不會改用 coordinator 的版本。

不回報任何內容的舊版 Runtime 仍會以協定 v1 連線，並顯示**這個 Runtime 未提供版本資訊**。請替換一次可攜式程式資料夾（或再執行一次[一行安裝](#一行安裝windows-powershell)），然後重新連接既有的 profile，即可啟用版本回報。回報的能力不會授予任何權限。用舊版 client 重新連線，會清除先前連線的版本回報。

### 版本與這台 AgEnD 不一致

AgEnD 需要說得出自己支援的協定（目前是協定 1）、並提供 `exec` 能力的 Runtime。回報內容不符的 Runtime，是從另一個 AgEnD 版本安裝的，所以 AgEnD **會明確拒絕，而不是讓它連上後才出錯**：

- AgEnD 不會歡迎它、也不會派工給它。**設定 → Runtime** 的電腦卡片會維持離線，並說明它不相容、需要重新執行安裝指令。回報內容會保留，讓你看得到是哪個版本。
- Runtime 自己的視窗會以非零結束碼停止，並說：AgEnD 因為版本不相容而拒絕它，請**重新執行安裝指令**（設定 → Runtime → 連接電腦），然後用 `agend-runtime run` 重新啟動。配對會保留，不需要新的配對碼。
- 再次執行安裝指令，會把這台 AgEnD 的 Runtime 安裝在舊版**旁邊**，不會刪除或取代任何版本資料夾，所以正在執行的 Runtime 仍可繼續運作。`agend-runtime` 是在新版本完整就位後才改指向它。若你是用 ZIP 安裝的，請改從同一個頁面下載 ZIP。

什麼都沒回報的 Runtime（在有版本回報之前安裝的）不會被拒絕：它會顯示為舊版，並提示重新執行安裝指令。符合條件的受管理安裝，請見[自動更新 Runtime](#自動更新-runtime)。

## CLI 診斷（所選電腦）

在**設定 → Runtime** 中，主機的 Windows 安裝與已核准的配對電腦會使用同樣的電腦卡片。每張卡片顯示偵測到的 CLI、版本與登入狀態。在卡片上按 **CLI 診斷**，會開啟固定於該電腦的對話框。配對電腦的診斷也能在 coordinator 沒有本機 Windows CLI 支援時使用。

開啟對話框只會讀取已儲存的清單。**偵測 Windows CLI** 會明確地只重新整理該電腦。展開某個 CLI 列即可看到執行檔路徑與回報的模型。展開**測試 CLI** 可看到選用的一次性任務表單與結果。在測試啟動前它預設收合。關閉對話框不會取消已送出的工作。重新開啟同一台電腦即可讀取任務狀態。工作資料夾、模型與草稿在每台電腦之間各自分開。離線電腦會顯示已儲存的清單，並停用偵測與派工。撤銷永遠不會把診斷移到另一台電腦。

測試任務使用既有的逐則執行協定與任務日誌。尚未確認的回應會保持可見，並阻擋另一個任務，直到 Runtime 核對完結果為止。重新開啟面板絕不會重送請求。

## 連接電腦

1. 在 **設定 → Runtime** 開啟 **允許其他 Windows 電腦配對**（`fleet.yaml` 的 `runtimes.remote_runtime: true`，預設關閉）。開啟時需要 Fleet 管理員確認，不必重新啟動。AgEnD 電腦仍是你的 Fleet。另一台電腦只執行一個小 runner，不會執行 Fleet。即使 AgEnD 電腦是沒有 Windows 互通功能的 Linux 電腦，遠端 Windows Agent 也能運作。**使用 AgEnD 電腦 Windows 上的 CLI**（`runtimes.windows_cli`）是另一個開關，管的是那台電腦自己的 Windows CLI。
2. 按 **連接電腦**，在步驟 1 確認 **AgEnD 位址**：必須是另一台電腦連得到的位址。遠端位址必須是 HTTPS。只有 `localhost` 這類本機位址可用 HTTP（例如 SSH 轉發）。頁面一開始會帶入瀏覽器的來源。除非另一台電腦有回送通道，否則請把 localhost 換成你既有、可連到的 HTTPS 來源。這不會設定 proxy，也不會改變網路存取。
3. 在位址下方的分頁選擇安裝方式：
   - **Windows（PowerShell）**：複製**一次性安裝指令**（內含頁面上顯示的腳本 SHA-256，先檢查、相符才執行，並帶著一個短效、只能用一次的 token），在**任何一台** Windows 電腦的 PowerShell 貼上，或交給在那台電腦上執行的 AI agent。它會安裝 Runtime 並直接連線：不用配對碼，也不用另外核准。token 是什麼、允許什麼，請見[一次性安裝指令](#一次性安裝指令不用配對碼不限電腦ai-agent-也能用)。配對碼放在**手動選項**裡。
   - **其他安裝方式（ZIP）**：按一下「下載 Runtime 給其他電腦（ZIP）」，把 ZIP 傳到另一台 Windows 電腦並解壓縮，再雙擊 `connect-agend.bat`。這個已驗證身分的下載會在 `agend-server.json` 中附上審查過的公開伺服器 origin，並包含 `connect-agend.bat` 啟動器。ZIP 內不含配對碼、瀏覽器 token 或機器憑證。位址是以 JSON 讀取，絕不會插入批次指令中。
4. 在已安裝並登入各 CLI 的 Windows 使用者底下執行。兩種方式都需要受支援版本的 Windows Node.js。Runtime 會在連線前印出目的位址。
5. 用**一次性安裝指令**時，不用輸入任何東西，也不用核准：電腦加入後會出現在「已連接的電腦」，並有通知。用 ZIP，或「手動選項」裡的配對碼做法時，第一次連線要輸入頁面上的**一次性配對碼**，比對 Runtime 視窗與頁面上的**配對指紋**，再在 AgEnD 核准這台電腦（會跳出核准對話框，見[核准要求配對的電腦](#核准要求配對的電腦)）。配對碼只在終端機輸入，不會出現在任何指令裡。產生配對碼、產生安裝指令和核准電腦，都需要管理員的 session（cookie 與 CSRF），也就是頁面上的「連接電腦」和「核准電腦」按鈕。透過公開連結時，必須是已驗證的管理員（#6243）。只帶 `X-Agend-Token` 標頭的請求會被拒絕（#3327，見[威脅模型](SECURITY.zh-TW.md#威脅模型)）。

   比對 Runtime 終端機中印出的**配對指紋**與電腦卡片上的指紋，再於 AgEnD 核准。之後 Runtime 會移到背景，視窗可以關閉（加上 `--foreground` 可讓它留在視窗中）。

   如果 AgEnD 結束了連線（電腦已被撤銷或無法辨識、另一個 Runtime 接管了同一組配對，或 AgEnD 拒絕了某則訊息），在視窗中的 Runtime 會保持開啟、顯示原因與下一步，結束碼為非零。在背景的 Runtime 會把原因寫入 log（`agend-runtime logs`）然後結束。只有按 Ctrl+C 或 `agend-runtime stop` 才是無聲結束。若訊息顯示 profile 仍保有另一組配對未完成的工作，請確認那項工作啟動的 CLI 都已停止，依訊息刪除 profile 資料夾中的 `jobs.json`，然後重新配對。已配對到同一個 origin 的既有 profile 會直接重新連線，不再要求另一組配對碼。已配對到其他 origin 的 profile 絕不會被重用，也不會送到新的伺服器。使用連線就緒的 ZIP 時，`connect-agend.bat` 會保持該 profile 不動，並在 `%USERPROFILE%\.agend-runtime\profiles\<host>-<port>` 下配對另一個獨立的 profile。從該資料夾執行同一個 bat，以及 `run`、`status`、`rotate`、`disconnect`，都會找到它。沒有 `agend-server.json`，或你自己用 `--profile DIRECTORY` 或 `AGEND_RUNTIME_HOME` 指定（它們永遠優先）時，指令會失敗並列出兩個位址。請用單獨的 `--profile` 保留兩者，並在之後每次 `run`、`status`、`rotate`、`disconnect` 都傳入同一個 `--profile`。
6. 在設定中，需要時明確偵測這台電腦的 CLI 清單。只是連線不會啟動任何 CLI 偵測。

手動連線指令仍可在**手動連線指令**下使用：

```powershell
.\agend-runtime.cmd connect --server https://your-agend-host --name "Windows desktop"
```

`run` 仍會重新連線已儲存的 profile。連線預設值絕不會取代它的憑證，也不會把它改指向另一台伺服器。沒有 `agend-server.json` 的通用套件，仍支援明確的 `--server` 指令。連線就緒的下載使用管理員 POST，並受既有的同源與 CSRF 保護。GET 下載網址不能夾帶呼叫者選定的伺服器。

從設定下載 ZIP，需要直接連到的儀表板上的管理員 session，或透過固定連結的已驗證管理員。透過固定連結時要填入 AgEnD 電腦的位址，不接受連結自己的位址，因為 Runtime 會直接連接。臨時連結不提供下載。上面的一行安裝路徑是獨立、公開且唯讀的。ZIP 內含程式資產、授權聲明，以及連線就緒下載時管理員選定的公開伺服器 origin。它不含配對碼、機器憑證、CLI 登入或工作區。若安裝的 runtime 資產遺失，請更新或重新安裝 AgEnD 後重試。開發者也可以在一般 TypeScript 建置之後執行 `npm run build:runtime`，然後搬運產生的 `.artifacts/runtime-bundle` 資料夾。

關閉開關會立即阻擋新工作，並保留電腦核准。常駐窗格會透過已確認的自有清理流程排空。離線或未確認的結果會保持暫停。**每台 Windows 電腦同時執行的 Agent 數**（`runtimes.max_agents_per_machine`，1–16，預設 4）會分別限制每台電腦。把它調低會阻擋新的啟動，但不會停止既有的 Agent。

環境變數 `AGEND_REMOTE_RUNTIME` 仍會覆寫這個設定：`1` 強制開啟，`0` 強制關閉（設定頁會顯示「由環境變數設定」，無法變更）。其他任何值或沒有設定時，由設定頁決定。

## 核准要求配對的電腦

有電腦要求配對時（ZIP，或「手動選項」裡的配對碼），**設定 → Runtime** 會在要求出現後約五秒內自己跳出核准對話框：電腦名稱、主機名稱、平台、要求時間，以及**大字顯示的配對指紋**，請和那台電腦終端機上的指紋比對。它是卡片上「核准」的捷徑，決定本身沒有放寬：

- **核准**會帶著指紋送出，對話框出現後的前一秒保持停用，所以已經在路上的點擊不會落在它上面。焦點不會落在任何按鈕上，所以按 Enter 不會核准。沒有指紋時一律停用。
- **拒絕**會丟掉這個要求，不再多問一次。它只對**仍在等待**的電腦有效：如果那台電腦剛被核准（在另一個分頁，或被另一位管理員），伺服器回 409，不會撤銷任何東西，頁面會說「已經被處理」並重新讀取清單。被拒絕的電腦不會留下「已撤銷」的卡片。
- **稍後**、Esc、點背景和 × 都只是關掉對話框。按過稍後的電腦**不會再自動跳出**，就算之後又有別台電腦出現也一樣（新出現的那台會單獨跳出）。它仍在電腦清單上方的提示條（「有 N 台電腦等待核准」，按「檢視並核准」會捲到第一台並打開對話框）和自己的卡片上。等待核准的電腦排在清單最前面，由舊到新。
- 同時有好幾台在等時，一次顯示一台（「第 1 台，共 2 台」）。對話框開著時才出現的電腦會加進它的清單。對話框不會蓋在其他已開啟的對話框上（重新命名、診斷、確認視窗），會等它關掉再跳。
- 要求在配對碼到期時一起到期（配對碼產生後十分鐘。Runtime 也在那時停止等待）。已過期的要求不會跳出對話框，也不計入「等待核准」：它的卡片會說明要在那台電腦重新執行連線指令，沒有「核准」，按「拒絕」可以清掉。
- 同名的電腦會標示 **#1**、**#2**（依要求時間）、配對或要求的時間和識別碼前 8 碼，並提示可以重新命名。如果已有同名的已配對電腦，對話框也會說明，這就是同一台電腦配對兩次的樣子。電腦的名稱和主機名稱一律當成文字顯示，不會被當成標記。

用一次性安裝指令加入的電腦不會經過等待，所以不會跳出這個對話框：它會改成顯示**有新電腦透過安裝指令加入**的通知，那是頁面上的一則通知（附**撤銷**和**關閉通知**），不是第二個彈出視窗。只有「設定 → Runtime」這一頁會跳出對話框。

## 一行安裝（Windows PowerShell）

**設定 → Runtime → 連接電腦 → Windows（PowerShell）** 會顯示一行指令，其中帶入你在步驟 1 確認的位址。在另一台 Windows 電腦的 PowerShell 貼上它，並以安裝了 CLI 的 Windows 使用者身分執行。不需要系統管理員權限。

```powershell
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072; $agend = 'https://your-agend-host'; $s = $null; $h = $null; $s = (iwr "$agend/runtime/install.ps1" -UseBasicParsing).Content; $h = (-join ([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($s)) | % { $_.ToString('x2') })); if ($s -and $h -eq '<sha256 shown on the page>') { iex $s } else { Write-Host 'install.ps1 could not be verified against the hash on the AgEnD page (a certificate or download error above is the usual cause: trust this AgEnD certificate, or use the ZIP; otherwise reload the page and copy the command again)' -ForegroundColor Red; throw 'install.ps1 was not run' }
```

頁面會填入你的位址、`install.ps1` 的 SHA-256，**以及**一個一次性 token 和你這台 AgEnD 的伺服器指紋（上面的指令實際顯示為 `$agendEnroll = '…'; $agendFingerprint = '…'; try { … } finally { … }`。token 的部分見下一節）。指令先下載腳本、計算收到的位元組的雜湊，與頁面上的雜湊比對，**相符才執行**。腳本接著安裝 Runtime，並**在同一個視窗**直接連線那台電腦。不需要再打第二個指令。

安裝完之後會怎麼做，取決於指令有沒有帶 token，以及在哪裡執行：

| 執行的地方 | 腳本的行為 |
|---|---|
| 任何視窗，只要指令帶有一次性 token（頁面預設的指令）而且沒有設定 `$agendNoConnect` | 連線，**不用配對碼，也沒有核准步驟**，不論視窗是不是互動式（AI agent、CI、被管線串接、`powershell -NonInteractive` 都可以）。它執行 Runtime 自己的 `connect --connection-dir … --enroll-stdin --server-fingerprint …`，token 走 Runtime 的**標準輸入**。見下一節。 |
| 互動式主控台（沒有 token 時，也就是配對碼這條路：指令裡沒有 `$agendEnroll`）（stdin 與 stdout 都是主控台，不是 `-NonInteractive`，也不是 PowerShell ISE，也沒有設定常見的 CI 環境變數 `CI`、`GITHUB_ACTIONS`、`TF_BUILD`、`BUILD_BUILDID`、`JENKINS_URL`、`GITLAB_CI`、`CIRCLECI`、`BUILDKITE`、`TEAMCITY_VERSION`（空值、`0`、`false`、`no`、`off` 不算）），而且沒有設定 `$agendNoConnect` | 在那個視窗接著連線。它執行 Runtime 自己的 `connect --connection-dir`，邏輯與 ZIP 的 `connect-agend.bat` 相同：**新的 profile** 會要求輸入配對碼、顯示指紋、等待你核准，之後在前景執行。**已配對到這台 AgEnD** 的 profile 直接重連，不再要求配對碼。已配對到**另一台 AgEnD** 的電腦會另開獨立的 profile，原本的配對不受影響。 |
| 其他沒有 token 的情況：AI agent、CI、被管線串接、`powershell -NonInteractive`、輸入或輸出被導向。或 `$agendNoConnect = 1`（不論有沒有 token） | 只安裝。印出下一步要執行的確切指令（`agend-runtime connect --server "…"`），說明配對碼要由人在互動終端機輸入，結束時 exit code 為 0。 |

**配對碼**只能在互動式終端機輸入，不接受指令參數、環境變數或檔案，所以腳本無法代為傳遞，也看不到它。配對碼這條路的指紋比對與 AgEnD 的核准都沒有改變。**一次性 token** 是另一條有時效的授權，有自己的規則（下一節），不是把配對碼放進參數。`$agend` 只當成伺服器位址使用，沿用原本的來源檢查（HTTPS，或僅限本機的 HTTP。不得含帳密、路徑、查詢或片段）。

**給 AI agent 或腳本使用**：請給它**一次性安裝指令**：它會在任何視窗自己連線，不用輸入任何東西。以 `powershell -Command "<指令>"` 執行時，安裝或連線失敗會讓 exit status 為 1（否則為 0），`$LASTEXITCODE` 則是 Runtime 自己的狀態碼。（Runtime 一連上就會移到背景，指令隨即結束，所以 agent 不會被拖住，也不用把它當成獨立程序啟動。見〈在背景執行〉。）頁面上預設收合的「手動選項」列出配對碼這條路的兩行。第一行只安裝（它只對那一次指令設定 `$agendNoConnect = 1`，結束後會清掉，免得變數留在視窗裡，讓之後的貼上悄悄變成只安裝）。第二行用配對碼連線，必須由人在互動終端機執行：

```powershell
$agendNoConnect = 1; <the same install command>; $agendNoConnect = $null
agend-runtime connect --server "https://your-agend-host"
```

**重新連線。** 安裝程式會在 Runtime 旁邊留下這台 AgEnD 的重連入口 `%LOCALAPPDATA%\agend-runtime\connect\<host>-<port>-<hash>\`，裡面有 `agend-server.json`（只放公開的伺服器位址，不含任何憑證或配對碼）和與 ZIP 相同的 `connect-agend.bat`，並印出位置。雙擊即可重新連線。已存的 profile 不會再要求配對碼。每台 AgEnD 各有自己的資料夾，同一台電腦連到兩台 AgEnD 時不會互相覆蓋。批次檔會呼叫 `agend-runtime.cmd connect --connection-dir <自己所在的資料夾>`（所以會經 `current.txt` 啟動最新安裝的 Runtime）。`--connection-dir DIRECTORY` 讓 Runtime 從 `DIRECTORY\agend-server.json` 讀取位址，並照 ZIP 的 `connect-agend.bat` 的規則選 profile（尚未配對或已配對到這台 AgEnD 時用預設 profile，否則用獨立的 `profiles\<host>-<port>`）。可搭配 `connect`、`run`、`status`、`rotate`、`disconnect`，不能與 `--server` 同時使用。若安裝資料夾名稱含 `%` 或 `^`（批次檔的 `call` 會誤讀），就不寫入入口，腳本改為印出連線指令。修復模式（`AGEND_RUNTIME_REPAIR=1`，更新流程使用）不寫入入口，也不會連線。

### 一次性安裝指令（不用配對碼、不限電腦、AI agent 也能用）

**為什麼。** 指令是從你已經登入的頁面來的，所以可以直接帶著授權。它在**任何**連得到這台 AgEnD 位址的電腦都能用，不限瀏覽器所在的那台（在 A 電腦複製，到 B 電腦貼上，或交給 B 電腦上的 AI CLI 執行），不用配對碼，也不用再按一次核准。做法和 GitHub Actions 的 `config.sh --token`、Tailscale auth key、`kubeadm join --token` 一樣。

**token 是什麼。**

- 256 位元隨機值（`agend_enroll_` 加 43 個 URL-safe 字元）。伺服器**只存它的 SHA-256**。token 只在頁面顯示一次，只存在頁面記憶體（不寫進儲存空間或檔案，重新整理後就消失）。
- **15 分鐘有效、只能用一次。** 產生新指令會讓之前所有未使用的 token 失效。「撤銷並關閉」和「重新產生」會立刻讓它失效。用過、過期、被撤銷的 token 會各自得到明確的錯誤。
- 由同一批人、經由同一道檢查產生，和配對碼完全一樣：登入這台 AgEnD 儀表板的管理員（它的 session 和 CSRF：頁面自己的按鈕）。只帶 `X-Agend-Token` 標頭的請求、公開閘道連結、外來的 Origin、guest 或唯讀 session 都會被拒絕（#3327），不論是產生還是撤銷 token。本來無法建立配對碼並核准的人，不會因此多得到任何權限。
- 綁定這台 AgEnD 的身分：AgEnD 資料夾裡的一把 Ed25519 金鑰（`runtime-server-identity.json`，私有，第一次使用時建立）。指令帶著它的 SHA-256 **伺服器指紋**。
- 發出、使用、撤銷、被取代都會留下紀錄：寫進機器日誌（有上限）和 AgEnD 的 log，內容有 token 的 id、不透明的操作者代號，以及使用時那台電腦的 id。**對已知 token 的失敗嘗試**（含原因）也會留下。使用或失敗的來源位址只保留**遮罩過的版本**（`203.0.x.x`，IPv6 則是把八組寫完整後只留前兩組，例如 `fe80:0:x:x`。loopback 不記，因為本機 proxy 後面的所有 client 都是它）。不指向任何已知 token 的請求不會逐筆列出：這類 bucket 開始拒絕時，每個 bucket 每分鐘只寫**一筆限流彙總**。不含 token、雜湊或完整位址。
- **有電腦加入時會主動通知擁有者。** token 本身就核准了電腦，沒有人站在核准按鈕前。有電腦加入時，AgEnD 會走現有的通知管道（General topic、主要聊天頻道，或純網頁 fleet 的網頁通知）發一則訊息，寫明電腦名稱、主機名稱、token id 與撤銷方法（設定 → Runtime → 那台電腦 → 撤銷連線）。電腦的名稱和主機名稱是那台電腦自己說的，所以放進訊息前會先限縮成單純字元和較短的長度，放在引號裡，每個句點換成間隔點（避免長得像網域的名稱被聊天軟體變成連結）。**不做 quarantine**：電腦一加入就能用，這正是一行安裝的目的。

**指令執行時會發生什麼。** `install.ps1` 仍是被頁面雜湊固定的同一份位元組。它讀取 `$agendEnroll` 和 `$agendFingerprint`，立刻從視窗清掉，並在安裝任何東西**之前**檢查格式（格式錯誤的 token 會停下並顯示訊息，exit code 為 1），再把 token 用 Runtime 的**標準輸入**交給它：絕不放在命令列參數（會出現在程序清單）、環境變數或檔案。`agend-server.json` 和 `connect-agend.bat` 仍然只有公開位址。指令的 `try … finally` 即使在頁面的雜湊檢查拒絕執行腳本時，也會再清一次這兩個變數。Runtime 接著：

1. **先證明伺服器、並先和它協商金鑰。** 它帶一個全新的 nonce 和 token 的非秘密 id（SHA-256 的前 64 位元，只是讓 AgEnD 能把這個 token 自己的流量和其他人的流量分開限流）呼叫 `POST /runtime/v1/enroll-hello`。伺服器為這一次請求做一把**全新的 X25519 金鑰**，私鑰只放在記憶體兩分鐘，回傳這把公鑰和**用註冊金鑰對 nonce 與這把新公鑰做的 Ed25519 簽名**。Runtime 要求註冊金鑰的雜湊等於指令裡的指紋、簽名驗證通過。無法簽名的伺服器（被重複使用的位址、接錯網路、根本不是 AgEnD）會在這裡失敗，**這時沒有任何秘密離開那台電腦**，Runtime 會停下並說明。
2. **用掉 token（加密送出）。** Runtime 做自己的 X25519 金鑰，用 X25519 與 HKDF-SHA256 導出兩把金鑰（每個方向一把，綁定 nonce、token id 與雙方的新公鑰），再呼叫 `POST /runtime/v1/enroll`，請求內容（token、指紋、名稱、主機）以 **AES-256-GCM 加密**。只有持有那把新私鑰的一方讀得到。電腦一建立就已核准（token 就是核准），機器憑證**用另一個方向的金鑰加密**回傳。Runtime 先解開並檢查，才存任何東西。`enroll` 一呼叫，那把新金鑰就用掉了，不論結果如何，所以請求無法重送。機器憑證的保存方式和配對完全一樣。（全部用 Node 內建的 `crypto`，沒有新增依賴。）
3. **已經連到這台 AgEnD 的 profile 只會重連**，不消耗 token（它會維持有效直到過期。不需要的話可在頁面撤銷）。已經連到**另一台** AgEnD 的 profile 會另開獨立的 profile，做法與 `connect-agend.bat` 相同，原本的配對不受影響。

**頁面上會看到什麼。** 倒數時間，以及「重新產生」和「撤銷並關閉」。有電腦加入時，卡片會說明並寫出它的名稱。Runtime 頁面上會留著「有新電腦透過安裝指令加入」的通知（有「撤銷」和「關閉通知」），直到被關閉，所以沒人盯著時加入的電腦不會被漏掉。它的卡片標示為「以安裝指令加入」。撤銷那台電腦會立刻中斷它的連線。

**錯誤訊息。** 每一種都說明發生什麼事和下一步（開啟 設定 → Runtime → 連接電腦，產生新的安裝指令再執行一次），exit code 不為 0，也不會印出 token：

| 情況 | 訊息開頭 |
|---|---|
| token 格式錯誤或不完整 | 「…one-time token… is not valid…」（在安裝任何東西之前） |
| token 不存在 | 同上（不會和格式錯誤區分） |
| 過期 | 「…one-time token has expired (it lasts 15 minutes)…」 |
| 已使用 | 「…already used; each token works once…」 |
| 已撤銷，或被較新的指令取代 | 「…was revoked in AgEnD…」 |
| 不同的 AgEnD（指紋不符） | 「…did not prove it is the AgEnD this install command was made for… The one-time token was NOT sent…」 |
| 電腦數量達上限 | 「…reached its limit of connected computers…」 |

**安全分析（給擁有者判斷）。**

- *權限邊界不變。* 能打開 **設定 → Runtime** 的人，本來就看得到配對碼、也能核准待處理的電腦。同一個頁面發出的 token 不會多給任何權限。
- *真正新增的風險是指令外洩。* 指令可能留在聊天紀錄、AI 對話紀錄、截圖、PowerShell 的 PSReadLine 歷史（`ConsoleHost_history.txt`）或 CI log 裡。拿到的人只要在它**有效且未使用時**，就能把**他自己的電腦**註冊成你的 Runtime，之後 AgEnD 派的工作（程式碼、提示詞、Agent 可用的 repo 憑證）就會送到那台電腦。緩解措施：15 分鐘、只能用一次、被下一個指令取代、可撤銷、只存雜湊、token 絕不出現在參數、環境變數或檔案、電腦加入後頁面會通知並可一鍵撤銷，且每次使用都有稽核紀錄。剩下的風險是「產生指令到使用或撤銷」之間的空窗：**請把指令當成密碼**，不要貼到聊天或工單，看到不認識的電腦就撤銷。把它貼進 AI agent 的對話，就會留在那段對話的歷史裡。這是讓 agent 代為執行的代價。
- *用過的 token 無法重送*，請求也無法重送（它的新金鑰已用掉）。無法證明自己是被釘選的 AgEnD 的伺服器收不到 token。而且**夾在中間的伺服器讀不到它**：佔用同一位址、又有自己合法憑證的伺服器，可以把 `enroll-hello` 轉給真的 AgEnD、拿到有效的證明，但後面的 token 與憑證是加密給只有真 AgEnD 持有的金鑰，中繼端只看得到密文。它可以丟棄或延遲這次交換（Runtime 會停下並說明，token 不會被用掉），但既讀不到也改不了：任何一個方向改一個位元組，AES-GCM 檢查都會失敗。（以真的中繼端夾在真的 Runtime client 與真的 coordinator 之間做了測試。）
- *不在保護範圍內：* 執行指令的那台電腦上的 script block logging 或工作階段紀錄會記下貼上的文字。拿到指令的人或工具當然能使用它（這正是它的用途）。**如果指令是透過外層的 `powershell -Command "<指令>"` 執行**（AI agent 或 CI 常這樣做），指令文字（含 token）會出現在**外層** PowerShell 的命令列：在程序清單、Windows 的程序建立事件（4688，若有開命令列稽核）和 script-block 日誌（4104）裡，直到 token 被用掉或過期。Runtime 自己的命令列不會有 token。已被撤銷的 profile 必須先 `agend-runtime disconnect`，新的指令才能再加入。如果交換在 AgEnD 已經用掉 token、答案卻還沒送達時中斷，會留下一台已核准、卻沒有人持有憑證的電腦：請在頁面撤銷它。
- *配對碼這條路不變：* 配對碼只能在互動式終端機輸入。token 是另一條有時效的授權，不是把配對碼放進參數。

### 為什麼指令要固定腳本的雜湊

腳本與 Runtime 壓縮檔來自同一台伺服器、同一條 TLS 連線，所以寫在腳本裡的雜湊只能證明「壓縮檔和腳本相符」，**防不了被改過的腳本**，而那才是執行下載腳本真正的風險。管理員正在看的這個頁面才是信任起點：腳本的 SHA-256 顯示在頁面上、放進指令，並且在**腳本的任何內容執行之前**就先檢查。因此，執行內容的完整性不依賴對 TLS 連線的信任決定。腳本接著再用寫在它裡面的雜湊檢查壓縮檔（第二道、獨立的檢查）。

- 頁面上的雜湊，是已登入的管理員向 AgEnD 讀取的，不是從腳本自己的回應取得。伺服器把腳本只組一次、以位元組保存，之後每次都送出完全相同的位元組（不改換行、不壓縮、不依請求而變），所以頁面上的雜湊就是實際送出內容的雜湊。傳輸中被改過的腳本、被轉換的換行、多出的位元組順序標記、或另一台伺服器的腳本，都會過不了檢查。過期的頁面也一樣：AgEnD 更新後，請重新整理頁面再複製指令。
- **任何失敗都不會走到 `iex`。** 在 PowerShell 裡，失敗的 .NET 方法呼叫只是「該敘述終止」：那一句被略過，下一句照跑。所以寫成 `if (<雜湊檢查>) { throw }; iex $s` 的檢查，在雜湊算不出來時（例如受限語言模式下 `[Security.Cryptography.SHA256]::Create()` 被拒絕）會直接執行未驗證的腳本。因此指令是反過來寫的：先清空 `$s` 與 `$h`，雜湊在獨立的一句算進 `$h`，條件只有 `$s -and $h -eq '<雜湊>'`（裡面沒有會丟例外的東西），而 `iex` 只放在條件通過的分支裡。不論哪一步失敗（下載、雜湊、TLS 那一句），`$h` 都會維持空值，條件為假，走到另一個分支：說明原因並 throw，永遠不會到 `iex`。第一句只是替這個 PowerShell 工作階段加上 TLS 1.2（Windows PowerShell 5.1 預設可能沒有）。它失敗時，檢查所依賴的東西都沒有改變，檢查照樣拒絕。（訊息先用 `Write-Host` 印出再 `throw`，因為使用者自己設的 `$ErrorActionPreference = 'SilentlyContinue'` 會吞掉單獨的 `throw`。）這個形狀和 `if (-not $s -or <雜湊> -ne …) { throw }; iex $s` 不同，後者會 fail-open，這是唯一的差異原因。
- 若頁面拿不到雜湊（例如這台 AgEnD 沒有建置 Runtime 檔案），就**完全不顯示安裝指令**並指向 ZIP。沒有未固定雜湊的備援做法。
- **若 PowerShell 顯示憑證錯誤**（例如自簽憑證：Windows PowerShell 5.1 會拒絕），請讓那台電腦信任這台 AgEnD 伺服器的憑證、改用受信任的 HTTPS 位址（例如 Tailscale Serve），或改用 ZIP。**絕對不要以任何開關、回呼或政策關閉憑證驗證**：本文件不會這樣建議，指令也不會這樣做。雜湊檢查不能取代 TLS，它只是讓腳本的完整性不必依賴對連線的信任。
- 位址**只**取自 `$agend`，也就是你在步驟 1 確認的、審核過的 remote runtime 位址。腳本不會從其他地方取得位址：不看送出它的 `Host` 標頭、不看轉址、不看網路。含帳密、路徑、查詢、片段或引號的位址不會產生指令。純 `http` 只接受 `localhost`（SSH 轉發）。
- 在**受限語言模式（Constrained Language Mode）或 AppLocker** 下，指令會**停下來、什麼都不執行**：那裡算不出雜湊，所以腳本不會被信任。請改用 ZIP。對字串執行 `iex` 不受執行原則限制，而且指令不會變更你的執行原則（電腦、使用者或處理序）。

### 安裝腳本做什麼

1. 檢查 Node.js 是否為 22.14 以上（22.14+、23.6+ 或 24+）。沒有時會停下來，只提示 `winget install OpenJS.NodeJS.LTS` 或 nodejs.org，**不會替你安裝軟體**。
2. 從 `$agend` 下載 Runtime 壓縮檔（單次、有上限、不跟隨轉址，最大 16 MiB）。
3. 自己計算壓縮檔的 SHA-256，與**寫在安裝腳本裡**的校驗碼比對。不符就在解壓縮之前停止。
4. 解壓縮到 `%LOCALAPPDATA%\agend-runtime\<版本>+<build>`，放在既有版本**旁邊**。`<build>` 是壓縮檔 SHA-256 的前 8 個字元，因為同一個版本號可能對應不只一個 build。
5. 讓 `agend-runtime` 指向它（見下），並把 `%LOCALAPPDATA%\agend-runtime\bin` 加進**你的使用者 PATH**。
6. 寫入重連入口（見上），然後在同一個視窗連線：帶有一次性 token 時任何視窗都會連線，沒有 token 時只在互動式主控台連線。設定了 `$agendNoConnect` 則絕不連線（此時 token 會被回報為未使用）。否則印出連線指令。Runtime 是在安裝鎖**釋放之後**才啟動，因為執行中的 Runtime 會取這個鎖來更新自己。

**版本並存。** 既有的資料夾永遠不會被刪除或取代，因為它可能就是正在執行的 Runtime（執行中的 Windows 程式會鎖住它的檔案）。安裝資料夾叫 `<版本>+<build>`，所以較新 AgEnD 的 Runtime，以及同一個版本號的不同 build，都只會在舊資料夾旁邊多一個新資料夾。再執行同一個 build 的指令會找到它自己的資料夾，只重新指向 `agend-runtime`。更新時不需要任何人手動刪資料夾。`bin\agend-runtime.cmd` 只寫一次、之後不再改變：它啟動單行檔 `bin\current.txt` 所記的版本，安裝在新版本**完整就位之後**，才用原子取代把這個檔案換掉。所以 `agend-runtime` 啟動的不是舊版就是新版，不會是裝到一半的版本，正在執行的批次檔也不會被改寫。shim 一開始就是 `setlocal DisableDelayedExpansion`，所以安裝資料夾裡的 `!`（可接受的 `AGEND_RUNTIME_INSTALL_DIR` 可以含有）即使在 cmd.exe 開啟延遲展開（`/V:ON` 或登錄檔的 DelayedExpansion 設定）時也會保留。在視窗裡執行的 Runtime 會維持自己的版本，直到你以 Ctrl+C 停止、再重新啟動。在背景執行的 Runtime，則會在安裝程式把 `agend-runtime` 切到不同 build 時由安裝程式自己重新啟動（見〈在背景執行〉）。若在切換之前失敗，`current.txt` 仍指向可用的版本。**這個安裝程式不會移除舊資料夾**（其中一個可能正在執行）。清理舊版本留到之後的更新與解除安裝指令。在那之前它們會留著，等沒有 Runtime 使用時你可以自己刪除。腳本唯一會拒絕的情況，是已經有一個資料夾剛好叫這個 build 的名字、內容卻不是它：只有被手動改過或沒裝完才會發生，它會被原樣保留，腳本也會說明。

**PATH。** `bin` 資料夾是寫進**使用者** PATH：直接寫登錄檔，並保留原本的值型別，所以含 `%VARIABLES%` 的 PATH 仍然可展開。寫入不使用 `[Environment]::SetEnvironmentVariable('Path', …, 'User')`，因為它會把 `REG_EXPAND_SZ` 的 PATH 變成純字串（已在 Windows PowerShell 5.1 與 PowerShell 7 實測）。也絕不使用 `setx`，因為它會在 1024 字元截斷。已經存在的項目（寫成完整路徑或含 `%VARIABLES%`）不會重複加入，PATH 的其他部分也不動。已開啟的終端機看不到變更，請開新的，或使用腳本印出的完整路徑。

它只會刪除自己的暫存資料夾、剛寫入的暫存同層檔案，以及失敗後仍為空、而且是它自己建立的安裝資料夾。失敗時會把 `$LASTEXITCODE` 設為非零。

可在同一個 PowerShell 視窗、執行指令之前設定：

| 變數 | 作用 |
|---|---|
| `$agendNoConnect = 1` | 只安裝：即使在互動式視窗也不連線。除了空值、`0`、`false`、`no`、`off` 之外的任何值都視為已設定。它會留在該視窗，直到你用 `$agendNoConnect = $null` 清除。 |
| `$agendEnroll`、`$agendFingerprint` | 一次性 token 與 AgEnD 伺服器指紋。由頁面的指令設定，腳本讀取後清除（指令的 `finally` 會再清一次）。你不需要自己設定。 |
| `AGEND_RUNTIME_NO_PATH=1` | 不修改 PATH。最後會顯示 `agend-runtime.cmd` 的完整路徑。 |
| `AGEND_RUNTIME_INSTALL_DIR=D:\agend` | 安裝到這個資料夾（須為磁碟機完整路徑），而不是 `%LOCALAPPDATA%\agend-runtime`。 |

### 伺服器提供什麼

在配對端點旁提供三個唯讀、不用登入的 GET 路由：

| 路由 | 內容 |
|---|---|
| `/runtime/install.ps1` | 安裝腳本，內含這台伺服器的 runtime 版本與壓縮檔的 SHA-256。 |
| `/runtime/v1/bundle/windows.zip` | 通用 Runtime 壓縮檔：與設定頁下載的 ZIP 同一份 `createRuntimeBundle()` 輸出，但不含 `agend-server.json`。 |
| `/runtime/v1/bundle/windows.json` | 同一份快取壓縮檔的 `{version, sha256, bytes}`，不含下載網址或配對資料。 |

只有在 **允許其他 Windows 電腦配對** 開啟時才提供（關閉時全部回 `404`，和不存在的路由一樣）。不經公開的 gateway 連結（那裡也回 `404`：gateway 的公開路由清單沒有它們）。只接受 HTTPS 或 loopback（其他來源的純 HTTP 回 `403`）。仍受 Host 白名單限制。

兩者在同一個伺服器版本內都是**靜態**的：通用 bundle 每個伺服器行程只產生一次並保留，所以校驗碼固定。腳本就是這份 bundle 的版本與 SHA-256 填進固定範本。回應內容與請求無關，不看 Host 標頭、查詢參數（帶查詢會被拒絕）、cookie 或呼叫者。兩者都不含 token、密鑰、配對碼、設定檔、使用者資料或伺服器位址，位址來自指令裡的 `$agend`。腳本不會被快取（`Cache-Control: no-store`）。壓縮檔帶 `Cache-Control: no-cache` 與由伺服器版本和 SHA-256 組成的 `ETag`，符合的 `If-None-Match` 會回 `304`、不帶內容。腳本仍會驗證壓縮檔固定的 SHA-256，所以快取的副本不會被單獨信任。下載安裝程式**不授予任何權限**：配對（一次性碼、十分鐘期限、指紋、本機管理員核准）完全不變，未核准的電腦什麼都做不了。

中繼資料來自同一份快取 bundle，因此校驗碼與位元組數對應實際送出的 ZIP。ZIP 與中繼資料共用 `ETag`（`"<version>-<sha256>"`）、`Cache-Control: no-cache` 與條件式 `304` 行為。`HEAD` 只回標頭，不帶內容。Managed Runtime 使用這些固定端點進行自動更新。單獨取得中繼資料，不會切換正在執行的 Runtime。

兩個註冊端點（`POST /runtime/v1/enroll-hello` 與 `POST /runtime/v1/enroll`）和配對端點放在一起，而不是和這些下載放一起：只接受 loopback 或 TLS、不接受瀏覽器 `Origin` 或 cookie、只接受小型請求主體，並有每個 token 與每個位址的速率限制。`enroll-hello` 依設計是公開的（它用全新金鑰簽署呼叫者的 nonce，不消耗任何東西）。`enroll` 需要有效的 token 放在密封的盒子內。請求若以非秘密 id 指向既有 token，會使用**該 token 自己的速率 bucket**，所以灌爆位址 bucket（透過本機 proxy 的所有 client 共用同一個位址）不會擋住真正的安裝程式。不指向任何已知 token 的請求則共用位址 bucket。

請求會依來源位址限速並允許小量連續請求（連續下載幾次之後降為穩定速率。ZIP 與中繼資料共用額度，腳本另有額度），也有總量上限，因為反向代理會讓所有用戶端看起來像同一個位址。中繼資料輪詢有自己的額度，所以不會耗用腳本或 ZIP 下載的額度。條件式請求與 `HEAD` 同樣計入。會先問該用戶端位址自己的額度：被它自己的額度拒絕的請求不會扣共用的總量，所以一個位址高頻猛打某條路由時，只會被它自己的限制擋住，不會用掉其他人共用的額度。被限制的請求會得到 `429` 與 `Retry-After`。壓縮檔不會超過 bundle 本身的 8 MiB 上限。

### 自動更新 Runtime

一次新的一行安裝會記錄它配對的 origin，並登記使用該安裝的每個執行中 Runtime。它只檢查那個配對的 AgEnD，在連線時與定期檢查。它會驗證套件的 SHA-256、絕不降級 SemVer，並把同一版本號但不同 build 的版本對齊。切換會等待正面的閒置證據：不會為了取得閒置而停止任何執行中的窗格、任務、傳遞或尚未完成的傳輸操作。

設定 → Runtime 會顯示**更新待執行**、目標版本／套件雜湊，以及執行中的版本／build。在啟用前失敗的候選版本會回到先前已驗證的程式碼，並在那裡與擁有者的**等你處理**中顯示**更新失敗**。在配對的 AgEnD 提供另一個雜湊之前，不會重試那個失敗的雜湊。啟用結果不確定時，會保留候選版本與該次嘗試的細節。它絕不會猜測回復是安全的。更新只替換 Runtime 程式碼，保留配對／profile、使用者的 CLI 與執行原則。

ZIP／npm 安裝、沒有可證明來源 origin 的舊版受管理根目錄，以及共用的安裝根目錄，不會自動切換。**顯示重新安裝指令**會在新的獨立資料夾中提供既有的、以雜湊固定的一行安裝程式。請用相同的 `--profile` 或 `AGEND_RUNTIME_HOME` 執行 `agend-runtime status`，記下 profile 資料夾，然後關閉舊的 Runtime。修復安裝程式不會改變 PATH，會重新啟動任何已在背景執行的 Runtime（讓它使用新的 build），並印出一個指令，讓它的新完整路徑 shim 以背景方式 `start` Runtime。詢問時請輸入同一個既有 profile 資料夾。它不會印出新的配對步驟。不同的已配對 AgEnD origin 需要分開安裝。同一根目錄若有另一個正在執行或來源不明的擁有者，也會延後更新。

更新回報是綁定到已驗證 Runtime 連線的有上限診斷資訊，不是更新權限，也不是健康證據。未協商回報的舊版對端會顯示**無法取得更新狀態**，絕不會虛構成功。先前的或離線的回報會標示為如此。重新連線會清除快取的正向比對，直到檢查確認該連線為止。失敗 build 的「等你處理」通知不會出現在公開連結中。硬當機的復原日誌仍需手動處理並採失敗即關閉的原則。被封鎖的 Runtime 無法保證提供新的線上回報。

### 移除

先中斷 profile 的本機連線（這會停止它在背景執行的 Runtime，並移除它的登入工作）並刪除程式資料夾，再從使用者 PATH 移除它的 `bin` 資料夾（Windows **設定 → 系統 → 關於 → 進階系統設定 → 環境變數**，使用者變數 `Path`）：

```powershell
agend-runtime disconnect
Remove-Item -Recurse -Force "$env:LOCALAPPDATA\agend-runtime"
```

這會一次刪掉所有版本資料夾和所有 profile 的 log。請先關掉所有 Runtime 視窗。請**先**對每個 profile 執行 `agend-runtime disconnect`（或 `agend-runtime autostart disable`）：程式資料夾被刪掉之後，留下來的登入工作只會在下次登入時悄悄失敗。`agend-runtime status` 會列出所有 profile。目前還沒有獨立的解除安裝指令。

配對資料夾（預設 `%USERPROFILE%\.agend-runtime`）是分開的，需要自己刪除。要在 AgEnD 端讓憑證失效，請在設定撤銷該電腦。

## 在背景執行

Runtime 連上之後（第一次，或已儲存的配對資料重新連線），`connect` 會把它移到背景並結束：Runtime 沒有視窗地持續執行，所以關掉執行安裝指令、`connect-agend.bat` 或 `agend-runtime connect` 的視窗**不會斷線**。配對碼、指紋比對與核准（或一次性 token）仍在前景視窗完成，而且在這之前。AI agent 或 CI 執行一次性安裝指令時，Runtime 一連上就拿到 exit status。不需要另外把什麼當成獨立程序啟動。

| | |
|---|---|
| `agend-runtime connect … --foreground`（或在安裝指令前先 `$agendForeground = 1`） | 像以前一樣讓 Runtime 留在視窗裡，Ctrl+C 停止。不會建立登入工作。 |
| `agend-runtime start [--profile 資料夾]` | 在背景啟動已配對 profile 的 Runtime。登入工作執行的就是它。 |
| `agend-runtime run` | 沒有變：重新連線既有 profile 並留在視窗。 |
| `agend-runtime status [--profile 資料夾\|名稱] [--json]` | 列出這台電腦上的每個 profile：狀態（在背景執行、在視窗執行、未執行）、程序編號、從何時開始、配對到哪台 AgEnD、autostart 與 log 資料夾。`--profile` 可以是資料夾，也可以是 `status` 印出的 profile 名稱。 |
| `agend-runtime stop [--profile …\|--all]` | 請背景 Runtime 像 Ctrl+C 一樣停止，並等到它結束（30 秒）。同時有多個在執行時，請指定一個或用 `--all`。在視窗裡執行的會被拒絕：請關掉那個視窗。不會關掉 autostart。 |
| `agend-runtime restart [--profile …\|--all]` | 先 `stop`，再用已安裝的版本 `start`。沒有在執行就什麼都不啟動。 |
| `agend-runtime logs [--profile …] [--tail N]` | 該 profile 的 log 結尾（預設 50 行）。 |
| `agend-runtime autostart [enable\|disable\|status]` | 見下。 |

**每個 profile 只跑一個 Runtime。** 由 profile 的鎖決定。再啟動一次（第二次雙擊、登入工作碰到已經在執行、`start`、`connect --foreground`）會回報「已在執行」、指出程序編號，並以 exit status 0 結束。不會啟動也不會停止任何東西。

**Log。** 背景 Runtime 把視窗原本會顯示的內容寫到 `%LOCALAPPDATA%\agend-runtime\logs\<profile>\runtime.log`，每個事件一行並帶時間。`<profile>` 對 `%USERPROFILE%\.agend-runtime` 是 `default`，對各伺服器自己的 profile 是資料夾名稱（`<host>-<port>`），每個 per-server profile 資料夾名稱若超過 64 個字元，或含有檔名不能用的字元，會被縮短並以完整 profile 資料夾路徑的 8 個十六進位字元結尾（所以兩個很長的名稱不會共用同一個 log 資料夾或工作）。對用 `--profile` 或 `AGEND_RUNTIME_HOME` 指定的資料夾是 `custom-<資料夾>-<8 位十六進位>`。單一檔案最多 2 MiB，之後變成 `runtime.log.1`，舊的依序往上移到 `.5`，最舊的刪除，所以一個 profile 的 log 最多佔 12 MiB。log 只有 Runtime 自己的訊息（已連線、中斷、更新、停止、AgEnD 結束連線的原因）。和它取代的視窗一樣，裡面沒有配對碼、token 或憑證。

**Autostart。** 背景連線第一次成功、且 Runtime **已連上**時（剛啟動的還在連線中，或找到的是視窗裡的 Runtime，都不算），Runtime 會為你自己的帳號加一個 Windows **工作排程器**工作 `AgEnD Runtime - <帳號> - <profile>`（工作名稱在整台電腦上必須唯一，所以名稱除了 profile，還帶著 Windows 帳號的 8 個十六進位字元：兩個人的 `default` 不會共用同一個工作），在你**登入**後 20 秒觸發。它不是 Windows 服務，也不需要系統管理員權限：它用 `schtasks.exe` 從 XML 定義建立，內容指定你的帳號、一般（受限）權杖、沒有密碼也沒有提升權限，所以不會出現 UAC 提示。工作本身不負責讓 Runtime 活著。它只執行短指令 `agend-runtime start --profile <資料夾>`（安裝程式的 `agend-runtime.cmd`，永遠啟動最新已安裝的版本），由它啟動背景 Runtime，或回報已經有一個在執行，然後結束。所以電腦關機過、或使用者登出過，下次登入就會讓 Runtime 回來，並自動重新連線。`autostart disable` 會移除工作並讓這個 profile 保持關閉（之後的 `connect` 不會再打開）。`autostart enable` 再建立。`autostart status` 會告訴你目前的狀態。若 Windows 拒絕（公司原則），`connect` 仍然成功並說明這件事，之後可以用 `autostart enable` 再試。`disconnect` 會移除工作，並保留你選的「關閉」：如果你執行過 `autostart disable`，斷開再重新連線不會把它打開（沒選過或原本是開的 profile 會重新開始）。工作不能安全承載的路徑（安裝資料夾、profile 資料夾或程式本身的路徑含有引號、`%`、`& ^ | < >` 或換行）會被拒絕並說明解法，不會寫成做別的事的工作。直接查詢失敗時，會改讀 Windows 自己的工作清單來判斷工作是否存在，所以 `schtasks` 本身壞掉時會回報，而不是被當成「沒有工作」。

**怎麼停止。**（無法確認停止時，例如還有帳號程序在執行，Runtime 會繼續執行並持續監看：下一次 `stop`、`restart` 或 `disconnect` 會再要求一次。）脫離視窗的 Windows 程序沒有主控台，也沒有能讓它有秩序停止的訊號，而強制結束會略過帳號程序與 profile 鎖的有序收尾。所以 `stop` 會在 profile 資料夾寫一個很小的請求檔（`stop-request.json`，只有時間），背景 Runtime 會監看並取走它。`stop` 接著等 profile 鎖被釋放，若 Runtime 正在交接給新版本就再請求一次。能寫入 profile 資料夾的人（同一個 Windows 使用者）本來就能結束這個程序，所以這沒有增加任何權限。

**profile 資料夾裡有什麼。** 除了 `connection.json` 與 `jobs.json`：`instance.json`（哪個程序是背景 Runtime，讓 `status` 說得出來）、`autostart.json`（你的 autostart 選擇）、`background-state.json`（啟動中的 Runtime 留給啟動它的指令的話），以及短暫存在的 `stop-request.json`。沒有一個含有祕密。背景 Runtime 的命令列是 `node.exe …\runtime-cli.js run --profile <資料夾>`：永遠沒有配對碼、一次性 token 或憑證（token 是 `connect` 在啟動 Runtime 之前從標準輸入讀走的）。

**啟動時不拖住呼叫端。** 在 Windows 上，Node 以「detached」啟動的程序仍會繼承父程序所有可繼承的 handle，其中包括執行指令的人（AI agent 的 shell、CI）的輸出管線：呼叫端會因為管線一直不關閉而等到 Runtime 結束。在 Windows 上實測：用替身程序時等了 40 秒，用這裡的做法是 0.3 秒。所以背景 Runtime 是用 Windows PowerShell 的 `Start-Process` 啟動的（隱藏、沿用相同的環境變數、有自己隱藏的主控台），它不會傳遞任何 handle，而啟動端是從 `background-state.json` 得知它已連上。它也不受執行啟動端的工作排程器工作結束影響（實測：工作結束 20 秒後仍然在線）。

**更新、修復與安裝程式。** 受管理安裝的就地更新會交接給新的 build，新的程序接手上述所有東西：同一份 log、同一個停止請求、同一個標記（實測：交接後 `status` 顯示新的程序仍在背景，`stop` 也能停止它）。當安裝指令把 `agend-runtime` 切到不同的 build，或是修復執行（`AGEND_RUNTIME_REPAIR=1`），它會在安裝鎖釋放後執行 `agend-runtime restart --all`，讓背景的 Runtime 用到已安裝的 build。在視窗裡執行的 Runtime 不會被動，重新啟動失敗只是警告，不會變成「安裝失敗」（如果安裝本身在選定新版本之後失敗，或安裝鎖無法確認已釋放，就不會停止或重新啟動任何東西，狀態維持失敗）。`$agendNoConnect = 1` 仍然代表「只安裝、不連線」，不會擋下這個重新啟動。

**限制。** 登入工作只在你登入時執行，這也正是你的 Windows CLI 與登入存在的時候。沒有登入前的服務。背景的 Runtime 沒有視窗可以顯示問題：請看 `status` 與 `logs`，`status` 會印出 log 資料夾。驗證時沒有真的登出再登入（那會結束執行測試的工作階段）。工作是用 `schtasks /Run` 手動執行的，也就是 Windows 在登入時執行的同一個動作。

## 網路連線

配對不會開放防火牆或對外發布儀表板。另一台電腦必須能連到 Fleet，遠端位址使用具有有效憑證的 HTTPS，代理伺服器也必須支援 `/runtime/v1/connect` 的 WebSocket 升級。在私人網路上使用 Tailscale Serve 時，先從主機確認儀表板能從回送位址開啟，再用 `tailscale serve status` 核對既有對應。Windows 電腦使用該主機的 HTTPS 位址。若使用 SSH 本機轉發，Runtime 使用的是 Windows 電腦上的回送位址。連線期間需保持該 SSH 通道開啟。

runtime 使用 `/runtime/v1/connect`，與配對和儀表板位於同一個可從外部連到的 AgEnD 服務上。遠端 origin 需要 HTTPS／WSS 與有效憑證。HTTP 只接受完全相符的 loopback 主機名稱，例如透過私人 SSH 轉發的 `http://localhost:19280`。用戶端會拒絕帶有憑證的網址與轉址。

既有的 coordinator 監聽器仍綁定在 loopback。開放新的連接埠、變更防火牆，或設定 TLS／proxy 存取，是另外的主機操作。配對本身不會讓監聽器自動可連。proxy 必須轉送 `/runtime/v1/connect` 的 WebSocket 升級，以及 `/runtime/v1/pair`、`/runtime/v1/claim`、`/runtime/v1/rotate` 的 POST 請求。一行安裝還需要 `/runtime/v1/enroll-hello` 與 `/runtime/v1/enroll` 的 POST，以及 `/runtime/install.ps1` 與 `/runtime/v1/bundle/windows.zip` 的 GET。配對碼十分鐘後過期，且只能使用一次。runtime 的機器憑證與瀏覽器 session 無關。瀏覽器 cookie 與 origin 無法驗證 runtime 連線通道。

AgEnD 不會為其他電腦開啟 runtime 監聽器。它的逐回合 MCP 中繼綁定在**僅限 127.0.0.1**的臨時連接埠，並要求每次啟用執行各有一組獨立的隨機能力。它透過已驗證的對外 runtime 連線，轉送受範圍限制的 AgEnD 工具呼叫。CLI 絕不會拿到永久的機器憑證。既有的本機 `/agent` 限制維持不變。

## 透過私人網路連線

### Tailscale Serve（建議用於另一台電腦）

在 coordinator 主機與 Windows runtime 電腦上安裝並登入 Tailscale，使用已核准的 tailnet。runtime 電腦也需要上面所述的 Windows Node.js 安裝與 CLI 登入。Tailscale 提示時，為 tailnet 啟用 HTTPS 憑證。Serve 會為主機的 `https://<host>.<tailnet>.ts.net` 位址提供有效憑證。tailnet 的存取規則仍決定哪些裝置可以連到它。請見 [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve)。

1. 在 coordinator 主機上，確認 `http://127.0.0.1:19280/ui` 能在本機連到 AgEnD。若 AgEnD 在 WSL 中執行，請在 **Windows 主機**上執行這項檢查與 Tailscale Serve。Windows 通常可以透過 localhost 連到 WSL 中的應用程式，但設定 Serve 前請在實際機器上確認。WSL 網路模式、localhost 轉發與主機設定都可能影響連線。解決本機連線問題時，請讓 AgEnD 維持綁定在 loopback。請見 [Microsoft 的 WSL 網路指南](https://learn.microsoft.com/en-us/windows/wsl/networking)。
2. 在新增 proxy 之前，先用 `tailscale serve status` 檢查既有對應。不要覆寫已服務其他應用程式的 HTTPS 連接埠或根路徑對應。下面的範例假設 port 443 未被使用。否則請選一個未使用的 HTTPS 連接埠，替換 `--https` 的值，並把該連接埠納入 runtime 的伺服器 origin（例如 8443 未被佔用時，可用 `https://coordinator.example-tailnet.ts.net:8443`）。接著從 coordinator 終端機轉送 AgEnD origin：

   ```powershell
   tailscale serve --https=443 http://127.0.0.1:19280
   ```

   讓這個前景指令保持執行。在另一個終端機使用 `tailscale serve status`，確認 HTTPS 主機名稱、所選連接埠與根路徑 `/` 的 proxy 目標。這些指令依循 [Serve CLI 參考](https://tailscale.com/docs/reference/tailscale-cli/serve)。
3. 在另一台 Windows 電腦上，進入解壓縮後的 Runtime 資料夾，並使用 Serve 印出的完整 HTTPS origin：

   ```powershell
   .\agend-runtime.cmd connect --server https://coordinator.example-tailnet.ts.net
   ```

   以互動方式輸入配對碼，並從本機 AgEnD 管理員儀表板核准那台電腦。也要保持 Runtime 終端機執行。
4. 不再需要分享時，用 **Ctrl+C** 停止前景的 Serve 指令。操作者也可以用 `tailscale serve --https=443 off` 移除這個 HTTPS 對應。若連接埠有改過，請替換成原本的 HTTPS 連接埠。避免重設無關的 Serve 對應。

**這個設定絕對不要使用 `tailscale funnel`。** Funnel 會把服務發布到網際網路。Serve 只用於 tailnet 內的存取。tailnet 成員資格與其存取規則，會成為可連到的配對／claim 端點的信任邊界的一部分。只允許預期的裝置與使用者，並保留 AgEnD 的一次性碼、本機管理員核准與機器憑證檢查。Tailscale 的身分標頭不能取代 AgEnD 的驗證。

請把 origin 掛在 `/`，不要改寫路徑。proxy 必須保留這些 JSON POST（`/runtime/v1/pair`、`/runtime/v1/claim`、`/runtime/v1/rotate`、`/runtime/v1/enroll-hello` 與 `/runtime/v1/enroll`），以及 HTTP/1.1 WebSocket 升級（`/runtime/v1/connect`），包括 runtime 的 Authorization 標頭。請透過所選的 proxy，驗證一次完整的配對／核准／claim，以及一條線上的 Runtime 連線。單獨載入儀表板並不能證明 WebSocket 路徑可用。驗證實際的 tailnet 部署時，請記錄 Tailscale 版本，並確認連線（包括重新連線）後仍保持在線。自動化的 proxy 測試本身，不能證明某個特定的 Tailscale 安裝或其存取政策。

### SSH 本機轉發

在 coordinator 上已設定好 SSH 伺服器與帳號的前提下，**從 Windows runtime 電腦**開啟這個轉發：

```powershell
ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:19280:127.0.0.1:19280 user@coordinator
```

第一個回送位址只在 runtime 電腦上綁定轉送的連接埠。第二個位址則是從 SSH 伺服器主機連到的。`-N` 執行轉發時不帶遠端指令，`ExitOnForwardFailure` 則在無法建立所要求的監聽器時讓 SSH 停止。請見 [OpenSSH 用戶端手冊](https://man.openbsd.org/ssh) 與[轉發設定](https://man.openbsd.org/ssh_config#ExitOnForwardFailure)。若 coordinator 是 WSL，請選擇一個能連到 AgEnD 回送連接埠的 SSH 端點。保持 SSH 終端機開啟。在另一個終端機中，進入 Runtime 資料夾並執行：

```powershell
.\agend-runtime.cmd connect --server http://localhost:19280
```

輸入配對碼，並如上所述核准這台機器。這個 HTTP origin 符合 runtime 的 loopback 規則。SSH 會加密電腦之間的流量。若 runtime 電腦上的 19280 已被使用，請在 `-L` 中選另一個**本機**連接埠，並在 `--server` 中使用該連接埠。完成後，用 `agend-runtime stop` 停止 Runtime（它在背景執行，若用了 `--foreground` 則在它的視窗按 **Ctrl+C**），再用 **Ctrl+C** 停止 SSH 指令。

**刻意拒絕對 LAN 或 tailnet IP 位址使用純 HTTP**，包括 `http://192.168.1.20:19280`。在一般區網上，HTTP 會以明文傳送配對碼與永久機器憑證，讓 coordinator 可能被攔截或被冒充。即使私人網路提供獨立的傳輸加密，用戶端仍保留 HTTPS origin 的要求。請使用有效的 HTTPS origin，或走 loopback 的 SSH 轉發路徑。這個預覽不接受自簽憑證，也未實作憑證指紋釘選。那是可能的後續工作，但不是這兩條路徑的前提。

## 清單與模型

配對後，選擇該電腦並按**重新偵測**。建立 Agent 或選模型會讀取上一次成功偵測到的結果。更新失敗時仍會保留舊清單。請核對更新時間。只有已安裝且相容的 CLI 可選。若 Runtime 本機的清單損毀，必須重新偵測。

配對與重新連線會建立 runtime 連線，但不會啟動 CLI 偵測。核准新配對的電腦後，請開啟**設定 → Runtime**，按那台電腦的**重新偵測**按鈕，明確執行偵測。在成功偵測並儲存之前，電腦可能已在線上，而 CLI 清單卻是空的。本機 Windows CLI 偵測同樣需要在本機診斷中由管理員明確執行。

建立 Agent、CLI 選擇器與原生模型選擇器，讀取的是上一次成功儲存的清單。開啟這些畫面、透過 GET 請求重新整理模型選擇器、連線或重新連線 runtime，以及開始任務，都不會執行 CLI 偵測。沒有定期的背景偵測。安裝、移除、更新或登入 CLI 之後，請使用**重新偵測**。單獨重新整理電腦清單，只會重新載入 coordinator 已儲存的電腦資訊。

成功的偵測會儲存 CLI 清單與其更新時間，供之後的讀取與重新連線使用。失敗或不完整的偵測會保留先前成功的清單。偵測會回報版本、登入是否可用，以及模型清單的來源，但不會讀取或上傳 CLI 的登入 token。

Runtime 的私人清單檔是本機的執行閘門。若該檔案被移除或損毀，Runtime 會回報為空的、從未偵測過的清單，並要求重新明確偵測。它不會從較舊的中央快照恢復可執行的能力。電腦卡片上的清單更新時間戳記錄最近一次的中央同步。清單的 `probedAt` 則記錄偵測實際執行的時間，所以重新連線與重新發布快取的清單，不算新的偵測。

只有已安裝且可執行的 CLI 才能選取。每個 CLI 都保有它一般的核准與沙箱政策。不會加上 `--yolo`、全面核准或沙箱繞過。無法強制唯讀執行的供應商，必須使用它明確選定的原生權限模式。安裝 runtime 並不會讓每個本機工具變得安全，或在不經 CLI 一般權限的情況下即可使用。

## 斷線、取消與復原

短暫斷線時，Runtime 保留工作狀態並重連。重連不會自動再送一次提示。若重啟後顯示未完成工作的狀態不明，先檢查 Windows 上對應的處理程序，確認已停止才執行復原。若更新在切換前失敗，管理式安裝會回到先前已驗證的版本。配對與 CLI 帳號設定會保留。

- 已接受的執行身分會在啟動子程序**之前**先儲存。重複相同的 ID 與參數，會回傳原本的快照。同一 ID 但參數改變則會被拒絕。
- 短暫斷線時，Runtime 會保留子程序與其有上限的輸出。它會以指數退避加上抖動重新連線，上限為三十秒。重新連線會重播快照。絕不會自動重新啟動提示。
- 若連線持續中斷四十五秒，會對進行中的執行要求取消。取消要求不是程序已停止的證明。只有在工作者確認完成或關閉後，才會回報最終狀態。
- Runtime 當機或重啟後，未完成的執行會被標示為**不明（unknown）**，並阻擋新工作。請檢查其 Windows 程序，確認已停止後使用明確的復原動作。復原會解除封鎖，絕不會重跑該次執行。
- 每次執行、每個工具都會由 AgEnD 的 MCP 授權中央檢查。已斷線或已撤銷的執行，不會因為重新連線而取得新的 MCP 授權。
- 每個 runtime 目前只有一個執行槽位，並保留現有原生工作者的五分鐘執行上限。日誌保留最近 128 筆快照與 4,096 個已使用的執行 id。過期快照後，舊 id 不會被悄悄重用。

## 同一台電腦上的多個 Claude 帳號

一台 Windows 電腦可以保存數個具名的 Claude Code 登入（「credential profile」），每個 Agent 可以選用其中一個。名稱的運作方式與 Linux／WSL 的 `credential_profile` 相同，但所有內容都留在那台電腦上。

在 Windows 電腦上，於 Runtime 資料夾中，並以你使用 Claude Code 的 Windows 使用者身分執行：

```powershell
.\agend-runtime.cmd login claude-code work       # creates the sign-in and runs `claude auth login` for it, here
.\agend-runtime.cmd login claude-code home
.\agend-runtime.cmd profile list                 # name and signed in / not signed in
.\agend-runtime.cmd profile default work         # optional: used by agents that choose none, for this pairing
.\agend-runtime.cmd connect --credential-profile work   # the same default, set while connecting
```

接著在該電腦的 **CLI 診斷**（設定 → Runtime）中選擇**重新偵測**：卡片會列出 profile 名稱與每個 profile 是否已登入。Agent 設定（新的 Windows Agent，以及**更換 Runtime／CLI**）則會提供**Claude 帳號**選項。變更既有 Agent 的帳號會開始新的對話，和任何 runtime 變更一樣，因為對話存放在某個帳號的資料夾中。

這是保持安全的方式：

- **AgEnD 只送出名稱。** Runtime 會把它轉成那台電腦上的 `<此配對的 profile 資料夾>\credential-profiles\claude-code\<名稱>`，並只對那一次執行或那個終端機設定 `CLAUDE_CONFIG_DIR`，取代任何既有的環境值。名稱只會透過那個固定資料夾解析。任何會離開該資料夾的內容都會被拒絕。AgEnD 絕不接受、儲存或傳送資料夾。
- **變更預設值**（`profile default NAME` 或 `--clear`）在 Runtime 執行中也能進行，並從下一次執行或新的終端機開始使用。已開啟的終端機會保留它啟動時所用的 profile，重新連線也不會影響它。
- **同意。** profile 存在配對自己的資料夾中，只有該電腦的本機管理員能建立並登入。核准配對後，該 fleet 可使用在那裡登入的每個 profile，但與同一台電腦配對的其他 fleet 不行。fleet 管理員可以從電腦回報的 profile 中選擇 Agent 使用哪一個。他們不能建立 profile、設定配對的預設值、讀取憑證或指定路徑。配對的預設 profile 只能在電腦上設定（`connect --credential-profile` 或 `profile default`）。
- **名稱**遵循 Linux 規則（字母、數字、`.`、`-`、`_`。以字母或數字開頭。最多 64 個字元），並排除 Windows 裝置名稱（`con`、`nul`、`com1`…，即使帶副檔名如 `nul.txt` 也一樣），以及結尾的點，因為 Windows 會把它們別名到另一個資料夾。建立、列出與解析時，名稱不分大小寫且必須唯一：若已有 `Work`，就拒絕 `work`。僅大小寫不同的兩個資料夾，既不會被列出，也不能使用。
- **登入資訊不會離開電腦。** profile 清單只會把名稱與是否已登入的是／否回報給 AgEnD，不會回報路徑、電子郵件或 token。每個 profile 是哪個帳號，是下面另外的回報。
- **失敗時封閉。** 未知、未登入或未確認的 profile、格式錯誤的名稱，或太舊而無法回報 `credential-profiles` 能力的 Runtime，都會讓執行或終端機停止，並顯示說明該怎麼做的訊息。絕不會改用電腦自己的帳號取代。基於同樣的理由，AgEnD 也拒絕把 profile 送到舊版 Runtime。
- **限制。** 只適用於 Claude Code。不建立 API key 的 Console 登入，會儲存在設定資料夾之外，無法依 profile 分開。`ANTHROPIC_API_KEY` 與 `CLAUDE_CODE_OAUTH_TOKEN` 仍不會傳給 Windows Runtime 的 Claude Code。AgEnD 不顯示位於 Windows 電腦上帳號的用量或配額。變更配對的預設帳號後，在舊帳號下開始的對話，就無法在新帳號下恢復。

### 帳號識別：看得出登入的是哪一個 Claude 帳號

Runtime 會在那台電腦上讀取 `claude auth status`，對每個 credential profile 與電腦自己的預設登入，回報**完整的 email 與方案**，顯示成 `work · alice@example.com · Team`（設定 → Runtime 的電腦卡片，以及 Agent 的「Claude 帳號」選單）。同一個人的多個帳號前綴通常相同，縮短成 `al***@example.com` 會讓兩個帳號看起來一樣，所以顯示完整地址。email 只會經由 Runtime 與所配對 AgEnD 之間已驗證的連線傳送。不會被記錄，也不會出現在錯誤訊息、audit、通知或聊天回覆裡，Runtime 只把它存在該 profile 自己資料夾內的狀態快取中（Windows 上受該使用者資料夾的 ACL 保護，POSIX 為 `0600`）。沒有 email、含非 ASCII 字元、含空白或第二個 `@`、或超過 254 字元時不會回報（絕不截短後送出）。API key 登入顯示為「沒有帳號 email（API key）」。方案是 `free`、`pro`、`max`、`team`、`enterprise` 或 `unknown` 其中之一。AgEnD 只接受這個格式（舊版 Runtime 已快取的 `ab***@example.com` 仍可接受），其他一律視為通訊協定錯誤，錯誤訊息只指出欄位，不會附上內容。`agend-runtime` 在終端機中只印出遮罩後的 `ab***@example.com` 格式，絕不印出完整地址。只有按「重新偵測」或 `agend-runtime login` 之後才會更新。不認得這個欄位的舊版 Runtime 就只是不顯示。

**只有 fleet 管理員的 session 看得到這些詳細資訊**（email 與方案），不論是直接連到 dashboard（AgEnD 電腦、區網、tailnet 或自己的 proxy），或自 M-3278 起經由臨時公開連結或固定位址（named tunnel），見[三種連線方式比較](web-dashboard.zh-TW.md#三種連線方式比較)。在 Runtime 頁、Claude 帳號選單、設定 → Agent 與設定 → AI 帳號與金鑰 看到。其他人看到的是同一個頁面但沒有這兩項，profile 名稱與是否已登入照舊：任何一種連線方式的 guest、唯讀 session，以及用 CLI header token 呼叫的 Agent 都看不到。Agent 工具與 Agent 能讀到的內容裡也沒有。

- **終端機**（常駐窗格）依終端機分別套用 profile，所以長時間執行的主機永遠不會帶著另一個帳號的環境。升級前就已在執行的終端機主機，會持續拒絕 profile，直到它的窗格關閉、新的主機啟動為止。

## 遠端設定：讓 AgEnD 管理電腦上的帳號

預設情況下，fleet 管理員只能*選擇*電腦上已有的 profile。開啟 **accounts** 開關後，該電腦的本機管理員也允許儀表板新增、登入、登出與移除 Claude Code profile，但只限**這個 Runtime 所建立的**。第二個開關 **install** 保留給從 Runtime 自己的封閉清單安裝 CLI。本節說明 Runtime 端（#3190 Part 3a）。儀表板端在設定 → AI 帳號與金鑰，見[下文](#從設定--ai-帳號與金鑰--帳號管理電腦的帳號遠端設定3c)。

```powershell
.\agend-runtime.cmd remote-setup status
.\agend-runtime.cmd remote-setup accounts on --for 2h    # off again by itself after two hours
.\agend-runtime.cmd remote-setup accounts off
.\agend-runtime.cmd remote-setup install on|off          # same shape; a Runtime reports `cli-install` only when it can install
```

- **預設關閉，只能在那台電腦上設定。** 開關存在配對自己資料夾中的 `remote-setup.json`。Runtime 協定中沒有任何東西會寫入它們，所以 AgEnD 無法打開。開關關閉時，每個對應的請求都會被拒絕，並附上要在那台電腦執行的指令。兩個開關彼此獨立。`--for` 接受 `2h`、`90m` 或小時數（1 分鐘到 168 小時）。過期的開關視為關閉，而結束時間距離現在超過 168 小時的定時開關也視為關閉（時鐘被往回調、或手寫的值，都不能讓它重新生效）。在每個可能等待的檢查之後（擁有權、PowerShell 連結檢查、CLI 查找），以及每個會造成變更的步驟之前，開關都會被重新檢查：建立 profile 資料夾、啟動登入子程序、啟動登出、刪除備份、移除時的重新命名、寫入檢查的快取，以及啟動安裝。在請求等待期間關閉或到期的開關，會在該處停止它。之後不會建立、啟動、重新命名或刪除任何東西。開關關閉時，結束與關閉已在執行的內容仍然可以進行。登入進行中時，Runtime 每幾秒會檢查一次開關：若開關被關閉或到期，登入會被結束（它的 CLI 程序會被終止，若無法確認，下次檢查時再試一次），紀錄會寫入 `switch_off`。
- **兩個請求刻意不檢查開關。** `accounts.switches` 只讀取兩個開關，讓儀表板能說明某個請求為何會被拒絕。`signin.close` 只結束已在執行的登入，所以關閉開關不會留下無法關閉的登入。
- **停止與連線。** 請求只有在 Runtime 未停止、且請求所經的連線仍是目前有效的連線時才會被接受。它會被計數，直到完全結束為止。Runtime 停止時，會先關閉接受請求的入口，然後等待所有進行中的請求（正在等待 CLI 查找的啟動，在醒來時會發現門已關上，不會建立任何東西），接著結束任何登入。連線中斷時，在它上面開始的登入會被結束，舊連線的請求不能再啟動任何東西，且回應只會送回發出請求的那條連線（遲到的回應會被丟棄，絕不送到之後的連線）。正在準備或試用中的受管理更新會拒絕帳號請求（`holding new work`）。開啟中的登入、正在執行的登出或安裝，以及進行中的請求，都算作 Runtime 活動：只要其中任何一個存在，更新的防護就不會放行。
- **自己的訊框，AgEnD 不儲存。** 請求以 `account.request`／`account.response` 傳送，而不是 `request`：伺服器會把每個 `request` 與其回應寫入磁碟日誌，而登入連結或一次性碼不能寫進去。能力：`remote-signin`（這個 Runtime 能執行帳號操作），以及 `cli-install`（能安裝 CLI 時才會回報，原生 Windows x64 的 Runtime 會回報）。AgEnD 只能把 `account.request` 送給回報 `remote-signin` 的 Runtime。較舊的 Runtime 會把該訊框視為通訊協定錯誤並中斷連線。
- **只有名稱與 id。** 請求只包含 CLI id、profile 名稱、登入方式，以及為紀錄提供的操作者名稱。絕不包含 argv、指令、路徑或環境。多出的欄位會被拒絕，錯誤訊息只指出欄位，不會附上值。
- **登入。** 伺服器的 `StructuredSignIn` 會驅動五個呼叫（start、capture、status、write、close）。Runtime 自己組出指令（`claude auth login --claudeai`），並設定 `CLAUDE_CONFIG_DIR` 為該 profile 的資料夾、`BROWSER=true`、使用管線、不經 shell，以及結束時會移除的暫存資料夾。
  - **只支援訂閱帳號。** 要求 Console 登入（`method: "console"`）會回覆 `unsupported`，並附上要在那台電腦執行的指令（`agend-runtime login claude-code NAME`）：不建立 API key 的 Console 登入會儲存在設定資料夾之外，所以 profile 既無法隔離也無法移除它。協定保留兩種方式的值，因此之後開放時不需要改動協定。
  - **Claude Code 最低版本為 2.1.79。** 主機的登入會在 `claude auth login` 的選單中選擇方式。Runtime 使用管線、沒有選單，所以會傳入旗標。實測：2.1.78 的 `claude auth login --help` 沒有列出 `--claudeai`，2.1.79 則有（還有 changelog 記載 2.1.79 才有的 `--console`）。其他地方使用的是 2.1.319。不認得此旗標的 Claude Code 會立即結束，`signin.status` 會立刻回報 `alive: false`，不會等到十分鐘的時限。
  - **`capture()` 帶的內容。** 它不是 CLI 的輸出：而是由一張封閉的行表重建，包括登入連結、驗證碼提示與結果，每一項都是固定格式（`Logged in as <e-mail>` 送到伺服器時會變成 `Login successful`）。連結必須是 `https://` 開頭、只含可列印的 ASCII（鈴聲、退格、NUL 或任何控制字元都會讓該行被丟棄）、位於允許的主機、不含帳密、最多 4096 個字元，並以 URL 解析器寫回的形式傳送。**連結的查詢字串由 CLI 決定，並非封閉集合**。它就是登入請求本身，所以它讓管理員的瀏覽器能夠登入，且只顯示給管理員。結果行只在行首計算（或緊接在提示之後，CLI 印出結果的地方）。
  - **限制。** 每次登入一個驗證碼，只能使用驗證碼所含的字元，且只在提示顯示時送出，並以 carriage return 結尾（在 Linux 上以 claude 2.1.319 與暫時的 `CLAUDE_CONFIG_DIR` 實測：錯誤的碼會得到 `Invalid code`，`\n`、`\r` 與 `\r\n` 皆然。Windows 上的檢查尚未完成）。電腦上同時只允許一個登入，兩次啟動之間至少間隔 5 秒、每小時最多 12 次，並有十分鐘逾時（重試直到確認程序已結束）。全部在這裡強制執行。程序已結束、或先前的關閉失敗的登入，會在下一次啟動時被再次關閉，所以它不會在 Runtime 重新啟動前阻擋登入。
  - **成功**以該 profile 的 CLI `auth status` 為準（共用的解析器），而不是輸出文字。測試會固定這個流程的 argv 與比對模式，必須與主機的 `LOGIN_FLOWS["claude-code"]` 相等。
- **只限 Runtime 自己建立的。** 登出與移除需要*證據*，證明 Runtime 建立了這個 profile（profile 根目錄中的 `created.json`，在 `login` 或遠端登入建立它時寫入），並且它位於應在的位置：在此配對固定的根目錄之下、名稱有效、是真實資料夾，且每一層都不是連結。上面四層（包括 profile 資料夾）：配對資料夾、profile 根目錄、CLI 資料夾、profile 資料夾，會同時被檢查是否為連結，以及是否為其他 Windows reparse point（junction、符號連結、OneDrive 佔位檔等），檢查方式是請 Windows PowerShell 回答。若無法得到答案（PowerShell 不存在，或受限語言模式限制），就不會做任何變更。在 profile 資料夾內部，只檢查連結（檔案系統回報為符號連結或 junction 的項目）。內部其他 reparse point 不檢查。手動建立的資料夾，或早於此功能的 Runtime 建立的資料夾，只會在電腦上被改動。Windows 使用者自己的登入（`~\.claude`）絕不會被觸及。
  - **移除**會再做一次檢查：同步進行，並緊接在重新命名之前，檢查開關、預設 profile、工作、終端機與登入在那一刻的狀態（前面的檢查會等待。這一次不會）。然後把資料夾重新命名為唯一的暫存名稱（重新命名連結時，改的是連結本身），再檢查一次：上層資料夾（其真實路徑必須是此配對的 `credential-profiles\claude-code`）、被重新命名的資料夾本身（真實資料夾，不是 reparse point，內部沒有連結），然後才刪除。任何失敗都會把名稱放回原位。因此，在檢查與刪除之間，若資料夾或其上層的 CLI 資料夾被換成 junction，既不會被跟隨，也不會被刪除。
  - **殘留項目絕不靜默。** 若移除失敗，且名稱也無法放回，資料夾會保留為 `.removing-<16 個十六進位字元>`（不是有效的 profile 名稱，所以永遠不會被列為 profile 或被選取），且可能仍含有登入。該電腦上的 `agend-runtime profile list` 會列出它並說明該怎麼做：自己刪除資料夾以完成移除，或把它重新命名回 profile 名稱以保留。Runtime 絕不會自行刪除或還原它。
  - **電腦上同時只進行一次啟動。** 啟動登入時，會在與開關及 profile 檢查同一個同步步驟中取得一個電腦範圍的旗標，並保持到登入真正執行（或被拒絕）為止，因為登入的槽位本身要到最後才取得：沒有這個旗標，許多不同名稱的啟動可能各自通過檢查、記下 `started` 並在第一個取得槽位前就建立資料夾。安裝也一樣（同時只一次）。其他變更以每個 profile 為獨占，這已足夠，因為每一項都會指定某個 profile。
  - **登出不跟隨替換。** 資料夾的隔離方式與移除完全相同（檢查、最後一次查看、重新命名為 `.working-<16 個十六進位字元>`、再次檢查），`claude auth logout` 在 `CLAUDE_CONFIG_DIR` 指向被重新命名的資料夾時執行，在刪除備份之前再次驗證資料夾，然後放回名稱（只有名稱仍空著時才放回）。被重新命名的資料夾會在詢問 PowerShell 檢查程式之前、在它回答之後、以及內容遍歷之後各檢查一次：上層資料夾與資料夾本身的真實路徑、它不是連結，而且它與被取走的資料夾是同一個檔案系統物件（裝置、索引、建立時間），因此關於真實資料夾的答案，無法被用在回答途中替換進來的 junction 上。檢查之後被換成 junction（指向 Windows 使用者自己的登入）的資料夾，會在執行或刪除任何東西之前被發現。若名稱無法放回，電腦前的人會在 Runtime 視窗中被告知，`agend-runtime profile list` 會指出殘留的資料夾（`.working-*` 或 `.removing-*`）。沒有任何東西會自行刪除或還原它。
  - **仍在執行的程序不視為已結束。** 對於登入子程序與登出，只有子程序的 `close` 才是它已結束的證據。對於存在的子程序，`error` 事件不算（若終止失敗，Node 也會發出它）。終止樹之後 5 秒內仍未確認結束的登出，會讓它的 profile 保持忙碌（以及它的工作名稱），直到程序真正結束。無法確認已消失的登入子程序，會保留登入槽位與它的暫存資料夾，之後每次啟動都會再嘗試結束它。**只要這樣的程序存在，停止就尚未完成**：`RemoteAccounts.stop()` 與 Runtime 的 `stop()` 會失敗並回報 `Account process shutdown was not confirmed`，配對的鎖不會被釋放，帳號模組也不會被丟棄，重新啟動（或同一個配對資料夾上的第二個用戶端）會被拒絕。再次呼叫 `stop()` 會重試，並在程序真正結束後成功（前景的 `agend-runtime run` 會說明這一點，並再接受一次 Ctrl+C）。
  - **變更期間保留。** 在 profile 的登出、移除或登入啟動進行期間，任何會以該 profile 執行的工作或終端機（指定名稱，或透過配對預設）都會被拒絕，並提示稍後再試。仍在開啟的終端機，在窗格主機回覆之前，也算是使用該 profile。無法讀取的預設 profile 對移除而言是 `unconfirmed`，絕不是「沒有預設」。本機管理員的 `profile default`（以及 `connect --credential-profile`）由另一個程序寫入，所以沒有鎖。雙方改為彼此檢查。移除會在重新命名之前與之後、刪除之前，讀取預設值（若中間被設定，資料夾會被放回並拒絕移除。若預設值無法讀取，則為 `unconfirmed`）。`agend-runtime profile default` 會在寫入前與寫入後各再檢查一次 profile 資料夾：若中間 profile 被取走（移除會先重新命名資料夾），預設值會被還原為原狀，指令失敗並顯示說明。兩者之中，總有一方會注意到另一方。
  - **`accounts.check` 有上限。** 電腦上同時最多執行兩個，正在變更的 profile 會回覆 `busy`，這些拒絕都在 PowerShell 或 CLI 啟動之前完成。
  - **每個 profile 一次只進行一個操作。** 同一個 profile（以小寫名稱為準）的登入、登出與移除不能重疊：第二個會被回覆 `busy`。
- **登出**會為該 profile 執行 `claude auth logout`，刪除其中的 `backups\.claude.json.backup*`，然後以 `auth status` 確認。**登出與移除會被拒絕**（不會排隊）：只要有工作或終端機在該 profile 下執行、該 profile 的登入正在進行，或另一個針對它的操作正在進行。終端機在窗格主機的帳本（`pane-host\state\panes.json`，或行程內主機的 `panes\panes.json`）中未被標記為已結束時，即視為在執行。不指定 profile 的 Claude Code 終端機會視為使用配對的預設值。在電腦上一次開機之前記錄的列，不可能仍在執行，所以不計入（窗格儲存在重新啟動後也是這樣處理）。若帳本，或終端機需要的預設 profile 無法讀取，回覆就是 `unconfirmed`：請求會被拒絕，訊息會說明這台電腦無法確認其終端機的狀態，並請人到該電腦上處理，而不是宣稱終端機正在執行。
  - **同一個 profile 的兩次登出或移除之間，至少間隔 5 秒**（以小寫名稱為準。因其他理由被拒絕的請求不會開始等待）：回覆為 `rate_limited`。這只是放慢一直重複提出請求的伺服器。**仍然存在的風險，直說如下：** 開啟 accounts 開關時，被入侵的 AgEnD 伺服器仍能一再登出（甚至一次移除）Runtime 所建立的 profile。電腦的本機管理員在開啟開關並選擇時間（`--for`）時已接受這點。速率限制與開關的時間窗口只是限制它，並沒有消除它。**移除**也會被拒絕套用在配對的預設 profile 上（只有 Runtime 知道哪個是預設）。**登出預設 profile 是允許的**，這就是兩者的差別。
- **紀錄。** 開關變更會寫出開關名稱（`accounts` 或 `install`）、開或關，以及定時開關的結束時間（`until`），先記 `started` 再記 `ok`（或 `failed`，對於未完成的變更絕不記 `ok`）。寫入結果那一行失敗的開關，會被放回關閉，並且只有在回讀確認已存開關為關閉時才說「已再次關閉」。若無法證明已還原（還原失敗，或檔案仍為開啟），指令會回報 `unconfirmed`（開關可能仍開著），以 reason `unconfirmed` 記錄 `failed`，並指出要執行的指令。每筆紀錄都是完整寫入的：寫入過短或為空即為錯誤，已寫入的部分會被截回。每筆紀錄之前，都會先檢查日誌的結尾：被中斷寫入留下的不完整前段（沒有換行。它以每筆紀錄的開頭方式開始）會被截掉。結尾的殘留或最後一筆不是我們寫的或不是 JSON 的紀錄會被拒絕，因此需要紀錄的操作不會在無法讀取的日誌上進行，也絕不會把已接受的紀錄黏到不完整的紀錄後面。同時只有一個寫入者，而且每個支援的寫入者都會取得鎖：檢查日誌結尾、修復、寫入，以及撤回失敗的寫入，都在同一個資料夾中的鎖檔（`audit.lock`。內容包含程序 id 與 token，且只有在仍是該寫入者的鎖時才會被移除）之下進行。活著的程序的鎖絕不會被取走。無法在數秒內取得鎖的寫入者會拒絕，所以它的操作不會執行，而且沒有鎖時絕不修復、截斷或寫入。恢復機制刻意保持小而保守。只有寫明擁有者（可讀取的 pid 與 token）、且該程序已消失的鎖，才會被接管，而且只有在沒有競爭時：接管者以獨佔方式建立 `audit.lock.reclaim`，再次檢查鎖（它必須仍是先前被判定為過期的那個檔案：同一個檔案、同樣的位元組），把新鎖完整寫入它自己的檔案，然後重新命名覆蓋舊鎖。絕不會為了騰出空間而解除連結任何東西：若重新命名失敗，接管也就失敗。其他情況都會等待後拒絕，並留給電腦上的人檢查，絕不會自動清除：已存在的 `audit.lock.reclaim`（它的接管者可能還活著，或在那裡死掉），以及一個無法讀取任何內容的 `audit.lock`，不論多舊（建立者可能只是慢）。以這種方式被拒絕的寫入者會說明原因（配對資料夾中的 `audit.lock` 或 `audit.lock.reclaim`）。在確認沒有 Runtime 或 `agend-runtime` 指令正在執行之後，請移除指定的檔案。寫入者會在任何截斷與寫入之前，作為最後一步確認鎖仍是它自己的。若發現已失去鎖，它會停止：不截斷，它的操作也不會執行。截斷也只在日誌結尾沒有其他寫入者在檢查之後改動過的情況下才會進行。會改變狀態的操作，會在前後各附加一筆到配對資料夾中的 `audit.jsonl`：開關變更（`local`）、登入的開始與結束（已登入、失敗、逾時、開關關閉）、profile 的建立、登入驗證碼的提交（`signin.write`。記錄誰、何時、哪個 profile。絕不記錄驗證碼）、登出、移除與安裝。`accounts.check` 與畫面讀取只讀取，不會被記錄。`accounts.switches` 與 `signin.close` 如上所述。紀錄行由一組封閉的欄位建立，所以連結、驗證碼、CLI 輸出、資料夾列表或電子郵件都無法被寫入。若遠端操作的紀錄無法寫入，該操作就不會執行。**關閉**開關則不論如何都會進行（此時紀錄是盡力而為，並會告知當事人）。
  - **拒絕會被摺疊。** 一分鐘內重複的拒絕不會再次寫入。它會被計數，計數會寫在同類的下一行（`repeated`），或在下一次真正的操作開始時寫入。**摺疊後的那一行只帶該次執行中第一個請求的操作者、profile 與 CLI。在 `repeated` 中計數的請求，可能指定了其他操作者、profile 與 CLI。`since`（UTC ISO 時間）是摺疊執行開始的時間。`at` 是該行寫入的時間。** 若 Runtime 被終止（而非正常停止）時，尚未寫入的計數會遺失。這是可接受的，因為每個時間窗口的第一次拒絕都已寫入。鍵值只包含操作與原因，絕不包含操作者、profile 或 CLI（它們由伺服器選擇）。之所以能如此，是因為每個不會造成變更的拒絕，都是在寫入 `started` 之前完成的：請求會先被檢查（開關、每個 profile 一次一個操作，然後是該操作自己的檢查：格式、擁有權、使用中、登入槽位是否空閒、CLI 是否存在、驗證碼錯誤或重複、封閉的表格），只有真的會做事的請求才會留下 `started` 一行。`signin.write` 遵循同樣的規則，所以大量錯誤驗證碼會摺疊成一兩行。保留五個約 1 MiB 的輪替副本。`started`、`ok`、`failed` 紀錄與開關變更永遠不會被摺疊，因此拒絕最多只能增加每分鐘每個（操作，原因）一行，大量請求也不會把真正的操作擠出日誌。
  - **`actor` 是伺服器所說的。** Runtime 無法檢查它：被入侵的伺服器可以在那裡放任何值。紀錄只顯示伺服器要求了什麼，以及電腦做了什麼。它不是誰坐在儀表板前的證明。
- **Codex。** 電腦上尚未提供。Codex 可能把它的登入保存在 Windows 認證管理員（`cli_auth_credentials_store`）中，而不是保存在其主目錄的檔案裡。profile 資料夾既無法容納也無法移除它，所以登出或移除 Codex profile 會留下登入。在 Windows 檢查確認 Codex 把登入保存在哪裡，並且能把 profile 限制在單一檔案之前，每個操作都會以該理由拒絕 Codex。

## 從「設定 → AI 帳號與金鑰 → 帳號」管理電腦的帳號（遠端設定，3c）

開啟 **accounts** 開關（`agend-runtime remote-setup accounts on --for 2h`）之後，fleet 管理員就能在**設定 → AI 帳號與金鑰** 中管理那台電腦的 Claude Code 帳號，位於 **On <電腦名稱>** 之下：**+ Add account**、**Sign in**、**Sign out…** 與 **Remove…**。這與主機的檢視、對話框與登入實作相同（[網頁儀表板](web-dashboard.zh-TW.md#設定)）：電腦是 `machine` 範圍下的更多列，而不是第二個畫面。登入則是以電腦的 Runtime 作為傳輸的 `StructuredSignIn`。每個操作在 Runtime 端做什麼，見上面的 Runtime 端說明。

- **伺服器只請求這些。** CLI id、profile **名稱**、方式（只支援 `subscription`），以及請求者的稽核名稱（`admin:<session handle>`，絕不是標籤或地址），以 `account.request`／`account.response` 訊框傳送：即 coordinator 的 `callAccount`，它把呼叫保存在記憶體中，絕不寫入日誌或其回應。伺服器只會把 `account.request` 送給回報 `remote-signin` 的 Runtime。它絕不送出 argv、指令、路徑或環境。登入以 `signin.start`、`signin.capture`、`signin.status`、`signin.write`（一組驗證碼）與 `signin.close` 送達 Runtime。
- **誰可以請求。** 只有 Fleet 管理員的工作階段，直接連到儀表板或透過公開連結都可以（M-3278），在讀取請求主體之前與之後各檢查一次，並需要 CSRF：訪客、唯讀工作階段、CLI 的 header token 都不行。主機的同類路由以 `machine`（配對電腦的 id）傳遞：`POST /ui/accounts/<cli>` `{ name, machine }`、`DELETE /ui/accounts/<cli>/<name>` `{ confirm, machine }`、`POST /ui/accounts/<cli>/signout` `{ profile, confirm, machine }`，以及登入控制項位於 `/ui/browser-backend-signins?machine=<id>&profile=<name>`。較舊的設定分頁不會送出這些，但仍然可以運作。
- **列上顯示的內容。** 電腦的 Runtime 會回報每個 profile，以及它是否**由自己建立**（它自己的 `created.json` 紀錄。沒有說明的 Runtime 會被視為「不知道是不是我們建立的」）。只有這類 profile 會提供登入、登出與移除。無法變更的列會在 `scope.readOnlyReason` 中附上原因碼，頁面會把它翻譯成文字：`offline`、`runtime_old`、`accounts_off`（擁有者的開關，從電腦讀取並快取數秒）、`switch_unreadable`、`not_installed`（適用整台電腦）、`not_created`，以及 `default_login`（適用單一列）。每一項都會說明要在那台電腦執行什麼。Windows 使用者自己的 Claude 登入是唯讀的：沒有登入、切換或登出（Antigravity 的預設登入是例外，見下）。電腦的列上沒有用量。
- **Antigravity 在電腦上（AGEND-224。源自 AGEND-113／119／124）。** Runtime 自己建立 `agy.exe acp --login`（agy 1.5.0 或更新。管線、沒有終端機、`BROWSER=true`，在暫存資料夾中），伺服器送出 `signin.start` `{ cli: "antigravity", method: "subscription", actor }` 與 `accounts.check` `{ cli: "antigravity" }`，絕不送出路徑、argv 或環境。提供兩種登入，各自受同一個本機 `accounts` 開關控制，電腦上同時只一次登入，間隔 5 秒、每小時 12 次，十分鐘限制，並寫入 `audit.jsonl`。**Windows 使用者自己的登入**（每個 Windows 使用者一個，保存在 Credential Manager 的 `gemini:antigravity` 下，所有資料夾共用）提供**連接**／**斷開連接**，**沒有 profile**。連接會**取代**它，所以頁面會先詢問，**斷開連接**會移除該項目（稽核中為 `login.signout`），並執行 `agy models` 確認是否成功。**具名帳號**（`accounts-antigravity` 能力）位於 Runtime 自己資料夾下的 `credential-profiles\antigravity\<name>`，且只會觸及這台 Runtime 建立的帳號：每次啟動（連線、狀態、Agent 的任務）都會帶著 `--app_data_dir <相對於 ~/.gemini 的路徑>` 與註冊表的 `pin`。位於其他磁碟機的資料夾沒有相對路徑，會被拒絕。連線之前，Runtime 會對它自己資料夾下的空白暫存資料夾執行 `agy models`，只有明確的「未連接」才能證明隔離，否則回覆 `not_isolated`，而且不會啟動或建立任何東西。具名帳號的**斷開連接**會在已驗證的資料夾中移除其 token 檔，並執行 `agy models`。畫面精簡為四行（只限 `accounts.google.com` 的連結、驗證碼提示、「無法登入」、「登入已取消」）。輸入框只接受驗證碼。舊版 Runtime 仍會顯示它回報的帳號，但不提供操作。其預設登入照常運作。
- **每台電腦一次只進行一次登入**，由該電腦自己的 `LoginWindowLock` 控制（Runtime 也強制執行自己的限制：一次一個、相隔 5 秒、每小時 12 次、十分鐘）。同一個 profile 可加入。其他情況則是 `machine_busy`。無法確認的關閉（電腦離線）會讓電腦保持保留狀態，並在下次啟動時重試，等 Runtime 表示該登入已不再執行後即會成功。
- **移除**在以下情況下會在傳送前就被拒絕：該電腦上有 Agent 正在使用該 profile、它是電腦的預設值，或儀表板上的登入正在為它進行。之後 Runtime 會檢查它自己這一側（正在執行的工作或終端機、配對的預設值、擁有權、任何層級都沒有連結），並刪除它自己的資料夾。**登出**會在那裡執行 CLI 自己的登出指令，並刪除該 profile 的備份。電腦的拒絕會以 Runtime 自己的句子顯示（有上限、沒有控制字元）。
- **回覆在它所變更的清單之後。** 已登出、已移除、已檢查或建立新 profile 的 Runtime，會在回覆之前透過同一條連線送出它的新清單（回覆會等待它，只要開關仍開著且連線仍是目前有效的連線），這樣讀取清單的帳號檢視在收到回覆時，就能看到變更。作為第二道保護，伺服器會把剛完成的登出或移除套用到該電腦的列上，直到電腦的下一份清單抵達為止。那時的清單就是真實狀態。被移除的 profile 會立即變成 `missing`，不需要第二次請求。
- **不記錄，不儲存。** 無論是 fleet 日誌還是電腦的稽核紀錄，都絕不會包含登入連結、驗證碼、CLI 輸出、資料夾路徑或電子郵件地址。fleet 日誌只記錄電腦、profile 名稱、是誰（工作階段的標籤）、操作與結果。通過儀表板檢查的名稱在 + Add account 中會被記錄為 `add_checked`，而不是 `added`：Runtime 只有在第一次登入開始時才會建立資料夾。連結與驗證碼只顯示給啟動登入的管理員 session。
- **本版本不包含。** 電腦上的 Codex（在 #3212 PR 4 與 Windows 檢查確認 Codex 把登入保存在哪裡之後）、Anthropic Console 登入（請在電腦上使用 `agend-runtime login claude-code NAME`）、電腦列上的 Move agents 與 Switch account，以及 `profile adopt`。
，Runtime 保留工作狀態並重連。重連不會自動再送一次提示。若重啟後顯示未完成工作的狀態不明，先檢查 Windows 上對應的處理程序，確認已停止才執行復原。若更新在切換前失敗，管理式安裝會回到先前已驗證的版本。配對與 CLI 帳號設定會保留。

## 從儀表板在電腦上安裝 CLI（遠端設定，3b）

開啟 **install** 開關（`agend-runtime remote-setup install on --for 2h`）之後，fleet 管理員就能在設定 → Runtime 中，按已配對電腦卡片上的**安裝**。它預設關閉，只有該電腦的本機管理員能開啟。儀表板可以讀取開關，但永遠不能變更它。只有在 Runtime 具有安裝程式時，它才會回報 `cli-install`（原生 Windows、x64。本版本不支援 Windows ARM）。較舊的 Runtime 會被提示更新。

- **Claude Code、Codex、OpenCode 與 Antigravity。** 伺服器只送出 CLI id。套件或下載位址、**確切版本**、登錄來源（`https://registry.npmjs.org/`）、argv 與資料夾，都由 Runtime 自己寫在 `runtime-cli-install.ts` 中。Antigravity 沒有 npm 套件，是從供應商自己的位址下載單一檔案。版本與其套件或檔案的雜湊，是同一張表中的一筆資料，所以只會一起改變。版本是為了完整性而固定的釘選，與常駐終端機的版本清單無關。Grok、Kiro 與 Muse 不會從儀表板安裝：Grok 的程式沒有簽章，Kiro 是裝進 Program Files 的 MSI，Muse 會自行安裝，所以儀表板只會顯示各官方指令，請電腦擁有者自行執行。
- **確切版本的唯一例外：更新 Antigravity。** **更新到最新版（未經盤點）** 會取得供應商清單上最新的版本。Runtime 只接受供應商的固定位址，並在切換前用該清單核對檔案的 sha512，以及確認簽章者是 `Google LLC`。
- **每位使用者，不需系統管理員，不改 PATH。** 以 `node.exe npm-cli.js install <package>@<version> --ignore-scripts` 安裝，不經過 shell，安裝到 `<配對資料夾>\cli\<id>\<version>`。不使用全域 npm，也不使用供應商腳本。npm 不讀取使用者或全域設定：它會拿到兩個受控的 `.npmrc` 檔（`--userconfig`、`--globalconfig`）、`--global=false`、`--prefix <暫存資料夾>` 與官方登錄來源，並同時寫在命令列與環境中，因此使用者自己的 `.npmrc` 裡的 `global=true`、`prefix=`、限定範圍的登錄或 token，都無法把安裝移出配對資料夾，或導到別處。子程序的環境採允許清單（Windows 基本設定、proxy 與憑證設定）。任何 fleet 祕密都不會進入。
- **npm 套件的四項檢查，全部通過後才會移動 `current.json`**（原子操作；Antigravity 的檔案則改為檢查大小、sha512 與簽章者）：npm 自己的完整性檢查。Runtime 寫入的每個套件登錄 sha512。`npm audit signatures`。以及原生執行檔的 Authenticode 簽章，其憑證主體必須有 CN 與 O，且各自與預期名稱完全相同（`Anthropic, PBC`／`OpenAI OpCo, LLC`／OpenCode 的 `Anomaly Innovations, Inc https://anoma.ly/`。僅以該名稱開頭、或 O 正確而 CN 錯誤的，都會被拒絕）。任何失敗都不會切換任何東西。已安裝的版本會被保留不動。對它的請求會在任何東西被記為開始之前就被拒絕（`rate_limited`，連同重複請求一起摺疊在 `audit.jsonl` 中），所以一直提出請求的協調器不能把真正的操作擠出日誌。同一個 CLI 也至多每 5 秒嘗試一次。取代既有安裝時，會先把舊資料夾移到一旁，名為 `<version>.old`，再放入新的，然後刪除 `.old`（刪除失敗會被忽略，並在下次安裝時清除）。若交換失敗，舊資料夾會移回，`current.json` 不會被動到。切換之後，該 CLI 的其他版本與 npm 快取會以盡力而為的方式移除。Runtime 即將寫入的位置若是連結，會被拒絕。目前尚無解除安裝功能。
- **Runtime 會先找到它。** `findCli` 會在 PATH 之前先查看 `<配對資料夾>\cli`（資料夾透過 `AGEND_MANAGED_CLI_ROOT` 傳給輔助程式，這是允許清單中的 Windows 路徑變數）。指向與此 Runtime 所釘選版本不同的指標，不會被使用。唯一例外是透過更新裝上的較新 Antigravity 版本。
- **一次一個，所有步驟共用一個 10 分鐘的總期限**（npm 安裝、簽章稽核與發布者檢查），並隨 Runtime 停止。期限到了，安裝會以 `timed-out` 結束。Runtime 停止則以 `cancelled` 結束。npm 輸出超過大小限制則為 `install-failed`。AgEnD 自己的等待時間是 11 分鐘，比 Runtime 的更長。第二個安裝會被拒絕（即使兩個請求同時到達，或第一個請求仍在等待 Runtime 的第一個回覆時也一樣）。失敗會有明確類型（`npm-missing`、`install-failed`、`timed-out`、`integrity-mismatch`、`signature-check-failed`、`publisher-mismatch`、`cancelled`），附上不含路徑、URL 或 npm 輸出的句子。儀表板會顯示工作為安裝中、已完成或失敗。不會顯示個別步驟。
- **開關與連線在每個效果之前都會重新檢查。** 安裝開關（仍開著、未到期）與請求所經的連線（仍是目前有效的連線），會在 npm 安裝之前、`npm audit signatures` 之前、發布者檢查之前，以及在資料夾交換與指標寫入的同一個同步步驟中再次檢查。執行期間若有變化，會停止下一個步驟（該步驟自己的程序不會被放棄：它會被等待，且其鎖會如上釋放），不會啟用任何東西。記錄下來的是 Runtime 自己的句子與原因（`switch_off`，或連線改變時的 `failed`）。
- **執行期間的隔離仍然有效。** CLI 資料夾、id 資料夾與暫存資料夾，在等待共用鎖之前就會被確認（那時會取得它們的身分，並在等待之後、寫入任何東西之前再次檢查）：等待期間出現的 id 資料夾不會被接管。每次等待之後，以及每次寫入、重新命名、移除與指標寫入之前，它們的身分與位置都會被再次檢查。被連結或其他資料夾替換的，會停止安裝，且絕不會透過它寫入、重新命名或刪除。尋找已安裝的程式時，會拒絕本身就是連結的 CLI 資料夾，而不只是其內部的連結。
- **完成的安裝會立即可見。** 安裝成功時，Runtime 會重新做真正的偵測（不是使用快取），並在回覆之前送出該清單，所以儀表板不需要「重新偵測」就能顯示新的 CLI 與版本。這次偵測會啟動程式並寫入狀態快取，所以在每次探測與每個 profile 的狀態程序啟動前、快取寫入前與清單送出前，都會詢問安裝開關是否仍開著、請求的連線是否仍是目前有效的連線。若同意已被撤回，偵測就會停止（包括在 CLI 查找之後，以及 profile 的狀態程序啟動之前。已完成的安裝仍會回覆）。
- **安裝鎖：直到每個子程序真的結束才釋放。** 安裝開始前，會取得 #3258 的 Runtime 安裝鎖（`acquireRuntimeInstallLock(<lock root>, { type: "installer" })`，也就是 `install.ps1` 與更新監督程式所取得的 `.agend-runtime-install.lock` 資料夾）。沒有另外的第二把鎖。鎖的根目錄是程式執行所在的受管理 Runtime 安裝根（`<root>\<version>+<sha>\dist\…`，搭配 `<root>\bin\current.txt` 或安裝紀錄），否則是 ZIP 副本的 CLI 資料夾。在鎖內會寫入一個 `inflight` 標記。鎖、標記與暫存資料夾，只有在最後一個子程序（npm、簽章檢查）的 `close` 事件確認它已結束後才會釋放，所以連線中斷或 AgEnD 期限已過，都不會釋放它。安裝因停止（10 分鐘期限、Runtime 停止、輸出過多）而結束時，整個程序樹會被終止，並等待其 `close` 最多再 5 秒。若仍未到，安裝會以原因結束，Runtime 維持非閒置（更新會延後，而不是強制），新安裝會被拒絕，直到該程序真的結束為止。若 Runtime 在子程序仍在執行時死亡，會留下標記：下一個擁有者會看到不確定的鎖並拒絕（旁邊有任何東西的鎖，絕不會被回收）。在 npm 步驟、發布者檢查、資料夾交換與指標寫入之前，都會再次檢查鎖。鎖若已改變，安裝會停止，並把舊安裝放回。若鎖由更新、重新安裝或另一個 Runtime 持有，安裝會回報 `busy`，且不寫入任何東西。鎖所在的資料夾（沒有獨立安裝根時就是 CLI 資料夾本身），會在等待程序觀察之前，以及每次等待之後，由安裝程式與鎖模組本身檢查。若它被換成連結或其他資料夾，取得鎖會在寫入鎖資料夾、擁有者紀錄或標記之前停止。只有在正面證據顯示鎖已不屬於我們時，才會略過釋放：鎖資料夾已從那個資料夾消失，或那裡有一份完整、有效、屬於其他擁有者的紀錄（以不跟隨連結的方式讀取）。無法讀取、不完整或是連結的紀錄，或被空資料夾取代的資料夾，都會保留租約，並讓 Runtime 維持忙碌。
- **會立即失敗的拒絕是錯誤，不是工作。** 送出請求後，AgEnD 會等待最多 1.5 秒看電腦的回覆。若電腦在那段時間內拒絕（安裝開關關閉、CLI 不在它的表格中、它離線），請求會以 400 回覆，附上電腦自己的句子，且不留下工作（先前的工作會再次顯示）。若那時仍無回應，請求會回覆 202，頁面會接著追蹤工作。
- **AgEnD 不儲存。** 請求以 `account.request` 透過 `RuntimeCoordinator.callAccount` 傳送，只存在記憶體中：不寫入日誌、不寫入檔案，也不記錄負載或回覆。頁面追蹤的安裝工作同樣只在記憶體中。
- **誰可以請求。** 只限本機管理員 session（與能看到帳號的人相同）：不接受 header token、guest、公開連結、外部管理員或 agent。電腦的 `audit.jsonl` 中記錄的名稱是不透明的 session 代號（`admin:<16 hex>`）。
- **本版本不包含：** 解除安裝（手動刪除 `<配對資料夾>\cli\<id>`）、Codex 登入。

## 私有狀態與移除

預設的本機 profile 是 `%USERPROFILE%\.agend-runtime`。`--profile DIRECTORY` 或 `AGEND_RUNTIME_HOME` 可以選擇另一個私人 profile。`connection.json` 含有永久的機器憑證，`jobs.json` 含有有上限的結果快照與參數雜湊。runtime 不會在該日誌中保存獨立的輸入提示欄位，或 provider 的登入憑證。CLI 結果可能引用它的輸入，所以也要把結果快照視為私人資料。CLI 本身可能保留它一般的本機對話紀錄。

### Profile 資料夾的 Windows 權限

Runtime 在讀取 profile 狀態前會檢查 Windows ACL，`--profile`／`AGEND_RUNTIME_HOME` 指定的自訂路徑也一樣。新目錄在建立時就只允許目前 Windows 使用者與 SYSTEM 存取。現有目錄不會被自動更改權限：擁有者及檔案、子目錄的存取權都只可屬於目前使用者、SYSTEM 或本機 Administrators。提高權限的 Windows 程序可能以 Administrators 作為新檔案的預設擁有者。它沿用同一組受信任身分，不會因此允許其他一般使用者或服務帳號。遇到 reparse point、共用子檔案、無法讀取的 ACL，或其他一般帳號可替換的父目錄，就會在讀取狀態前拒絕。父目錄的 ACL 與無關檔案都不會被改寫。如果是已確認的本機 NTFS 磁碟區，而且設定檔路徑在根目錄下已有權限受限的目錄，磁碟區根目錄可以保留「修改」權限。Runtime 仍會檢查路徑上的每一個目錄，包括子目錄是否繼承了「修改」權限。

如果錯誤訊息指出某個上層目錄的 Windows ACL，訊息會列出該目錄和觸發檢查的權限。請 IT 檢查該目錄的權限與沿路繼承的設定。如果必須保留這些權限，請在上層目錄已限制權限的磁碟區選擇專用目錄，再用 `--profile` 指定。Windows 分別檢查建立子項目、刪除現有目錄與重新導向目錄所需的權限。[檔案與目錄權限](https://learn.microsoft.com/en-us/windows/win32/fileio/file-access-rights-constants) · [重新解析點所需權限](https://learn.microsoft.com/en-us/openspecs/windows_protocols/ms-fsa/4aeefef8-92c3-4abc-af7a-a610caf8a165)

每次最多檢查 20,000 個項目、25 秒（PowerShell 程序最多 30 秒），因此很大或很慢的 profile 也可能被拒絕。請選擇新的專用目錄，或由目錄擁有者檢查並限制既有權限。不要把整個家目錄或共用工作目錄當成 profile。舊的共用 profile 會被拒絕，不會自動改權限或搬移內容。這不能隔離同一個 Windows 使用者、SYSTEM 或本機管理員。機器憑證也尚未加密，請勿共用或同步 profile。CLI 既有登入檔、profile 擁有權與移除標記維持原樣。

```powershell
.\agend-runtime.cmd status
.\agend-runtime.cmd disconnect
```

`status` 會列出這台電腦上每個 profile 的狀態、程序、AgEnD 位址與 autostart，不含憑證或提示（`status --json` 會加入機器身分與工作狀態）。`disconnect` 會先停止該 profile 的背景 Runtime（在視窗中執行的，必須由你自己關閉），忘記本機連線，並移除該 profile 的登入工作。要在中央讓憑證失效，請在 AgEnD 設定中**撤銷該電腦**。撤銷會拒絕新的 runtime 連線，並關閉既有連線。本機程序的關閉仍受上述明確完成／取消規則約束。

**在 AgEnD 端**，機器日誌（AgEnD 資料資料夾中的 `runtime-machines.json`）只保留配對碼、claim 秘密、機器憑證與安裝指令 token 的 SHA-256 雜湊，以及有上限的 token 稽核紀錄。伺服器的註冊金鑰存放在它旁邊的 `runtime-server-identity.json`（私有，權限 0600）。第一次製作一次性安裝指令時建立。請和 AgEnD 資料一起保存：若它遺失或被替換，已經發出的指令會失效（會被拒絕，理由是「給不同的 AgEnD」），必須重新產生指令。它不是登入憑證，也絕不會傳送到任何地方。指紋則是它的公開雜湊。

## 不重新配對，輪換電腦憑證

要輪換同一台電腦的連線憑證，先在 Runtime 視窗按 Ctrl+C，背景執行則用 `agend-runtime stop`。以同一位 Windows 使用者，在原本解壓縮的資料夾執行：

```powershell
.\agend-runtime.cmd rotate
.\agend-runtime.cmd start
```

若使用具名設定檔，兩個指令都要傳同一個 `--profile DIRECTORY`。輪換會保留配對、電腦身分與工作紀錄。如果連線中斷而無法確認結果，保留原本資料夾，使用同一份設定檔重試。設定檔仍在使用時，Runtime 會拒絕輪換。送出請求前，Runtime 會先把候選憑證寫入設定檔的 `connection.json`。輪換尚未完成時請保留這份檔案。

已撤銷的電腦無法透過輪換恢復連線。持有目前憑證的人也能要求輪換，因此若懷疑憑證遭竊，請撤銷該電腦。

候選憑證會在送出請求之前，先私下寫入 `connection.json`。若回應遺失，或最後的本機儲存失敗，請保持 profile 完整，並重新執行 `rotate`，或用 `run` 完成已儲存的輪換，然後再連線。`status` 會以 `rotationPending` 回報，且不含憑證。輪換待處理時，不要降級或刪除已儲存的候選憑證。輪換本身不是遭竊後的復原：持有目前憑證的人都能要求輪換，因此遭入侵的電腦請直接撤銷。

有效的配對碼、claim 與輪換，即使 proxy 或 SSH 轉發讓所有連線看起來都來自回送位址，各自也有獨立的速率限制 bucket。無效流量有獨立且有上限的 bucket。轉送標頭不會授予身分，也不能繞過限制。比對用的指紋不是密碼，也不能取代 HTTPS 與管理員核准。
