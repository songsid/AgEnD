# Raw frame provenance (Prism on #5716)

Each fixture is run 2's raw `tmux capture-pane -p` text with exactly two kinds of replacement, and nothing else:
- the scratch work folder `<AUDIT_DIR>/run-105746/work` → `/home/user/project`;
- the scratch home `<AUDIT_DIR>/run-105746/h-v3-{120,80}` → `/home/user`.

The raw files stay on the capturing host (they name private paths). Their SHA-256, and the fixture's, are below; the
coordinator can hash the raw files on that host, and the author can send any raw frame's text on request.

| file | raw SHA-256 | fixture SHA-256 |
|---|---|---|
| `after-turn-120.pane.txt` | `8778f5495b2bb3c7c13e7b09b2e6d53812edd4c3d453b795869716dff0e3959f` | `5c724590433a9858ba7aa5602bab9015e8c46691c0776f64331667a68f711e7e` |
| `after-turn-80.pane.txt` | `52064d4aa90eae460b23c4fa53c4e8bf589a5d42dc6639046d11a56a8c70911e` | `0d60c16109e0d16ed5a6dadfa2f619452fac1b22ba4b053142a819a77543af48` |
| `busy-120.pane.txt` | `2efb8bb7780240a8ba972c77cfe816318f7951eb7f8bec5860410742ba3656c4` | `296c71f730360aa70e763d7af5ac5cb6a56ad9c5b2c709e98e618766c70c9721` |
| `busy-80.pane.txt` | `1bd1f2c9693ea57e97eac5127cd947bc2235a9e322f64bdeb21664be54e5a62f` | `2cf61474d014c75d9a8fdcaa5f21cad5393c6d26dd7e50d0f88dbbe5e3f484e0` |
| `idle-120.pane.txt` | `b90c2fe319713e6cb449622340ddea911e1a326fb42e90499d097e931f50cb52` | `c96a9570c02bd05df35c5788e9eb0873490394c93860cd6eb52d807d9187f4cb` |
| `idle-80.pane.txt` | `9cb55038a39d900d93985fa723efb9a7f572cce8bcfe4d5a20bc02594c0f69c6` | `dcb846a5c663b3e77bb4960543cffd47bebc599d0a6fc52e7888ddd01f241396` |
| `login-wall-120.pane.txt` | `e2a51a7f9806415af3b3b8e57af92a3114cc773940514ff51e094784bb730715` | `e2a51a7f9806415af3b3b8e57af92a3114cc773940514ff51e094784bb730715` |
| `login-wall-80.pane.txt` | `e2a51a7f9806415af3b3b8e57af92a3114cc773940514ff51e094784bb730715` | `e2a51a7f9806415af3b3b8e57af92a3114cc773940514ff51e094784bb730715` |
| `resume-120-settled.pane.txt` | `5dd4e9e731e10d9cd200029b6118a5dd90811f0739d3d7950425ccf2b45f6e62` | `b34a7c43972563602f68c769bea80220e9751a10facf89787fc945a6713e0812` |
| `resume-80-settled.pane.txt` | `7443090c3a5c1029d5070d8cda5a9ec4b48364b279c25a8bfd57be358e97d3f6` | `246e6f959003615c033b8b61a877b28f1e6028dd8a858db2f0f0002dd7781ff8` |
| `session-id-120.pane.txt` | `20f6f78d24dc632e0084450ac4969a01e54e0042aa289a125705674fa7f9d14e` | `722106016978f707b48a7d363757aac9f5ef618eb0c87acf91ad8212ba8f06af` |
| `session-id-80.pane.txt` | `d62e476c911e335fe0a5fbb29775995b755b3e06c57e8e07eb6e02540c11b31c` | `39d6f0add6cb800576f806be2380d17c2e227cb76258bee748dbe236cd8d35ba` |
| `trust-120.pane.txt` | `5c355b259cdb2fd8b88102971b7902055caf7c437cb8ebb0dde3d30efef7070b` | `f8f8a09ce346ed101dcbdc22979f81d605c9d0651729b05350b6abe6294819e3` |
| `trust-80.pane.txt` | `32937648387122b17da0e36796f50f2b469fdfb3a90fb682e7ecee51c1e38f57` | `8cd7a633b24b7364caf26241fda5c9ffee669a4cbf14523091ada017888d9b07` |
| `trust-all-120-down.pane.txt` | `7389edf961d00600117a25188df10e8dedce504cf3e4c29e1a59f11ad8c57b3f` | `7389edf961d00600117a25188df10e8dedce504cf3e4c29e1a59f11ad8c57b3f` |
| `trust-all-120.pane.txt` | `a5910d307343cf28cc9ee9298e1d821478aed8f044c38ada8a00fcb45ee48555` | `a5910d307343cf28cc9ee9298e1d821478aed8f044c38ada8a00fcb45ee48555` |
| `trust-all-80-down.pane.txt` | `3d2c8b7f289baababb35ce23f7cb9d0bf72ad6b1a68e2e79c7f570753d365199` | `3d2c8b7f289baababb35ce23f7cb9d0bf72ad6b1a68e2e79c7f570753d365199` |
| `trust-all-80.pane.txt` | `b72903810b893ccf48d25ffcc1c873a786493add1516d6667a29343f8c193454` | `b72903810b893ccf48d25ffcc1c873a786493add1516d6667a29343f8c193454` |
