---
section: Fixed
---
- **子代理的危險指令又會自動拒絕了：** Claude Code Agent 的子代理執行被 Claude 判定為危險的指令時（提示寫著「Bash command · from the general-purpose agent」），AgEnD 沒有回答「No」並請 Agent 改寫，而是留著等你處理。現在會像主 Agent 的指令一樣自動拒絕。AgEnD 留給你處理的提示，在「需要你」裡會顯示它自己的回答按鈕；背景子代理在執行時跳出的權限提示，現在也會帶著按鈕等你，不會再沒人發現。
