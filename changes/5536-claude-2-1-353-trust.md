---
section: Fixed
---
- **Claude Code 2.1.353's folder trust question is recognised again (#5536).** When a Claude agent started in a folder AgEnD had not trusted yet, it could wait at the new question with nothing in Needs you. AgEnD answers it for a single folder, as before, and holds it for you when it would trust a whole repository, your home folder or every worktree.
