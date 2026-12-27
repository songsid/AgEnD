# OpenCode 1.19.6 Styled Permission Fixtures (`S-871` / `M-5670`)

Captured live inside an offline `bwrap --unshare-all --clearenv` sandbox against a loopback OpenAI-compatible stub (`127.0.0.1:18786`, zero network, zero credentials) using OpenCode 1 `1.19.6` (`sha256: aab0a58cd7fc5a1f17495b76c08e79989d331653d8b63156aca2f6e9e36d1173`) at 120×40:

- `01-normal-cur0` / `02-normal-cur1` / `03-normal-cur2`: `△ Permission required` (`Allow once   Allow always   Reject`) at cursor 0, 1, and 2 (plain text identical; ANSI pill highlight moves).
- `04-always-cur0` / `05-always-cur1`: real `△ Always allow` Page 2 (`Confirm   Cancel`) at cursor 0 and 1.
- `06-after-always-esc`: Page 1 immediately after pressing `Escape` on Page 2 (returns to cursor 0).
- `08-wrap300`: 300-character wrapped single-line shell command (`boxHeight = 12 < 15`, unclipped).
- `10-long45`: 45-line shell command (`boxHeight = 15`, hits OpenCode's 15-row silent-clip ceiling showing `echo line-1..7`).
- `12-ext-dir`: `external_directory` permission prompt.
