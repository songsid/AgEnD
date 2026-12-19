---
section: Fixed
---
- **Muse Agent 不會再自己信任另一台電腦（#5537）。** 另一台電腦的工作階段傳訊息過來時，Muse Code 1.5.1 可能會問「Trust this host?」。AgEnD 以前認不得這個問題，這時送給 Agent 的訊息可能會直接選到第一個選項「Allow once」。現在 AgEnD 會把它當成權限要求，等你在 Agent 的終端畫面裡回答，回答前先不把訊息送給它。
