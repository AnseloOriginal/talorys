# Desktop application architecture and delivery plan

Status: merged into `main`. The Windows Tauri bundle, lint, typecheck, build, unit/packaging tests, Playwright E2E suite and real-account smoke test passed in GitHub Actions. The installer artifact is available from the successful [CI workflow run](https://github.com/AnseloOriginal/talorys/actions/runs/50391379032). Automated CI does not replace manual acceptance on each target device; keep the device-specific checks below as a release checklist.

## Decisions

- Keep the React frontend bundled in the Tauri installer.
- Keep the shared API client and IndexedDB local store.
- Keep Cloudflare Worker + Durable Object as the authoritative shared backend.
- Browser authentication remains cookie-based.
- Desktop authentication uses a revocable session from the same server session table.
- Desktop API traffic goes through a small Rust HTTP command. It accepts only `/api/*` paths and an HTTPS server origin; it is not a general HTTP proxy.
- Keep IndexedDB for offline tasks, notes, projects, cached reads, outbox mutations and the desktop session token. This is a pragmatic implementation, not OS-keychain protection: local machine users and WebView JavaScript can access the app's local data. Use a trusted device and log out on shared machines.
- Do not migrate IndexedDB to SQLite as part of this work.

## Request flow

Browser:
`React -> same-origin /api -> Talorys Worker -> Durable Object`

The standard production deployment serves the frontend and API from one Worker. The Pages Function proxy is retained for local development and legacy deployments; it is not required by the current production architecture.

Desktop:
`React -> Tauri invoke -> Rust reqwest client -> HTTPS Talorys Worker -> Durable Object`

The desktop build defaults to the current deployment:
`https://talorys.anselgames2021.workers.dev`

To build the desktop client for another Talorys deployment, set `TALORYS_API_URL` to that deployment's bare origin before running `npm run tauri:build`. Do not include an `/api` suffix or any path. The URL is compiled into the native bridge.

## Desktop authentication

1. The desktop login form uses `POST /api/auth/desktop-login`.
2. The server verifies the owner password using the existing login/rate-limit path and creates a normal server session.
3. The session token is persisted in the desktop's IndexedDB metadata and attached to native API requests as a bearer token.
4. The backend validates that token through the same HMAC-backed `tal_sessions` table used by browser sessions. Personal access tokens remain a separate authentication type.
5. Logout revokes the server session and clears local private data. Password changes, password resets and revoke-others continue to invalidate sessions.
6. Offline access uses the existing local-session freshness window. Revocation cannot be discovered while disconnected; it is enforced on the next online session/request.

The browser still uses its existing HttpOnly SameSite cookie path. The desktop token is not OS-keychain protected in this first functional implementation.

## ActivityWatch integration

The desktop app includes an opt-in ActivityWatch collector. Install and start ActivityWatch separately; its local service must be reachable at `http://127.0.0.1:5600`. In Talorys Desktop, open **Settings → Privacy → ActivityWatch computer activity** to enable collection/upload and choose 7-, 30- or 90-day retention. The collector uses the Tauri/Rust backend to read ActivityWatch; browser builds do not read the local ActivityWatch service. See [ActivityWatch setup](activitywatch.md) for installation, verification and privacy details.

## Offline behaviour

- Tauri bundles the UI, so it can open without internet.
- After a successful online session, the app bootstraps `/api/sync/snapshot` into IndexedDB.
- Tasks, notes, projects and Today use the existing local data/read-cache logic.
- Supported local edits and deletes enter the persistent outbox.
- On reconnection and app startup, queued mutations are retried. The outbox removes only mutation IDs returned by the server; failures remain queued.
- After successful queued sync, the client refreshes its server snapshot.
- Chat and other server-backed features still require connectivity. Desktop chat streams response chunks from Rust to the WebView through a Tauri channel, and the existing SSE parser renders events as they arrive.

## Synchronization behaviour

The Worker applies mutations in deterministic client-timestamp order with idempotent mutation IDs and deletion tombstones. Projects are queued before their tasks/notes; project deletions are queued after dependent updates. The client syncs records sequentially so a failed record does not cause later records to be acknowledged. A successful cycle refreshes the full snapshot, reconciling server-side last-write-wins outcomes.

## Delivery phases

1. **Transport:** implemented native Rust HTTP transport for desktop JSON and chat requests; browser stays same-origin.
2. **Authentication:** implemented desktop login through the existing session service, native bearer requests, server-side revocation and local logout cleanup.
3. **Offline integration:** implemented first-session snapshot bootstrap and retained the existing IndexedDB offline CRUD.
4. **Sync reliability:** retained ordered/idempotent outbox processing and snapshot refresh; requires automated acceptance tests against a real Worker before release.
5. **Connectivity UX:** offline status and pending work indicator are visible; queued sync retries at startup/reconnect and can be retried manually.
6. **CI/release:** merged to `main`; Windows Tauri bundle, full CI test job and real-account smoke test passed for the merge commit. The Windows bundle was uploaded as a workflow artifact. Manual checks on a clean Windows installation and any other supported target remain useful.

## Acceptance checklist

- [ ] Tauri launches with no internet and renders the bundled UI.
- [ ] Desktop login reaches the configured production API and succeeds.
- [ ] Desktop session survives restart.
- [ ] Browser login still works with the existing cookie model.
- [ ] First online login fetches and stores a sync snapshot.
- [ ] Previously synced tasks, notes and projects remain available offline.
- [ ] Offline create/update/delete operations persist locally and appear in the outbox.
- [ ] Reconnection syncs accepted mutations and retains failed mutations.
- [ ] Concurrent web/desktop edits have deterministic, tested conflict behaviour.
- [ ] Logout clears local private data and revokes the desktop session.
- [ ] Remote session revocation is enforced on the next online request.
- [ ] Chat and server-only features explain that a connection is required.
- [x] Windows Tauri bundle builds in CI and the workflow artifact uploads successfully.
- [x] Automated Playwright E2E suite and real-account smoke test pass in CI.
- [ ] Manually install the generated Windows bundle on a clean target device and verify first launch, login, restart persistence and offline/reconnect behaviour.

## Known limitations

- Native chat cancellation signals the Rust request registry, which drops the in-flight HTTP response stream.
- AbortSignals for ordinary JSON queries are not yet forwarded to the native HTTP command; those requests have a 180-second timeout.
- Desktop session tokens are held in IndexedDB, not Windows Credential Manager.
- Offline data cannot discover server-side revocation until reconnecting.
