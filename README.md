# kunkun-ext-surge-dashboard

Clean-room, read-only Surge HTTP API web dashboard and Kunkun `frame` extension UI.

- **License:** `Apache-2.0` (see [LICENSE](./LICENSE) and [NOTICE](./NOTICE))
- **Scope:** Read-only v1 monitoring against the documented Surge HTTP API (`manual.nssurge.com`)

## Architecture

This repository follows a contract-first multi-surface layout:

- `packages/contract` (`@surge-dashboard/contract`) — Closed `zod` schemas, TypeScript types, read-only v1 `GET` route allowlist (12 routes), non-secret `ProfileSchema`, coded error types, and contract version.
- `packages/core` (`@surge-dashboard/core`) — Host-free domain logic (`node:*`-free and DOM-free): profile & `host+port` canonicalization/validation, SSRF & DNS-rebinding address-class checks, `X-Key` validation & volatile `SessionKeyStore`, `redactSecrets()`, and polling/staleness state machine.
- `packages/client` (`@surge-dashboard/client`) — Typed `SurgeClient` over injectable `SurgeTransport`, `fetch`-based transport, and Node DNS-pinning transport (`@surge-dashboard/client/node`).
- `packages/web-ui` (`@surge-dashboard/web-ui`) — Host-free React UI (6 views, profile manager, masked `SessionKeyStore` key prompt, error/stale banners).
- `apps/web` (`@surge-dashboard/web`) — Standalone browser SPA (Vite, relative `./assets/` URLs) + loopback-only local Companion Proxy (`127.0.0.1` / `::1`).
- `integrations/kunkun` (`@surge-dashboard/kunkun`) — Thin Kunkun `frame` plugin adapter (`network:profile-request` permission, `kkrpc` `RPCChannel` bridge, relative Vite build).
- `tests/e2e` — End-to-end tests against a synthetic Surge HTTP API server covering both Standalone Web (`apps/web`) and Kunkun `frame` (`integrations/kunkun`).

## Security & Read-Only v1 Scope

- **Read-only v1:** Only the 12 documented read-only `GET /v1/*` routes are permitted (`/v1/requests/recent`, `/v1/requests/active`, `/v1/traffic`, `/v1/traffic/speed`, `/v1/devices`, `/v1/policies`, `/v1/policy_groups`, `/v1/policy_groups/select`, `/v1/rules`, `/v1/capture/sessions`, `/v1/dns`, `/v1/events`). Mutating endpoints (`POST /v1/policy_groups/select`, `POST /v1/requests/kill`, `POST /v1/devices`, `POST /v1/dns/flush`, `POST /v1/test/dns_delay`, capture/MITM toggles) are excluded.
- **Session-only `X-Key`:** API keys are stored exclusively in volatile memory (`SessionKeyStore`), transmitted only via the `X-Key` request header (never URL query params), redacted from errors/logs, and cleared on disconnect or `pagehide`.
- **Network hardening:** Enforces `redirect: "manual"` (`REDIRECT_BLOCKED` on 3xx), 5 MB (`5_000_000` bytes) response body limit (`PAYLOAD_TOO_LARGE`), request timeouts (`TIMEOUT`), SSRF/DNS-rebinding checks, and loopback-only `http://` unless `allowInsecureRemoteHttp` is explicitly opted in.

## Standalone Web + Companion Proxy (`apps/web`)

Because Surge's HTTP API does not document CORS or `OPTIONS` preflight headers, `apps/web` defaults to routing requests through a user-started local Companion Proxy:

1. Start the local Companion Proxy (binds to `127.0.0.1` only, validates strict single-origin `Origin` & `OPTIONS` preflight, and requires a per-run `X-Companion-Token`):
   ```bash
   pnpm --filter @surge-dashboard/web companion
   ```
2. Start or build the standalone web SPA:
   ```bash
   pnpm --filter @surge-dashboard/web dev
   # or production static build:
   pnpm --filter @surge-dashboard/web build
   ```
3. Paste the Companion Proxy URL (`http://127.0.0.1:6179`) and per-run `X-Companion-Token` into the UI, then enter your Surge `X-Key` for the session.

## Kunkun `frame` Mode (`integrations/kunkun`)

`@surge-dashboard/kunkun` runs as a Kunkun `frame` command (`dist/index.html`) requesting only `network:profile-request`:

- Communicates with the Kunkun Host exclusively over `kkrpc` (`frame.hello`, `frame.getSurface`, `frame.getTheme`, `frame.ready`, `network.profileRequest`).
- Never bundles `apps/web`'s companion proxy or `node:*` modules, and never persists `X-Key` to `localStorage`, `sessionStorage`, `IndexedDB`, cookies, or Kunkun plugin storage.
- Build the Kunkun frame bundle:
  ```bash
  pnpm --filter @surge-dashboard/kunkun build
  ```

## Surge Version & Endpoint Notes

- **Devices (`GET /v1/devices`):** Available on **Surge Mac 4.0.6+** only. On Surge iOS (`404`), the **Devices** view gracefully displays a *"Surge Mac only (4.0.6+)"* notice.
- **Traffic Speed (`GET /v1/traffic/speed`):** Available on **Surge iOS 6.1.0+ / Mac 6.13.0+**. On older versions (`404`), **Traffic Statistics** falls back to client-computed rate deltas across polling intervals using `GET /v1/traffic`.
- **Logbook (Event Center) (`GET /v1/events`):** Displays Event Center entries. Surge's persistent Logbook (`surge-cli logbook`) has **no REST HTTP API route**, which is explicitly noted in the view.

## Verification Commands

```bash
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm run test:e2e
pnpm --filter @surge-dashboard/web build
pnpm --filter @surge-dashboard/kunkun build
pnpm run audit:cleanroom
```
