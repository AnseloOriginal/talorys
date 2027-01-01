# Use Talorys from Claude (MCP)

1. In Talorys Settings, turn on remote access and create a token (`write` to let Claude make changes).
2. In Claude, add a custom connector with the URL `https://<your Talorys address>/api/connect`.
3. Add the request header `authorization` with the value `Bearer tal_…`.

Deletions, note rewrites and plan proposals are not offered, because they need approval inside Talorys.
A `write` token can change anything the offered tools cover. Revoke it in Settings at any time.
