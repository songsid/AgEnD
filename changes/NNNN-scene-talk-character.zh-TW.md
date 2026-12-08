---
section: Added
---
- **測試間：和 Agent 扮演的某個角色對話（#NNNN）。** 一個 Agent 在場景裡扮演好幾個角色時，場景的 manifest 可以宣告這些角色（`"characters": [{"id": "clerk", "label": "Shop clerk"}]`，最多 32 個），並開啟和其中一個角色的對話（`talk.open` 帶 `"character": "clerk"`）。只有在場景新的「依 Agent 扮演的角色分開對話」開關打開時才會讀取，預設關閉；關閉時，指名角色的對話或傳送會被拒絕，其餘行為和以前一樣。打開後，伺服器會依 manifest 檢查角色，Agent 會知道使用者在跟哪個角色說話（訊息的測試間來源行會寫 `talking to "Shop clerk" (a character you play there)`），停靠或手機對話框顯示角色名稱，各角色的對話也會分開：使用者的訊息，以及 Agent 在那則訊息開始的回合中的回覆，都會記下角色 id，重新啟動後仍保留，對話框只顯示該角色的訊息。場景動作與事件本來就能帶有型別的值，需要在那裡指定角色的場景，可以把角色宣告成列舉參數或事件值。
