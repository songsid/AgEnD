---
section: Fixed
---
- **Hub rooms: a question an agent hasn't answered yet is sent to it again less often, and the audit log no longer fills with repeats (#5753).** It was sent again every 30 seconds until it expired, and each time it wrote the same "allowed" permission records again. It is now sent again after 30 seconds, then at growing gaps up to 10 minutes. A re-send no longer records checks that haven't changed; refusals and changes are still recorded.
