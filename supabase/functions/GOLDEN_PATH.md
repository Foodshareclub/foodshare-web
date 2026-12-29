# Golden path: new edge functions

The paved road for `supabase/functions/`. A new function created this way
inherits logging, auth, validation, rate limiting, and tests **by construction**
— not by copying an existing function and hoping nothing is missed.

## Scaffold a new function

```sh
bun run scripts/new-edge-function.ts <name>     # e.g. widgets  ->  api-v1-widgets
```

Creates, and refuses to overwrite:

```
supabase/functions/api-v1-<name>/
  index.ts                 # Deno.serve(createAPIHandler({...}))
  lib/schemas.ts           # zod request schemas
  lib/handlers/index.ts    # handleExample(ctx) — your logic goes here
supabase/functions/__tests__/api-v1-<name>.test.ts
```

Then verify:

```sh
deno test --allow-all supabase/functions/__tests__/api-v1-<name>.test.ts
cd supabase/functions && deno task check        # tsrs typecheck
```

## What you inherit (free, from `createAPIHandler`)

`index.ts` wraps everything in `createAPIHandler` (`_shared/handler/factory.ts`),
so each request gets, without any handler code:

- **Logging + error tracking + tracing** — `logger`, `trackError`, request spans,
  correlation/request ids (`ctx.ctx.requestId`).
- **Auth** — `requireAuth: true|false`; `ctx.userId` when authenticated. CSRF
  origin checks and `service-auth` for service-to-service callers.
- **Validation** — a route's `schema` (zod) parses `ctx.body` before the handler
  runs; malformed input is rejected at the edge.
- **Rate limiting** — in-memory + distributed (`check_rate_limit`), `keyBy`
  ip/user/device, fails closed.
- **Idempotency, versioning, CORS, security headers.**
- **Supabase clients** — `ctx.supabase` (RLS-bound) and `ctx.rpcClient`
  (service-role) are already on the context.

Handlers stay lean: read `ctx`, use `ctx.supabase`/`ctx.rpcClient`, return
`ok(data, ctx)` / `created(data, ctx)` / `noContent(ctx)` / `paginated(...)`
from `_shared/handler/responses.ts`. Throw `ValidationError`/`ServerError`
from `_shared/errors.ts` for error responses.

## Tests

Generated tests import the handler directly and mock the `HandlerContext`
(see `_shared/__tests__/test-utils.ts` for the shared harness:
`createMockRequest`, `setupTestEnv`, `parseJsonResponse`, `assertResponseStatus`).
Pin the boundary your function owns — schema bounds, auth stance, the write
path — the way `api-v1-appeals.test.ts` pins its remedy path.

## CI enforcement

`__tests__/golden-path.test.ts` is the contract: it asserts the generator emits
functions that wire `createAPIHandler` (auth + rate limit + shared handler) and
ship a runnable test. It runs in the normal `deno task test` gate, so the paved
road cannot silently rot.

## When NOT to use the scaffold

Webhook receivers with signature verification (`*-webhook`), bots
(`telegram-bot-*`, `whatsapp-bot-*`), and cron-driven workers do not fit the
request/response `createAPIHandler` shape. Follow the nearest existing example
for those; the scaffold is for API functions.
