---
section: Fixed
---
- **A MySQL or MariaDB password written right after `-p` (`mysql -u root -pS3cret shop`) is now hidden in the Log, the chat's activity steps and permission cards, in the common ways of writing the command (#3731).** Other `-p` flags (`mkdir -p`, `ssh -p 8080`) are shown as before.
