# Deployment

The installer below publishes the **upstream** release. To deploy this fork, use
the GitHub workflow described in the [README](../README.md#4-deploy).

## One command

```bash
npx create-talorys@latest
```

### What the installer does

| Step | Implementation |
| --- | --- |
| Check Node.js ≥ 22.12 and bundled Wrangler | `requirements.ts`, `scaffold.ts` |
| Authenticate and choose the Cloudflare account | Wrangler OAuth / `wrangler whoami` |
| Allocate a unique Worker name | `install.ts` |
| Write the local manifest and deployable artifacts | `manifest.ts`, `scaffold.ts` |
| Build a single Worker config with static frontend assets | `config.ts` |
| Check Workers AI model availability | `wrangler ai models schema` |
| Deploy one Worker with the SQLite Durable Object | `wrangler deploy` |
| Store owner, session, push and integration secrets | `wrangler secret bulk` |
| Verify the live `workers.dev` URL | `verify.ts` |

There is **one Cloudflare deployment resource**: a Worker that serves the web
frontend and handles the API. The frontend is bundled as Worker static assets;
`/api/*` requests are routed through the Worker first. No Pages project,
Pages Function, service binding, or Pages permission is needed.

### Generated Worker config

The installer writes `agent/wrangler.jsonc` using the same deployment model as
`.github/workflows/deploy-cloudflare.yml` and
`apps/agent/wrangler.standalone.jsonc`:

```jsonc
{
  "name": "talorys-<id>-agent",
  "main": "worker.js",
  "compatibility_date": "2026-10-01",
  "compatibility_flags": ["nodejs_compat"],
  "workers_dev": true,
  "assets": {
    "directory": "../web/dist",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/api/*"]
  },
  "ai": { "binding": "AI" },
  "durable_objects": {
    "bindings": [{ "name": "TalorysAgent", "class_name": "TalorysAgent" }]
  },
  "migrations": [{ "tag": "v1", "new_sqlite_classes": ["TalorysAgent"] }]
}
```

The installer prints and records the actual `workers.dev` URL reported by
Wrangler. The owner password is hashed locally; secrets are sent to Cloudflare
through stdin and are never written to the manifest.

### Existing installations created by the older Pages installer

Running `npx create-talorys@latest update` in an existing installation changes
the existing Worker to serve both the frontend and API, then records its
`workers.dev` URL. The existing Pages project is **not deleted**; it is simply
no longer part of the active deployment. This avoids destructive cleanup and
preserves the existing Worker and Durable Object data.

### Manual one-Worker deployment

For a source checkout, the equivalent workflow is:

```bash
npm ci
npm run build -w @talorys/web
cd apps/agent
npx wrangler secret put OWNER_PASSWORD -c wrangler.standalone.jsonc
npx wrangler secret put SESSION_SECRET -c wrangler.standalone.jsonc
npx wrangler deploy --config wrangler.standalone.jsonc
```

The standalone source config names the production Worker `talorys`; the
installer uses a unique name per installation to avoid collisions.

## Push notifications

Web Push needs a VAPID key pair stored as two Worker secrets. The installer
creates them on a fresh install, and `npx create-talorys@latest update` adds
them to an installation made before push existed. Existing keys are never
replaced, because new keys would disconnect every subscribed device.

Without the keys everything else works: `/api/health` reports `"push": false`
and Settings shows push as unavailable. To add them by hand (for example to a
one-Worker deploy), generate a P-256 pair in the usual base64url form, such as
with `npx web-push generate-vapid-keys`, and store both:

```bash
npx wrangler secret put VAPID_PUBLIC_KEY    # add -c wrangler.standalone.jsonc for a one-Worker deploy
npx wrangler secret put VAPID_PRIVATE_KEY
```

The optional `VAPID_SUBJECT` (`mailto:you@example.com` or an `https://` URL)
is the contact push services see. It defaults to the app's own URL as recorded
when each device subscribed. Set it with `npx wrangler secret put VAPID_SUBJECT`;
a plain variable would be dropped when an update regenerates the Worker config.

### Verify a deployment on real Chrome

Mocked `PushManager` tests cannot prove connectivity to Google's push service.
After deploying the Worker and frontend from the same release, verify both
Windows Chrome and physical Android Chrome over HTTPS:

1. Sign in and open **Settings → General → Push notifications**. In Chrome's
   site settings, set Notifications to **Ask** for the Talorys origin. Confirm
   `/sw.js` loads, and in `chrome://serviceworker-internals` or DevTools confirm
   the root-scope worker is activated.
2. Turn on **Push notifications on this device**. The status should progress
   through **Turning on…** to **On** only after the browser grants permission
   and `POST /api/push/subscriptions` succeeds. The device list should gain one
   device marked **This device**, not a duplicate on repeated attempts.
3. Reload the page. The status should check the existing browser subscription
   and return to **On**. Remove that device from another session and reload:
   the switch must return to **Off** even though Chrome retains its browser
   subscription. Turning it on must reuse that subscription.
4. Use **Send a test**, including once with Talorys closed. Confirm a system
   notification arrives and its click opens the same-origin Talorys app.
5. Turn the switch off. Both the device row and browser subscription should be
   removed. Re-enable and repeat the test notification.
6. In DevTools, block the subscription request or make it fail once. A visible
   **backend** error must remain until dismissed, and **Retry** must make one
   new request; there must be no automatic retry loop. Also test denied
   notification permission and confirm the site-settings guidance appears.
7. To check the storage regression, deny storage writes in the test profile
   (or temporarily throw from `Storage.prototype.setItem` in DevTools), then
   register. The current session must still show **On** after backend success;
   after restoring storage, reload must reconcile to the same state.

On Android, use production Chrome with Google services and network access
available. If Chrome reports `Registration failed - push service error`, check
Google Play services, restricted data/battery settings, VPN/firewall policy,
and ordinary connectivity before treating it as a Talorys backend failure.
On Windows, similarly check Chrome background operation and enterprise policy.

Cloudflare Web Analytics is independent of registration. With the existing
`script-src 'self'` policy, Cloudflare's optional injected beacon may report a
CSP violation while push still works; do not relax the application CSP to hide
that message. Test with the analytics injection temporarily disabled if the
extra console messages make diagnosis unclear. Never include subscription
endpoints, keys, cookies, or session tokens in bug reports.

Test VAPID rotation only on a disposable staging installation: after rotating
keys, the old browser subscription must not be shown as confirmed; one manual
attempt should replace it and register the new endpoint without exceeding the
device limit. Existing production keys should not be rotated for this test.

## Idempotency and recovery

- The manifest records the installation id; re-runs reuse the same Worker name.
- Secrets that already exist are never overwritten (the password is not re-asked).
- Workers are updated in place; Durable Object data is retained.
- Legacy Pages projects are left untouched and are not used by the updated deployment.
- Failures mark the manifest `failed` with completed steps; re-running resumes.
- The installer never runs delete commands.
- A non-empty directory without a manifest is refused, so nothing unrelated is overwritten.
- New resource names are checked against existing Workers.

## Updates

`npx create-talorys@latest update` refreshes artifacts, keeps the same names
and Durable Object class, appends (never edits) migrations, keeps secrets, and
re-verifies. Schema migrations run transactionally inside the Durable Object.

## Permissions

OAuth login (default) uses Wrangler's standard scopes. API tokens need Workers
Scripts:Edit, Workers AI:Read and Account Settings:Read. Cloudflare Pages:Edit
is not required.
A Global API Key is never required.

## Publishing the npm package (maintainers)

```bash
npm run build -w create-talorys   # builds dist/ and templates/
npm run test:pack                 # verifies the tarball outside the monorepo
cd packages/create-talorys && npm publish
```

`TALORYS_VERSION` in `packages/shared/src/constants.ts` must equal the package version.

## Real-account smoke test

```bash
CLOUDFLARE_API_TOKEN=… CLOUDFLARE_ACCOUNT_ID=… npm run test:smoke
# add TALORYS_SMOKE_AI=1 to include one streamed Workers AI chat turn
```
