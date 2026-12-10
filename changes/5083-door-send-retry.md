---
section: Fixed
---
- **Muse can retry a message it sent to this Fleet's agents (#5083).** A retry with the `operation_id` from the first send used to fail with "no longer retained". It now returns that send's result without sending the message again.
