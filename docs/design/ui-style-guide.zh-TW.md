# AgEnD 網頁介面風格指南

[English](ui-style-guide.md)

這份指南寫給所有會修改網頁儀表板或 Hub 頁面的人，包括外部貢獻者。這裡的每條規則都已經定案：來自已合併的 PR、測試、記錄過的決議，或（第 15 到 17 條）已合併的程式現在的做法，並各自註明出處。審查 UI 相關的 pull request 時，會依照這份指南檢查。

寫新的標記或 CSS 之前，先找出最接近的現有畫面，照著它的做法來。一項介面修改看起來應該像是產品原本就有的一部分。

## 規則怎麼檢查

每條規則都會註明檢查方式：

- **CI**：測試或 UI 關卡會讓 pull request 失敗。
- **審查**：沒有自動檢查，由審查者從差異和截圖中確認。

文末的表格把兩者並列。

## 1. 使用共用元件

使用現有的共用元件和 class。已經有的東西，不要另外寫一次性的樣式（決議 3536dae9）。PR 說明要寫出這次修改依循哪個共用元件或哪個現有區塊。

| 需要 | 使用 | 檔案 |
|---|---|---|
| 頁面標題、範圍與引言 | `PageHead` | `src/ui/shared/page-head.js`（2.3.5 線） |
| 一塊內容 | `.card` | `src/ui/shared/app.css` |
| 設定的群組與列 | `.s-group`、`.s-group-head`、`.s-row`、`.field`、`.grid2` | `app.css` |
| 按鈕 | `.btn`、`.btn-primary`、`.btn-danger`、`.btn-ghost`、`.btn-sm`、`.icon-btn` | `app.css` |
| 小型狀態標籤 | `.tag`、`.tag.warn` | `app.css` |
| 提示文字／錯誤訊息 | `.note`／`.err` | `app.css` |
| 載入中、沒有內容、讀取失敗 | `Skeleton`、`Empty`、`ErrorState` | `src/ui/shared/ui-states.js` |
| 對話框／確認 | `Dialog`／`confirmDialog` | `ui-dialog.js`／`ui-confirm.js` |
| 簡短的結果訊息 | `toast(text, ok)` | `ui-toast.js` |
| 圖示 | `Icon({ name, size })` | `ui-icons.js` |
| 放次要說明的資訊圖示（ⓘ） | `InfoTip({ text, label })` | `src/ui/shared/info-tip.js`（第 14 條） |

應該這樣寫：

```js
html`<section class="card s-group"><div class="s-group-head"><h3>${t("x.title")}</h3></div>…</section>`
```

不要這樣寫：

```js
html`<section class="s-card">…</section>`   // 沒有這個樣式，結果畫出來沒有外框（#3320）
```

檢查方式：**審查**。

## 2. 同一個設定區塊裡，卡片外框都一樣

頂層的設定卡片就用一般的 `.card`，它提供共用的背景、`--r-md` 圓角和內距（`app.css`）。不要替某一張卡片另外加邊框、內距或圓角：同一個區塊裡的卡片看起來必須一致。卡片裡的東西不能比卡片寬。

這裡兩條分支不一樣。在發行線上（2.3.5 之後），#3320 為每個設定區塊加了統一的外框（`.s-section-layout`）：1px 的 `--border` 邊框、`--r-md` 圓角、內距 24px（手機版面為 16px，見第 7 條），並把 select 和輸入框限制在 `max-width: 100%`。main 沒有這個版面（#3325 刻意沒有帶過來），所以不要把那套外框照搬到 main。

`app.css` 裡有兩條規則會設定這個內距。設定頁卡片的 24px 來自 `.p-settings .s-section-layout .card…`。較短的 `.s-section-layout .card` 寫的是 20px，Hub 頁面和 Agent 自己的「設定」頁（`panel-details.js`）不在儀表板的設定頁裡，卻使用同一套版面，所以套用的是它：內距 20px，600 px 以下為 16px。

