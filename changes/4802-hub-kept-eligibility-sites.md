---
section: Changed
---
- **On a Hub with roles or group permissions, administration pages and the checks on a manually connected Fleet's owner no longer ask the organization directory on each request (#4802).** They use the answer the Hub already keeps from sign-in and its 12-hour re-check. Someone the directory has disabled keeps that access for up to 12 hours (13 at most) unless an administrator uses **Check a person with the directory**, which applies at once. Issuing join codes and approving Fleets still ask the directory each time. Checks that depend on AD group membership still ask on each request until a later update.
