---
section: Added
---
- **Claude Code 的 Agent 不能再執行 `find … -delete` 或對空變數 `cd`（#4988）。** Claude Code 自己的檢查只攔得到 `rm`，所以像 `cd $DIR; find . -type f -delete` 這樣的指令，在 `$DIR` 是空值時可能清掉整個家目錄。現在 AgEnD 會在指令執行前，拒絕帶 `-delete` 或 `-exec rm` 的 `find`，以及對可能是空值的變數執行 `cd`，並告訴 Agent 拒絕的是 AgEnD，不是你。`cd "${DIR:?}"`、寫死的路徑和一般的 `find` 照常可用。這項檢查寫在每個 Agent 自己的設定裡，你自己的 Claude 設定和 hook 都不受影響。
