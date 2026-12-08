---
section: Added
---
- **The Fleet log now records each step of connecting to a Hub (#4982).** When connecting a Fleet to a Hub fails, the log on the computer running AgEnD has one line per step: the Hub address and port, how long it took, and the network error or the Hub's answer. Support can ask for them with one command: `grep -E 'hub_company_join|settings_confirmation' ~/.agend/daemon.log | tail -n 80`. The Hub also logs each connection request it refuses. The lines hold only steps, addresses, times and codes.
