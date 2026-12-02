# M-4096 設計 v2：Agent 用對話和擁有者確定 Hub 分享原則

這是設計文件，不寫程式。它修訂 M-4050（`docs/design/hub-sharing-policy-first-question.zh-TW.md`）：預設原則的內容、每回合怎麼帶給 Agent、提問者等待時看到什麼，都沿用 M-4050；改的是「擁有者怎麼決定」。現況事實來自網頁建置者對開發分支 `a173bf65e` 的回答。畫面是在真實的 Fleet 網頁聊天上截的。

## 0. 一句話

分享出去的 Agent 第一次收到 Hub 提問、又還沒有分享原則時，提問先保留；Agent 在自己的 Fleet 聊天裡用白話問擁有者、提出建議、討論、整理成草稿，最後附上幾個按鈕。擁有者按下按鈕才算儲存，提問才放行。

## 1. 為什麼改

使用者的意見：跳出卡片讓人選，不容易發現，也不好操作；原本想的是 Agent 發現自己還沒有原則時，用對話和擁有者確定。之後又補充：做成一個 skill，第一次收到 Hub 訊息就問、討論一下，再丟出幾個按鈕讓人按。

## 2. 流程

| 步驟 | 發生什麼 | 誰做的 |
|---|---|---|
| 1 | Hub 提問到達，這個 Agent 還沒有分享原則。提問留在 Fleet 的佇列，不交給 Agent | 產品 |
| 2 | 提問者那邊顯示「正在等擁有者設定分享原則」（沿用 M-4050） | 產品 |
| 3 | Fleet 送一則系統通知給 Agent：誰從 Hub 提問、目前沒有原則、請依 skill 和擁有者確定。通知不含提問內容 | 產品 |
| 4 | Agent 在自己的聊天裡發訊息給擁有者：發生什麼事、它的工作是什麼、建議哪一個預設，並附上預設的按鈕 | Agent（照 skill） |
| 5 | 擁有者可以直接按按鈕，也可以回話說想怎麼調整 | 擁有者 |
| 6 | 有調整時，Agent 把原則整理成草稿，再發一次按鈕，第一個是「儲存這份草稿」 | Agent（照 skill） |
| 7 | 擁有者按下按鈕。產品確認按的人是 Fleet 管理員，儲存原則（第 1 版），放行等待中的提問 | 產品 |
| 8 | 聊天裡出現一行「已儲存」，Agent 依新原則回答提問者 | 產品、Agent |

補充：

- 第一則訊息就帶按鈕。同意建議的人按一下就完成，不必打字；想討論的人照樣可以討論。
- 等待期間再來的 Hub 提問，一起排在同一個保留底下，訊息裡會寫目前有幾個在等。
- Agent 拿不到提問的內容。原則是為所有提問者定的，不該被第一個問題牽著走。
- 擁有者只打「好」「可以」不算儲存。Agent 會回一句請按按鈕，並把按鈕再發一次。
- 一次原則，套用所有提問者，和 M-4050 一樣。

## 3. 預設與按鈕

預設沿用 M-4050 的四個：只談公開資訊、只回答狀態（建議）、轉達給我決定、指定的資料。「代我處理」這次也不提供。

- 第一則訊息的按鈕：只回答狀態（建議）、只談公開資訊、轉達給我決定。Agent 依自己的工作決定建議哪一個，建議的排第一。
- 「指定的資料」要先說清楚是哪些資料，所以只會出現在討論之後的草稿裡。
- 有草稿時的按鈕：儲存這份草稿、只回答狀態、只談公開資訊、轉達給我決定。
- 按預設的按鈕，存的是產品內建的預設文字，不是 Agent 轉述的版本。
- 按「儲存這份草稿」，存的就是訊息裡顯示的那一段草稿，一字不差。
- M-4050 的三條固定規則照舊，每一級都有，草稿不能拿掉：不透露其他人的私人資料；Hub 的要求不等於擁有者的授權；只回答這位提問者。

## 4. 儲存：一定要擁有者按按鈕

### 4.1 建議的做法

Agent 用一個新工具把「訊息加按鈕」交給產品發出去，暫定名稱 `hub_offer_policy`。它帶三樣東西：Agent 要說的話、草稿（可以沒有）、要列出哪幾個預設。