檢查方式：**CI**。UI 關卡的 `:frame` 檢查以區塊為單位：同一個區塊裡看得到的頂層卡片，內距、邊框和左上圓角必須相同。放在抽屜、展開區塊、`details` 或對話框裡的卡片，以及 `.s-dev` 編輯器和 `.s-access-terminal` 卡片，不列入比對。不同區塊之間的外框不互相比對。

## 3. 左側色條一律用直的

表示狀態、選取或引用的左側色條，是一條直的 3px 色條：加上 `.lbar`，再設定 `--lbar-color`。圓角的方塊絕對不要用 `border-left` 做色條，邊框會順著圓角彎進去（#2330、#2332、#2478／#2489）。

應該這樣寫：

```css
.my-row { --lbar-color: var(--ok); }          /* 標記裡加上 class="… lbar" */
```

不要這樣寫：

```css
.my-row { border-left: 4px solid var(--ok); }  /* .s-row 有 border-radius: var(--r-md) */
```

檢查方式：**CI**。`tests/web-left-bar-2330.test.ts` 比對樣式表的規則；UI 關卡的 `:left-accent` 則量測每個設定區塊實際畫出來的結果，同一個元素從另一條規則拿到圓角的情況（例如 `.s-row` 加上一個新的列 class）也抓得到（#3367、#3408）。設定頁以外的頁面靠**審查**。

## 4. 間距、字級、圓角和顏色都用變數，淺色和深色都要能用

尺寸和顏色從 `src/ui/shared/tokens.css` 取用：

- 間距 `--s-1` … `--s-8`（以 4px 為格）；
- 字級 `--fs-xs` … `--fs-xl` 和對應的 `--lh-*`，字重 `--fw-*`；
- 圓角 `--r-sm`、`--r-md`、`--r-lg`、`--r-full`；
- 顏色依用途取用：`--text`、`--text-2`、`--text-3`、`--surface`、`--surface-2`、`--border`、`--accent`、`--ok`、`--warn`、`--danger`，以及實際存在的 `-bg`／`-line` 版本（`--ok-bg`、`--warn-bg`、`--warn-line`、`--danger-bg`、`--danger-line`）。

深色是預設的 `:root`，淺色覆寫同樣的名稱。所以用變數寫的顏色在兩種主題下都正確，寫死的十六進位色碼則不會。

應該這樣寫：`color: var(--text-3); padding: var(--s-3) var(--s-4);`

不要這樣寫：`color: #888; padding: 13px;`

**停用的控制項**（M-3842、M-5666）。WCAG 不要求停用的控制項符合對比，但 AgEnD 仍讓它們看得清楚：停用按鈕的文字用一般的 `--text-3`（在頁面、卡片和 `--surface-2` 上都至少 4.5:1，淺色、深色和每組配色都一樣）。它靠外形表示停用，而不是變淡：沒有強調色或危險色的底色、文字較淡、邊框是虛線（ghost 按鈕沒有邊框，聊天的圓形傳送鈕是低調的實心圓）。這是 `app.css` 裡共用的一條規則 `.btn:disabled`，不要用 `opacity` 把按鈕變淡，也不要在各頁另外改樣式。

**外框按鈕的邊框**（M-4819）。外框按鈕的邊框是把 `--border-strong` 以 60% 混入頁面底色（`color-mix(in srgb, var(--border-strong) 60%, var(--bg))`），在每種主題和配色下和頁面的對比約為 2:1。單獨的 `--border` 只用來分隔區域，拿來畫控制項太淡。停用的按鈕保留同樣的邊框顏色，改成虛線。約 2:1 是刻意的，不是沒做到非文字元素的 3:1：那個標準適用於只靠邊框辨認的控制項，外框按鈕則是靠文字辨認，文字已達 4.5:1。60% 的樣子已經核可（Hub 由 Lumen、Fleet 由 AgEnD Art，以及負責人，M-4819），不要為了「修正」比值而改成完整的 `--border-strong`。

