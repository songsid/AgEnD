---
section: Fixed
---
- **AgEnD 重按 Enter 時不再回應提示（#5811）。** 送出訊息後，AgEnD 有時會再按一次 Enter，以免 CLI 漏收第一次。Muse 和 Kiro 則每次都會。如果這時剛好出現權限提示，這次 Enter 可能會直接同意。現在 AgEnD 會先看畫面，把提示留給人處理。