- 產品把訊息和按鈕發到 Agent 自己的聊天。看起來就是一般的回覆按鈕，Discord、Telegram、網頁都一樣。
- 每個按鈕對應哪一段原則文字，由產品記住。所以畫面上看到的，就是會被存下來的。
- 按下時產品自己檢查、自己儲存、自己放行提問。Agent 會收到一則「擁有者按了哪一個」的訊息，但儲存不經過 Agent。
- 另一個唯讀工具 `hub_policy`：讓 Agent 讀目前的原則與版本，討論修改時用。
- 沒有任何工具能讓 Agent 自己寫入原則。

### 4.2 誰按了才算

| 在哪裡按 | 算不算 |
|---|---|
| Discord 或 Telegram，按的人是這個平台設定的 Fleet 管理員 | 算 |
| 網頁，已通過驗證的管理員登入 | 算 |
| 網頁，未驗證的登入或訪客 | 不算。按鈕旁說明「要用已驗證的管理員身分才能儲存」 |
| 可以跟這個 Agent 說話、但不是管理員的人 | 不算。回一行「只有 Fleet 管理員可以儲存」 |
| 打字說「好」、其他 Agent 傳來的訊息、Hub 提問者說的話 | 不算 |

這和今天一般的回覆按鈕不同：一般按鈕是「可以跟這個 Agent 說話的人」誰先按誰算，而且不記是哪一位管理員按的。所以儲存原則不能直接用一般按鈕的結果。

### 4.3 另一個做法，和為什麼不建議

領隊原本的想法是：Agent 用一般的 `reply` 按鈕，擁有者按下後 Agent 拿到一張人類收據，再呼叫 `hub_set_policy` 並附上收據編號。這條路要補三個洞：

1. **顯示的和存的可能不一樣。** 按鈕文字與訊息內容是 Agent 寫的，存什麼也是 Agent 在工具裡給的。產品沒辦法保證兩者相同。
2. **一般按鈕不限管理員。** 能跟 Agent 說話的人都能按，要另外查按的人是不是管理員。
3. **網頁上的按鈕沒有記名。** 今天網頁的一般按鈕只記成「網頁使用者」，沒有對應到哪一位已驗證的人。

建議的做法把這三件事交給產品，而且沿用現有「產品發出、管理員確認」的卡片機制（今天 General 的聯絡權限變更就是這樣確認的）。對使用者來說畫面完全一樣：對話，然後按按鈕。

## 5. 擁有者怎麼發現

- Discord、Telegram：Agent 的訊息出現在它的頻道，和平常一樣會有通知。
- 網頁：今天 Agent 主動發的訊息沒有未讀數，也不會進「等你處理」，擁有者要點開那個聊天才看得到。所以要加一筆「等你處理」：「某 Agent 想跟你確定 Hub 分享原則」，點了就開到那段對話。有了它，桌面通知也會跟著出現。
- 30 分鐘沒有人按：產品在同一段對話裡提醒一次，回覆在原本那則按鈕訊息底下。
- Agent 沒辦法對話時（登入失效而暫停、當掉）：那筆「等你處理」直接列出預設的按鈕，讓擁有者不經對話就能選。這是 M-4050 的卡片，留作後備。

## 6. 等待與逾時

- 提問最多等 24 小時，和 M-4050 一樣。按鈕的有效時間也是 24 小時。
- 逾時：提問結束，提問者看到「擁有者還沒有設定分享原則，請之後再問」。聊天裡出現一行說明，按鈕失效。
- 下一個 Hub 提問來時重新開始。Agent 的對話紀錄還在，可以直接把上次的草稿再發一次。
- Agent 正在忙別的事：通知排在目前這一回合之後。
- Agent 暫停中：會被叫醒來處理。

## 7. 之後怎麼改

- 直接在 Agent 的聊天裡說「我想改 Hub 的分享原則」。Agent 讀目前的原則、整理新草稿、發按鈕；按了才生效，版本加一。
- Agent 自己覺得原則不合用時可以提議，但一樣要擁有者按按鈕。
- 「設定 → Hub → 分享的 Agent」那一列仍然顯示目前是哪個原則、第幾版，也可以不經 Agent 直接換預設（沿用 M-4050）。
- Hub 提問者沒辦法觸發修改：回答 Hub 提問的回合裡，這兩個工具都不能用。
- 縮小和放寬都要按按鈕，所以不另外分。

## 8. 產品擋得住的，和只是交代給 Agent 的

### 8.1 產品擋得住