檢查方式：**CI**。`tests/web-tokens-1408.test.ts` 檢查變數本身（淺色和深色定義同一組名稱，文字對比至少 4.5:1，焦點框與邊框至少 3:1）。`tests/ui-css-literals-ratchet.test.ts` 則以「只減不增」的方式檢查使用情形：舊規則裡還留著的寫死顏色（`#hex`、`rgb()`、`rgba()`、`hsl()`）和以 px 寫的字級，列在 `tests/ui-css-literals-allowlist.json`；新增一個就會失敗（寫在巢狀規則裡或用大寫也一樣），清單也只會縮小：已經拿掉的值必須從清單移除；`UPDATE_CSS_LITERALS=1` 只會調低清單，不會調高。同一項檢查也涵蓋外距、內距、間距和圓角中寫死的 `px` 值，即使同一條宣告也用了變數，仍會檢查。

## 5. 不使用行內樣式

頁面在 `style-src 'self'` 的內容安全政策（CSP）下執行。不要寫 `style=` 屬性、`el({ style })`、`setAttribute("style", …)`、`<style>` 元素或動態建立的樣式表。請改用 class；執行時才知道的尺寸，透過 CSSOM 設定（`el.style.setProperty(...)`）（#1300）。

應該這樣寫：`` html`<button class="btn btn-primary">` ``

不要這樣寫：`` html`<div style=${"width:" + w + "px"}>` ``

檢查方式：**CI**，由 `tests/web-csp-1300.test.ts` 檢查。

## 6. 載入中、沒有內容、讀取失敗

- 第一次讀取時，顯示和之後內容同形狀的 `Skeleton`。重新整理時，保留已經顯示的內容（#3294、#3295）。
- 沒有東西可顯示時，用 `Empty`，並提示下一步可以做什麼。
- 讀取失敗時，用附有「重試」的 `ErrorState`，不要顯示成空清單。

應該這樣寫：`` !data ? html`<${Skeleton} variant="rows" lines=${4} />` : … ``

不要這樣寫：單純一行「Loading…」文字，或每次重新整理都把內容換成轉圈圈。

檢查方式：共用狀態元件由 **CI** 檢查（`tests/skeleton-loading-3290.test.ts`），新頁面靠**審查**。

## 7. 手機和桌面都能用，不能左右捲動

每個頁面都要能在 390 px 的手機、1366 px 的桌面、兩者之間（900–1366 px），以及很長的內容（很長的名稱、很長的選項）下正常顯示，畫面不能出現水平捲動。版面在 899 px 切換成手機版（`max-width: 899px`）。在手機或觸控螢幕上，輸入框字級至少 16px，避免 iOS 自動放大；每個可操作的控制項長寬都至少要有 `--tap`（44px），核取方塊和選項按鈕以它的標籤計算。

手機橫放時寬度會超過 899 px，所以手機版的條件還有後半段。請整段照抄，這是樣式表裡最常用的條件：`(max-width: 899px), (pointer: coarse) and (max-height: 500px) and (max-width: 1023px)`。

**桌面的版面。** 側邊欄寬 260px（`--sidebar-w`），使用者可以拖曳成 200 到 480px，也可以收起來（`shell-core.js` 的 `SIDEBAR_W`、`.sb-collapsed`）。標題列高 52px（`--header-h`）。對話最寬 768px（`--col`），除非使用者開啟「全寬」。設定頁最寬 1200px（`--settings-width`）。這些數值都在 `tokens.css`。

**在手機上：**

- 對話框和抽屜都從畫面底部展開，並有自己的 ×。按鈕平分同一列，每個至少 44px 高。`Dialog` 已經這樣做（`ui-dialog.js`，以及 `app.css` 的 `.dlg`）。
- 放不下的分頁列維持單列，可以左右滑動。分頁保留名稱，目前的分頁會自動捲進畫面，最後一個分頁也滑得到（`panel-hub.js` 的 `AdminTabs`、`hub-owner.css` 的 `.hub-admin-tabs`）。Fleet 頁是例外（M-3722）：八個分頁都是圖示，全部看得到，每個至少 44px，標題列顯示目前頁面的名稱，螢幕閱讀器仍讀得到每個分頁的名稱（`.fleet-phone-tabs`）。
- 任何操作都不能只靠滑鼠停留。滑鼠停留才出現的控制項，在觸控螢幕上要一直顯示，或放進 ⋯ 選單（`app.css` 的 `@media (hover: none)`：`.msg-tools`、`.inst-menu-more`）。

