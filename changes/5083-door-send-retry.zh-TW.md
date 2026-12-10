---
section: Fixed
---
- **Muse 現在可以重試傳給 Fleet 中 Agent 的訊息（#5083）。** 先前用第一次傳送回傳的 `operation_id` 重試時，會出現「no longer retained」錯誤。現在會回傳那次傳送的結果，不會再送一次。