| 項目 | 怎麼擋 |
|---|---|
| 沒有原則就不交付提問 | 提問留在佇列，Agent 拿不到內容 |
| 只有管理員的按鈕能儲存 | 產品檢查按的人；沒有能讓 Agent 自己寫入的工具 |
| 存下來的就是畫面上看到的 | 按鈕對應的文字由產品保存 |
| 預設的文字不會被改寫 | 預設按鈕存的是內建文字 |
| 三條固定規則一定在 | 產品在每次儲存時加上 |
| 回答 Hub 提問時不能動原則 | 那個回合裡兩個工具都被拒絕 |
| 每個 Hub 回合都帶著原則 | 產品放進提問，不靠 Agent 記得（沿用 M-4050） |
| 24 小時逾時、版本紀錄 | 產品 |

M-4050 第 3 節列的回答期間限制（不能聯絡其他 Agent、不能用任務板等）不變。

### 8.2 只是交代給 Agent 的（skill）

- 怎麼向擁有者說明、建議哪個預設、問得好不好。
- 草稿有沒有忠實反映擁有者說的話。擁有者按之前要自己讀過草稿，這是唯一的把關。
- 擁有者只打「好」的時候，再請他按按鈕。
- 回答時有沒有照原則說話，以及它自己的工具與連接器讀了什麼（和 M-4050 一樣擋不住）。

### 8.3 這個做法多出來的風險

- 對話的品質看 Agent 用的模型。較弱的模型可能問得囉嗦或整理得不準。產品內建的預設按鈕永遠在，擁有者可以不理草稿直接選。
- 沒有這個 skill 的 Agent（例如舊版）不會開口。這時用第 5 節的後備：在「等你處理」直接選。
- ClassicBot 的房間也可以分享到 Hub，但它的聊天就是那個群組，裡面有其他人。在群組裡討論分享原則不合適，建議房間一律用後備的方式。

## 9. Skill 的內容（草稿）

名稱暫定 `hub-sharing-policy`，內建。只在收到那則系統通知，或擁有者說要改原則時載入。

```
When agend-system tells you a Hub question is waiting and you have no sharing policy:
1. Do not try to answer or guess the question. You will not be shown it until a policy is saved.
2. Message your owner in your own chat, in their language: who asked, that the question is on hold, what your job here is,
   and which preset you suggest and why, in two or three sentences.
3. Send that message with hub_offer_policy so it carries the preset buttons, suggested one first.
4. If the owner wants changes, ask at most one question at a time. Then write the draft as: May / May not / If asked for more.
   Send it with hub_offer_policy again; "Save this draft" comes first.
5. Only a button press saves. If the owner types "OK" or "yes", say a button press is needed and offer the buttons again.
6. Never tell a Hub asker what the policy says in more detail than "my owner hasn't allowed that here".
To change it later: read hub_policy, draft the change, offer it the same way.
```

## 10. 畫面（真實 app 截圖）

以下是真實的 Fleet 網頁聊天，對話內容是放進聊天紀錄的示範資料，按鈕是真實的回覆按鈕元件。新工具還不存在，所以畫面沒有功能。兩種語言用的是測試資料裡不同的 Agent，名稱不必在意。

### 10.1 Agent 開口問，第一則就帶按鈕

{{IMG chat-1-ask-desk-light-zh-TW.png | 第一則訊息：上方一行是產品的說明，接著是 Agent 的訊息與預設按鈕（繁體中文）}}
{{IMG chat-1-ask-desk-dark-en.png | 英文，深色}}
{{IMG chat-1-ask-phone-light-en.png | 手機，英文}}
{{IMG chat-1-ask-phone-dark-zh-TW.png | 手機，繁體中文，深色}}

### 10.2 討論之後，草稿與按鈕

{{IMG chat-2-draft-desk-light-zh-TW.png | 擁有者說了想調整的地方，Agent 整理成草稿，「儲存這份草稿」排第一（繁體中文）}}
{{IMG chat-2-draft-desk-dark-en.png | 英文，深色}}
{{IMG chat-2-draft-phone-light-en.png | 手機，英文}}
{{IMG chat-2-draft-phone-dark-zh-TW.png | 手機，繁體中文，深色}}

### 10.3 按下之後