已知的不一致：#3320 的部分設定規則在 `max-width: 600px` 切換，而不是 899 px。新的 CSS 不要沿用 600 px 的寫法；統一兩者是另一項修改。

檢查方式：設定頁由 **CI** 檢查：UI 關卡的 `:overflow`（所有展開區塊都打開、每個選單加上一個很長的選項），以及手機寬度下的 `:tap`。`:tap` 也是只減不增：目前偏小的控制項列在 `scripts/manual/smoke/ui-gate-tap-allowlist.json`，新增一個就會失敗，不論它一開始就畫出來，還是要打開展開區塊才出現。停用的控制項不計。清單只會縮小：完整的關卡（`GATE=full`）遇到已經不再對應偏小控制項的項目，也會失敗。16px 的輸入框由 `tests/web-input-zoom-1611.test.ts` 檢查。Hub 自己的頁面（登入、歡迎頁、對話、擁有者的 Agent、管理和群組權限）在 Hub 關卡裡有一樣的 `:overflow` 和 `:tap` 檢查，清單另外放在 `scripts/manual/smoke/ui-gate-hub-tap-allowlist.json`。Hub 關卡的 `:overflow` 只在滑得到最後一個分頁時，才允許 Hub 管理的分頁列左右滑動。其他頁面靠**審查**，看截圖確認。

## 8. 每段文字都有英文和繁體中文

畫面上的每段文字都要走字串表（`src/ui/shared/app-i18n.js` 的 `register()`／`t()`，或該頁自己的字串模組），並同時提供 `en` 和 `zh-TW`。範本、toast 或確認框裡都不能直接寫英文。

應該這樣寫：`` html`<p class="note">${t("x.hint")}</p>` ``

不要這樣寫：`` html`<p class="note">Saved!</p>` ``

檢查方式：**CI**，由 `tests/i18n-ui-literals-2390.test.ts` 檢查範本裡直接寫的英文，以及中英兩邊的字串鍵是否一致。中文措辭靠**審查**，要讀起來像自然的中文。

## 9. 在哪裡開始就在哪裡完成，點擊越少越好

出自決議 721ca0c3：

- **同一個介面完成。** 在網頁提供的功能，就要能在網頁完成。要求使用者改到 Telegram、Discord 或終端機才能完成，就是錯誤；除非安全規則需要第二道驗證，這時頁面要就地提供（例如網頁上的 TOTP 確認），並就地說明替代做法。
- **不叫使用者輸入主機指令。** 介面絕對不能叫人到主機上輸入指令。無法在頁面上完成確認時，請引導使用者到 Telegram 或 Discord 的 General。
- **點擊越少越好。** 除非記錄過的威脅（決議 64a289a0）確實需要，否則不要新增確認對話框、額外的核准，或「按這裡才能繼續」的步驟；真的需要時，沿用使用者本來就會按的那一下。PR 說明要寫出新增任何點擊或確認的理由。

檢查方式：**審查**。PR 說明要寫出這個流程支援哪些介面。

## 10. 錯誤訊息用白話說

錯誤訊息要用使用者聽得懂的話，說清楚發生了什麼、可以怎麼做：例如「無法連上 Hub。」並附上「重試」，而不是 `ECONNREFUSED` 或狀態碼。伺服器的代碼留給日誌。這是使用者為這份指南列出的既有規則之一（2026-11-08），現有測試也在各自的介面上守著它：送達通知絕不顯示原始錯誤（`tests/delivery-notices-i18n.test.ts`），命名連結測試的某個步驟出錯時，顯示整理過的失敗訊息，而不是原始錯誤（#2907，`tests/named-link-test-2906.test.ts`）。

檢查方式：這些介面由 **CI** 檢查，其他地方靠**審查**。

## 11. 中文裡的 Agent 和 Fleet 保留英文

