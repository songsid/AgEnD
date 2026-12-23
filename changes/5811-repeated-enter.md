---
section: Fixed
---
- **AgEnD no longer answers a prompt by repeating Enter (#5811).** AgEnD sometimes presses Enter again after a message, in case the CLI missed the first one. With Muse and Kiro it always does. If a permission prompt had appeared by then, that Enter could approve it. AgEnD now looks at the screen first and leaves the prompt for a person.
