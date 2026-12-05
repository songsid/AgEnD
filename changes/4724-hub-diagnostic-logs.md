---
section: Added
---
- **Hub:** the log now explains Hub problems on its own. It records why a request was refused, when a Fleet's connection dropped or came back (with the Fleet's name, its owner's login and how long it was online or offline), who sent a malformed request, and when a share, a grant or a Fleet was added or removed. People are shown as a short code, and no message content, passwords or sign-in tokens are written. Repeated lines are folded into one with a count. A request that fails unexpectedly now gets a "Server error" answer instead of stopping the Hub.