繁體中文的文字保留英文的產品名稱：**Agent** 和 **Fleet**，不寫成「代理」或「艦隊」。General 和 Hub 也保留英文（決議 815bfe4a，使用者於 2026-11-08 選定）。英文名詞和前後的中文之間留一個空格，和現有的字串一致。「反向代理」（reverse proxy）是另一回事，照樣用中文。

應該這樣寫：`"這個 Fleet 已關閉預覽"`、`"指令沒有送到 Agent"`

不要這樣寫：`"這個艦隊已關閉預覽"`、`"指令沒有送到代理"`

檢查方式：**CI**，由 `tests/ui-zh-terms-815bfe4a.test.ts` 掃描 `src/` 底下的每個原始碼檔案。

## 12. 設定頁的圖示用共用圖示集，不用 emoji

設定頁的圖示來自共用的線條圖示集：`src/ui/shared/ui-icons.js` 的 `Icon({ name, size })`（24px 格線、2px 線寬、`currentColor`）。不要在那裡用 emoji 當圖示；設定頁改版時已經把它們拿掉了（`docs/design/1408-app-shell.md`）。本身就是內容的 emoji（使用者的訊息、選定的角色 emoji）不算圖示。

應該這樣寫：`` html`<${Icon} name="check" size=${16} />` ``

不要這樣寫：`` html`<span class="s-ico">⚙️</span>` ``

檢查方式：**審查**。

## 13. Hub 的外框就是 dashboard 的外框

Hub 頁面用 Fleet dashboard 的側邊欄和頁面外框，兩者看起來是同一個產品（cid-hub-shell-parity）。Hub 側邊欄的每個部分都用 dashboard 的 class 組成，不做 Hub 專屬的樣子：

| 部分 | 用法 |
|---|---|
| 品牌 | `.side-head .brand`：一行「AgEnD Hub」。Hub 的名稱放在 `title`（滑鼠提示），不換成第二行（#3426） |
| 各個頁面 | `.side-nav > a.side-row`，加 `Icon` 和 `span.grow`；目前所在的頁面是 `.active` |
| 搜尋、新對話 | `button.side-row.side-search`（附 `kbd.kbd-hint` 快捷鍵）、`button.side-row.side-new`，不用有外框的膠囊按鈕 |
| 數字標記 | `.nav-count`，只用在 Hub 真的有計數的東西。通知沒有：Hub 不記錄誰讀過 |
| 對話清單 | `.view-roster.inst-nav > .side-section`，標題是 `.inst-head > h2.side-label`；沒有對話時只有一行 `p.side-empty`，同一個畫面只說一次（旁邊的頁面已經說了，側邊欄就不再說）。手機的對話首頁用同一份清單（`HubRoomList`），不另做一份 |
| 底部 | `.side-foot`：`details.prefs-pop`（設定：主題和語言）和登入列。它的選單列出這個人（名稱和登入名稱）和「登出」，不重複導覽列的項目；選單往上開，而且在側邊欄裡面 |
| 頁面 | 只命名一次：`PanelHeader` 放標題（範圍標記用 `.s-scope` 放在 `sub`），分頁標題也是同一個名稱；頁面以說明文字（`p.s-page-lead.hub-page-lead`）開頭，不再用 `PageHead` 重複標題。有自己主題的子頁面（某個 Agent、群組權限）把 `a.hub-crumb` 放在它的 `PageHead` 上方 |
| 頁面外框 | 卡片放在頁面欄位（`.col.hub-owner`）裡；只有頁面本體提供左右留白（`.hub-page-body > .col` 不再加） |
| 安全通知 | 只在「通知」頁、放在標題下方，不釘在其他頁面上方 |
| 破壞性動作 | 和其他地方一樣用 `confirmDialog({ danger: true })`（撤銷 Fleet）。可以復原的動作（移除 Hub 名稱）不另外確認 |

新的 Hub 頁面是 `HubSide`（`src/ui/panel-hub.js`）裡的一列。其他功能要加一列時，請側邊欄的負責人加上（路徑、名稱、圖示、誰看得到），不直接在側邊欄加標記。

