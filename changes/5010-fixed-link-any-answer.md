---
section: Fixed
---
- **The fixed public link opens on a network that blocks its own address (#5010).** Before, a block page, a cut connection or another answer from that network stopped it at "Wait for the public address to answer". Now, if Cloudflare's tunnel settings send the address to this computer, the link opens and is sent, with a note that other networks, such as a phone on mobile data, should open it. This also counts when the settings send it to `http://0.0.0.0:<port>`, through a wildcard route, or after a route for another path of the same address. Settings → Access & security → Test connection shows this case as a warning instead of a failure.