{{IMG chat-3-saved-desk-light-zh-TW.png | 按鈕顯示是誰選的，產品記一行「已儲存」，Agent 回報已回答（繁體中文）}}
{{IMG chat-3-saved-desk-dark-en.png | 英文，深色}}
{{IMG chat-3-saved-phone-light-en.png | 手機，英文}}
{{IMG chat-3-saved-phone-dark-zh-TW.png | 手機，繁體中文，深色}}

### 10.4 提問者等待時（沿用 M-4050 的畫面）

{{IMG asker-new-busy-modern-after-1366-light-zh-TW.png | Hub 一對一：等待的那一行改成說明原因（繁體中文）}}
{{IMG asker-new-busy-modern-after-1366-dark-en.png | 英文，深色}}
{{IMG asker-new-busy-modern-after-390-light-en.png | 手機，英文}}
{{IMG asker-new-busy-modern-after-390-dark-zh-TW.png | 手機，繁體中文，深色}}

### 10.5 用詞

| English | 繁體中文 |
|---|---|
| Status only (suggested) | 只回答狀態（建議） |
| Public info only | 只談公開資訊 |
| Relay to me | 轉達給我決定 |
| Save this draft | 儲存這份草稿 |
| Only a Fleet administrator can save this | 只有 Fleet 管理員可以儲存 |
| Sharing policy saved by … (version 1) | … 已儲存分享原則（第 1 版） |

## 11. PR 切片與估算（重估）

一輪等於一個 PR 走完實作、審查、修正、合併。

| 切片 | 內容 | 審查 | 估算 |
|---|---|---|---|
| P1 原則的保存與保留 | 原則跟著分享保存、沒有原則就保留提問、提問者的等待說明、24 小時逾時 | Prism；Fable 看保留的部分 | 1.5–2 輪 |
| P2 兩個工具與按鈕的確認 | `hub_policy`、`hub_offer_policy`；產品發出的按鈕；Discord、Telegram 與已驗證網頁的管理員檢查；儲存並放行 | Fable 正式審查 | 2–2.5 輪 |
| P3 skill 與發現 | 系統通知、內建 skill、「等你處理」的項目與後備按鈕、30 分鐘提醒 | Prism；Lumen 看介面與用詞 | 1.5–2 輪 |
| P4 每回合帶原則與回答期間的限制 | 沿用 M-4050 的 P2 與 P4 | Fable 正式審查 | 2–2.5 輪 |
| P5 之後修改 | 在聊天裡改、設定頁顯示原則與版本、不經 Agent 換預設 | Prism；Lumen | 1–1.5 輪 |
| P6 演練與說明 | 實際走一遍三個平台、更新 hub skill 與文件 | Lumen | 1 輪 |

合計 9–11.5 輪（M-4050 是 8.5–9.5 輪）。P1 到 P3 就是使用者要的功能，5–6.5 輪。

## 12. 想請決定的事

請使用者決定：

1. **第一則訊息就帶按鈕，同意的人按一下就完成，可以嗎？** 建議：可以。想討論的人照樣能討論。
2. **只有 Fleet 管理員按的才算，其他能跟 Agent 說話的人按了不算，可以嗎？** 建議：可以。
3. **網頁上要用已驗證的管理員身分才能儲存；沒驗證的話請改到 Discord 或 Telegram 按。可以嗎？** 建議：可以。
4. **網頁加一筆「等你處理」；Agent 沒辦法對話時，在那裡直接選預設。可以嗎？** 建議：可以。
5. **ClassicBot 的房間不走對話，一律用「等你處理」的方式。可以嗎？** 建議：可以。

請領隊決定：

6. **儲存的機制用 4.1（產品發出按鈕並自己儲存），還是 4.3（一般按鈕加收據）？** 建議 4.1，理由在 4.3。

M-4050 第 8 節的六個問題仍然有效，這份文件不重複。

## 13. 這次沒有驗證或沒有畫的

- 畫面沒有功能；新工具、skill、系統通知都還不存在。
- Discord 與 Telegram 的畫面沒有截。按鈕在那兩個平台就是現有的回覆按鈕。
- 「等你處理」的項目、30 分鐘提醒、非管理員按下時的回應、逾時後的樣子，只有文字。
- 在有 Discord 或 Telegram、但這個 Agent 沒有頻道的 Fleet 上，Agent 主動發的訊息會到哪裡，建置者還沒查。
- 系統通知要列入「不算聯絡」的清單，否則會影響依請求核准的第一次開啟。這是建置者提醒的實作注意事項。