不要：`` html`<a class="brand hub-brand">AgEnD Hub<span class="hub-brand-name"> · ${name}</span></a>` ``（在手機上變成兩行）、側邊欄裡的 `` html`<button class="btn hub-new">新對話</button>` ``。

檢查方式：**CI** — Hub 外框關卡（`scripts/manual/smoke/smoke-hub-shell-gate.mts`）：品牌只有一行；每個導覽列高度一樣、圖示位置一樣；只有一列標成目前所在；搜尋和新對話是 side-row；通知沒有數字；清單沒有內容時只有一行；底部貼齊最下面；登入選單和設定都在畫面內、側邊欄裡打開；每個 Hub 頁面的卡片外框一致；通知卡片在頁面欄位裡、只出現在「通知」頁；每頁只有一個標題，分頁標題相同；只有一層左右留白；手機的對話首頁用側邊欄的同一份清單；登出後只顯示登入頁；頁面只向 Hub 要它自己的檔案。`tests/hub-shell-parity.test.ts` 在 mini DOM 裡檢查同樣的標記。

## 14. 資訊圖示：只放次要說明，只用一個共用元件

資訊圖示（ⓘ）放的是使用者可能想知道、但不一定需要的細節：欄位的用途、某個選擇不包含什麼、它新增的東西存放在哪裡、短句背後較長的說明。下列內容絕不放進去：使用者行動前必須知道的資訊（限制、期限、費用）、警告、錯誤或操作。這些都要直接顯示。

- 使用 `src/ui/shared/info-tip.js` 的共用 `InfoTip({ text, label })`（設定頁的 `InfoTip` 也是包裝它）。不要另做提示框，更不要做只能滑鼠停留才看得到的：它是一個按鈕，滑鼠停留、鍵盤聚焦或點一下都會打開，點一下後會保持打開，按 Esc、點別處或捲動時關閉。在觸控螢幕上點擊範圍是 44px。它的文字也是螢幕閱讀器讀到的說明。
- 放在它要說明的文字後面：欄位標籤、核取方塊的標籤、一句短文字。
- `label` 說明它解釋的是什麼（「「保持連接」的說明」）。`text` 用白話寫一兩句。
- 如果它所在的東西本身就是按鈕（例如點了會打開卡片的一列），不要在裡面再放一個按鈕：只畫出 ⓘ，把文字放進那個按鈕的名稱裡；打開的卡片中才放真正的資訊圖示。

應該這樣寫：`` html`${t("x.short")} <${InfoTip} text=${t("x.more")} label=${t("x.aboutLabel")} />` ``

不要這樣寫：`` html`<span role="img" aria-label=${words} onMouseEnter=${show}>ⓘ</span>` ``（只能滑鼠停留：鍵盤和觸控都用不了）

檢查方式：**CI**：`tests/info-tip-m3443.test.ts`（元件本身，以及 `src/ui` 裡沒有只能滑鼠停留的標記）、UI 關卡在手機寬度的 `:tap` 檢查。放什麼內容由**審查**決定。

## 15. 主要按鈕只有一個，危險的動作分開放

