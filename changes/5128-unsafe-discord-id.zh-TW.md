---
section: Fixed
---
- fleet.yaml 裡沒加引號、寫在清單裡或後面接註解的長 Discord ID（例如 `allowed_users: [123…]`），現在會正確讀取，修改存取設定時不會再因此失敗。
