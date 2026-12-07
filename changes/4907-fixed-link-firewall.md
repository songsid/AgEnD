---
section: Fixed
---
- A fixed public link (your own domain) now opens behind a company firewall. When this computer's network can't reach the link's own address, because a firewall or DNS filter blocks it, opening the link no longer fails at "Wait for the public address to answer". If the tunnel is connected and Cloudflare's tunnel settings send the address to this computer, the link opens. A note says it was checked that way, and to try another network, such as a phone on mobile data, if the link doesn't open. Any answer from the address itself, such as a missing route, the wrong port or another page, still stops it as before. The same applies when the link reopens by itself after a restart.