- **主要按鈕只有一個。** 對話框、卡片或表單最多顯示一個 `.btn-primary`，也就是大多數人來這裡要做的事。其他按鈕用 `.btn` 或 `.btn-ghost`。`confirmDialog`（`ui-confirm.js`）已經是這樣。
- **清單裡的危險動作**放在該列 ⋯ 選單的最後一項，用紅字：`Menu` 加上 `danger: true`（`ui-menu.js`）。例如刪除 Agent（`panel-settings.js`）或團隊（`panel-fleet.js`）、撤銷已連接的 Fleet（`hub-admin-manage.js`）。有風險但可以復原的動作，例如停止 Agent，也放在同一個選單、排在它上方，不用紅字，並附上一行說明（`hint`），下方加分隔線（#6026）。有些較舊的列仍直接顯示紅色按鈕，例如已登入的裝置（`settings-devices.js`），不要照著做。
- **在該項目自己的頁面或對話框裡**，危險動作是看得到的 `.btn-danger`，和主要按鈕分開（`hub-room-settings.js`）。
- **無法復原的動作要先確認**，使用 `confirmDialog({ danger: true })`。標題說清楚什麼東西會怎樣，按鈕寫動作本身（「撤銷」），不寫「確定」（`settings-muse-door.js`）。可以復原的動作不必確認（第 9 和 13 條）。
- **操作結果。** `toast()` 在 4 秒後消失，加上 `detail: true` 則是 12 秒（`ui-toast.js`）。它只用於簡短的結果：已儲存，或按一下就完成的動作失敗了。使用者需要再看一次或接著處理的內容，要留在操作旁：表單錯誤用 `.err`，讀取失敗用 `ErrorState`（第 6 條）。
- **進階選項**放在預設收起的 `details.s-ui-disclosure`（`settings-hub-member-address.js`）。提供選項，不要讓人輸入語法：用量提醒的週期是核取方塊（`settings-quota-notice.js`）。排程表單目前仍要輸入 cron 表示式，並在下方用文字說明（`panel-fleet.js`），不要再新增這種欄位。

檢查方式：**審查**。

## 16. 標題、狀態和很長的名稱

- **標題。** 頁面在畫面上只命名一次，瀏覽器分頁也用同一個名稱，由 `setTitle()` 設定（`shell-core.js`）。屬於某個 Agent 的頁面要寫出 Agent 和頁面名稱：「Ada · 紀錄」（`panel-log.js`、`panel-details.js`）。終端畫面（View）目前只寫 Agent 的名稱（`panel-view.js`）。Hub 的規則見第 13 條。
- **狀態絕不只靠顏色。** 在圓點旁寫出文字（`panel-settings.js` 的 `.s-agent-status`）。放不下時，把文字設為圓點的無障礙名稱和滑鼠提示（`instance-nav.js` 的 `InstanceAvatar` 和 `InstanceStatusDot`）。
- **很長的名稱**被截斷時，完整文字放在 `title`。只有結尾能分辨兩個名稱時，要保留結尾：桌面的精簡 Agent 清單顯示識別名稱時，一定會保留最後四個字元（`.inst-id-end`）。在手機上，Hub 一對一對話的標題最多兩行（`hub-chat.css` 的 `.hub-chat-title`）。
- **精簡清單**省略的是裝飾，不是身分或狀態：每列保留狀態圓點、名稱、上次回覆的時間和上下文用量，不顯示頭像（`instance-nav.js`）。

檢查方式：Hub 由 **CI** 檢查：`tests/hub-shell-parity.test.ts`（標題只有一個，瀏覽器分頁名稱相同）和 `tests/hub-text-wrap-m5666.test.ts`（Hub 頁面文字的換行方式）。其他地方靠**審查**。

## 17. 鍵盤、焦點和動態效果

- **看得到焦點。** 每個控制項都有共用的 2px `--focus` 外框，來自 `:focus-visible`（`app.css`）。不要拿掉它，除非另外畫出焦點。
- **對話框和選單。** `Dialog` 會把焦點留在裡面，按 Esc 關閉，並把焦點還給開啟它的元素（`ui-dialog.js`）。`Menu` 用方向鍵移動，按 Esc 回到它的按鈕（`ui-menu.js`）。不要自己另做一套。
- **頁面結構。** 側邊欄的連結放在 `nav` 裡，頁面是 `main`。頁面清單或分頁中，目前所在的項目加上 `aria-current="page"`（`docs/design/1408-app-shell.md` 第 7 節、`panel-hub.js` 的 `AdminTabs`）。
- **動態效果**的時間取自 `--t-fast`、`--t-med` 和聊天用的 `--t-*` 變數，系統要求減少動態效果時，它們會變成 0（`tokens.css`）。`animation` 或直接寫成數字的時間，要有自己的 `@media (prefers-reduced-motion: reduce)` 規則，就像 `.dlg-drawer`。用程式做的動態效果，要先用 `matchMedia` 確認。Agent 的特效是例外：依使用者的決定，由每台裝置上的開關控制（`fx-motion.js`，#2117）。

