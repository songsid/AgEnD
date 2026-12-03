---
section: Fixed
---
- **Claude trust in a repository subfolder:** When a Claude agent's folder is inside a git repository whose root is another folder, AgEnD now always holds Claude's trust dialog for you, even when the dialog shows only the short "Yes, I trust this folder" label, because accepting it trusts the whole repository. A plain folder and the repository root are trusted on their own, as before.
