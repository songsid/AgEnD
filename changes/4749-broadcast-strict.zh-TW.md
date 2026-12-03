---
section: Fixed
---
- Agent 的廣播不會再誤傳給所有執行中的 Agent。參數拼錯時會被拒絕，並列出這個工具接受的參數；沒有指定 team、targets 或 tags 的廣播，除非寫明 `all: true`，否則也會被拒絕，兩種情況都不會送出任何訊息。回覆會說明傳給了誰、共幾位。在 Agent 命令列上，傳給所有人要用 `broadcast "訊息" --all`。刪除 Agent 時選項拼錯也會被拒絕，不會因此刪掉它的聊天主題；在 Agent 命令列上用 `delete NAME --keep-topic` 可保留主題。Agent 建立或修改排程時選項拼錯（例如 `silent`）也會被拒絕，不會因此把訊息貼到聊天裡。