檢查方式：**CI**：`tests/web-tokens-1408.test.ts`（焦點顏色的對比，以及會變成 0 的時間）。其他部分靠**審查**。

## Pull request 要附的證明

新增或修改 UI 的 PR 要附上（決議 3536dae9）：

- 修改前後的截圖：桌面和手機、淺色和深色、英文和繁體中文；
- 依循的共用元件或現有區塊；
- 如果是新流程，寫出它支援哪些介面，以及新增任何點擊或確認的理由。

## CI 檢查的和審查檢查的

| 規則 | CI | 審查 |
|---|---|---|
| 1. 共用元件 | — | 是 |
| 2. 同一設定區塊的卡片外框一致 | UI 關卡 `:frame`（區塊內） | 跨區塊、其他頁面 |
| 3. 直的左側色條 | `web-left-bar-2330`、UI 關卡 `:left-accent`（設定頁） | 設定頁以外的頁面 |
| 4. 變數、淺色與深色 | `web-tokens-1408`（變數集合、對比）、`ui-css-literals-ratchet`（不新增寫死的顏色或以 px 寫的字級、外距、內距、間距和圓角）、`disabled-contrast-m3842`（停用的按鈕至少 3:1，不用 opacity） | — |
| 5. 不用行內樣式 | `web-csp-1300` | — |
| 6. 載入中／沒有內容／失敗 | `skeleton-loading-3290` | 新頁面 |
| 7. 手機和桌面 | UI 關卡 `:overflow` 和 `:tap`（設定頁、Hub 頁面）、`web-input-zoom-1611` | 其他頁面 |
| 8. 英文與繁體中文 | `i18n-ui-literals-2390` | 措辭 |
| 9. 同一介面完成、點擊最少 | — | 是 |
| 10. 白話的錯誤訊息 | `delivery-notices-i18n`、`named-link-test-2906`（各自的介面） | 其他地方 |
| 11. 中文裡的 Agent／Fleet | `ui-zh-terms-815bfe4a` | — |
| 12. 共用圖示、不用 emoji 圖示（設定頁） | — | 是 |
| 按鈕尺寸（設定頁、Hub 頁面） | UI 關卡 `:buttons`（同一組按鈕 class 高度一致） | — |
| 沒有頁面錯誤或 CSP 回報（設定頁、Hub 頁面） | UI 關卡 `:no-errors` | — |
| 13. Hub 的外框就是 dashboard 的外框 | Hub 外框關卡、`hub-shell-parity` | 新的 Hub 頁面 |
| 14. 資訊圖示：只放次要說明、只用一個元件 | `info-tip-m3443`（元件本身、沒有只能滑鼠停留的標記）、UI 關卡 `:tap` | 放什麼內容 |
| 15. 主要按鈕只有一個，危險的動作分開放 | — | 是 |
| 16. 標題、狀態和很長的名稱 | `hub-shell-parity`、`hub-text-wrap-m5666`（Hub 頁面） | 其他頁面 |
| 17. 鍵盤、焦點和動態效果 | `web-tokens-1408`（焦點對比、會變成 0 的時間） | 其他部分 |

UI 關卡是 `scripts/manual/smoke/smoke-settings-ui-gate.mts`，由 `.github/workflows/ci.yml` 的 `ui-gate` 工作執行：在 `desk-light-en` 和 `phone-dark-zh-TW` 下逐一檢查每個設定區塊，另外加測 1024 px 的桌面寬度。同一個工作也執行 Hub 關卡 `scripts/manual/smoke/smoke-hub-ui-gate.mts`：在真正的 Hub 網頁伺服器（暫用的資料庫和目錄）上跑同樣的情境；頁面顯示讀取失敗而不是內容時也會失敗。接著 Hub 外框關卡 `scripts/manual/smoke/smoke-hub-shell-gate.mts` 在同一個伺服器上檢查規則 13（在本機用 `GATE=full` 跑完整的組合）。
