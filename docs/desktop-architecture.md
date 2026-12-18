# Desktop application architecture and delivery plan

Status: implementation in progress. This document records the intended architecture and acceptance criteria; it is not a claim that every phase is complete.

## Decisions

- Keep the Tauri frontend bundled in the installer. Do not load the hosted website as the desktop UI.
- Keep the existing React application and shared API client.
- Keep IndexedDB as the local store. The existing `local-store.ts`, `offline-data.ts`, sync snapshot and mutation outbox are already the foundation for offline tasks, notes and projects.
- Keep Cloudflare Worker + Durable Object as the authoritative shared backend.
- Keep browser authentication cookie-based. Desktop authentication must be separately designed and must not weaken browser SameSite/CSRF protections.
- Do not put a long-lived desktop credential in the Vite bundle, localStorage, IndexedDB, or logs.
- Desktop credentials must be stored through an OS-backed credential facility, and the native layer must restrict outbound requests to the configured Talorys API origin.
- Do not migrate IndexedDB to SQLite as part of this work. That would add a second persistence implementation without a demonstrated need.

## Target request flow

Browser:
`React -> relative /api -> Pages Function -> private Worker -> Durable Object`

Desktop:
`React -> narrow Tauri command/API bridge -> HTTPS Talorys Worker -> Durable Object`

The native bridge is responsible for desktop credential storage and authenticated transport. It must not become a generic arbitrary-URL proxy. Only the configured Talorys API origin and approved API paths should be reachable.

## Desktop authentication requirements

1. Add a dedicated desktop session issuance path, reusing the existing server-side session lifecycle and revocation semantics.
2. Return the desktop credential only to a verified desktop-origin request and only after successful owner-password verification.
3. Store the credential in the operating system credential store, not frontend storage.
4. Authenticate desktop API calls with a dedicated bearer scheme that is distinct from remote integration tokens.
5. Validate desktop sessions through the existing session table and HMAC derivation.
6. Revoke the current desktop session on logout; password reset/change and revoke-others operations must continue to invalidate sessions.
7. Ensure the desktop bearer path cannot bypass authorization or accidentally inherit the remote integration token's broader middleware bypass.
8. Keep browser cookie and CSRF behaviour unchanged.
9. Never log passwords, session tokens, or authorization headers.

## Offline requirements

- The bundled UI must launch without a network connection.
- A previously authenticated installation may show its local workspace subject to the existing offline-session policy.
- Tasks, notes, projects and the Today overview must read from IndexedDB when offline.
- Supported local mutations must remain in the outbox until the server acknowledges them.
- Reconnection should trigger a sync attempt; failures must leave mutations queued.
- The UI must show offline state and pending mutation count even when disconnected.
- Chat, web search, fresh server data, cloud automations and other server-only functions must fail with a clear connection message, not appear to work offline.
- A new installation with no prior snapshot must not imply that remote data is available offline.

## Synchronization safety requirements

Before changing sync semantics, inspect and test the server mutation application rules. Verify idempotency, ordering, parent/child relationships, deletion tombstones, conflict outcomes and retry behaviour. Never acknowledge a mutation until the server has returned its mutation ID as accepted. Do not clear the outbox on network errors, server errors, or expired authentication.

## Delivery phases

1. **Transport:** introduce a shared transport abstraction. Browser stays same-origin; Tauri uses the native bridge. Support JSON, abort signals, error mapping and streamed chat.
2. **Authentication:** add revocable desktop sessions and OS credential storage. Keep browser auth unchanged.
3. **Offline integration:** verify IndexedDB under Tauri, first-login snapshot loading, offline session restoration and local CRUD.
4. **Sync reliability:** test conflicts, retries, interrupted requests, deletion and relationship ordering; fix any demonstrated defects.
5. **Connectivity UX:** persistent offline state, pending count, automatic reconnect sync, manual retry and clear server-only feature errors.
6. **CI/release:** typecheck, unit tests, backend tests, Tauri Windows build, fresh-install/restart tests, offline/online smoke tests and credential-bundle inspection.

## Acceptance checklist

- [ ] Tauri launches with no internet and renders the bundled UI.
- [ ] Desktop login reaches the production API and succeeds.
- [ ] Desktop session survives application restart without exposing the credential to JavaScript.
- [ ] Browser login still works with the existing cookie model.
- [ ] A first online login fetches and stores a sync snapshot.
- [ ] Previously synced tasks, notes and projects remain available offline.
- [ ] Offline create/update/delete operations persist locally and appear in the outbox.
- [ ] Reconnection syncs accepted mutations and retains failed mutations.
- [ ] Concurrent web/desktop edits have deterministic, tested conflict behaviour.
- [ ] Logout clears local private data and revokes the desktop session.
- [ ] Remote session revocation is enforced on the next online request.
- [ ] Chat and other server-only features explain that a connection is required.
- [ ] Windows installer builds in CI and passes online/offline smoke tests.

## Known current-state observations

- `apps/web/src/lib/api.ts` currently uses relative `/api` fetches and same-origin credentials.
- `apps/web/src/lib/local-store.ts` already provides IndexedDB entity, cache, outbox, deletion and metadata stores.
- `apps/web/src/lib/offline-data.ts` already implements cached reads and local mutations for core work data.
- `apps/agent/src/api/routes/sync.ts` exposes snapshot and mutation endpoints behind the authenticated API.
- `apps/agent/src/api/middleware.ts` currently authenticates browser sessions through HttpOnly cookies and applies CSRF protection to state-changing requests.
- `apps/web/src-tauri/tauri.conf.json` already bundles `../dist`; the desktop UI should remain bundled.
- The service worker in `apps/web/public/sw.js` does not cache the website. Tauri's bundled assets do not depend on that service worker.
