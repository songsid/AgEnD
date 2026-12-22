---
section: Fixed
---
- **`/subtopic` and agent commands work for fleet admins in ClassicBot rooms and sub-topic threads (#5711).** A fleet admin listed on another connection of the same platform, such as a ClassicBot on another server, can now run `/subtopic` in a ClassicBot room. Inside a sub-topic thread, `/ctx`, `/model`, `/pause`, `/wake` and `/collab` act on that sub-topic. A bot with no fleet admins now says so and names the `access.allowed_users` key to set.
