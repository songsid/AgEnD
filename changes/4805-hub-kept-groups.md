---
section: Changed
---
- **The Hub no longer asks the organization directory about a person's AD groups on each request (#4805).** Group permissions, group roles, sharing with an AD group and AI-app group rules use the group membership the Hub keeps for each person, read again every 12 hours while it is in use. Someone removed from an AD group keeps that group's access for up to 12 hours (13 at most), unless an administrator uses **Check a person with the directory**, which applies at once. Someone added to a group gets access at the next check. Delivering a company-join credential and registering a Fleet or shared agent still check the directory each time.
