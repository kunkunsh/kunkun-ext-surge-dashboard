# kunkun-ext-surge-dashboard

Clean-room, read-only Surge HTTP API web dashboard and Kunkun extension UI.

- **License:** Apache-2.0
- **Status:** Slice `S0` (`@surge-dashboard/contract`, `@surge-dashboard/core`, `@surge-dashboard/client`)

## Workspace Packages (`S0`)

- `packages/contract` (`@surge-dashboard/contract`) — Closed `zod` schemas, TypeScript types, read-only v1 `GET` route allowlist, `ProfileSchema` (non-secret metadata only), coded errors, and contract version.
- `packages/core` (`@surge-dashboard/core`) — Host-free domain logic (`node:*`-free and DOM-free): profile & `host+port` canonicalization/validation, SSRF & DNS-rebinding address-class checks, `X-Key` validation & `SessionKeyStore`, `redactSecrets()`, and polling/staleness state machine.
- `packages/client` (`@surge-dashboard/client`) — Typed `SurgeClient` over injectable `SurgeTransport`, fetch-based transport, and optional Node DNS-pinning transport helper.

## Commands

```bash
pnpm install
pnpm --filter @surge-dashboard/contract --filter @surge-dashboard/core --filter @surge-dashboard/client typecheck
pnpm --filter @surge-dashboard/contract --filter @surge-dashboard/core --filter @surge-dashboard/client test
```
