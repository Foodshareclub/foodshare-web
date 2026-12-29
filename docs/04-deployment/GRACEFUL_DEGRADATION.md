# Graceful Degradation Contract

What FoodShare shows when the estate is not fully up: database down, edge
functions down, the Cloudflare tunnels flapping, or the visitor's own network
gone. The contract has three legs — **cached content**, **queued writes**,
**clear errors** — and every leg names the mechanism that implements it and
the test that pins it. A degradation path without a test is a rumor.

Scope: the web app (`foodshare-web`). The mobile apps hardcode
`api.foodshare.club` and have no offline cache today; an estate outage takes
them to their own error states, which is recorded here as a known posture, not
a contract leg (see [Mobile posture](#mobile-posture)).

## Failure modes and what each shows

| Failure                                        | Reads show                                                                                                        | Writes do                                                                                                        | Error surface                                                                                                                                                 |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Database down (PostgREST/DB)                   | Server cache serves last `unstable_cache` entries until revalidation fails; `/api/health` answers 503 `unhealthy` | Server actions fail with `databaseError` via `withErrorHandling`; the client never sees a stack trace            | `MaintenanceBanner` appears after 3 consecutive health failures; route `error.tsx` boundaries catch render failures with `ErrorDisplay`                       |
| Edge functions down                            | Same as DB for cached reads; live geofence reads fail                                                             | Same as DB                                                                                                       | Same banner; `OfflineIndicator` does NOT fire (the device is online) — the banner is the signal                                                               |
| Tunnels flapping / origin unreachable          | Last server-rendered HTML and cached segments; a failed SSR shell is not "a confirmed feed"                       | Requests fail at the network layer                                                                               | `MaintenanceBanner` (health route itself is behind the tunnel — a tunnel outage shows the banner only if the page shell loaded); outage runbook owns recovery |
| Visitor offline (`navigator.onLine === false`) | Last confirmed feed page hydrates from the localStorage snapshot instead of a false empty state                   | Chat messages park in the persistent outbox and replay on reconnect; other writes fail fast with a clear message | `OfflineIndicator` shows "You're offline"; publish modal refuses with "No internet connection. Please check your network and try again."                      |
| Redis (Upstash) down                           | App runs on local fallbacks; `/api/health` reports `degraded`, never `unhealthy`, for Redis alone                 | Unaffected                                                                                                       | No banner for Redis-only degradation below the failure threshold                                                                                              |

## Leg 1 — Cached content

The last confirmed state beats a false empty state.

- **Server**: `unstable_cache` with tag invalidation (`src/lib/data/cache-keys.ts`),
  route-segment `revalidate`, and Redis as the distributed tier. When the DB is
  down, cached segments keep serving until revalidation fails; the health route
  is the instrument that says so.
- **Client feed snapshot**: `src/lib/location/nearby-feed-cache.ts` stores a
  versioned, per-product-type localStorage snapshot of the geofence feed
  (posts, radius, center, cursor). Hydration fires only when the live read
  failed, `navigator.onLine` is false, and no feed is on screen — a failed
  refetch never swaps a visible feed for an older cache. Every entry point
  swallows storage errors: no snapshot degrades to existing behavior.
  - Pinned by: `src/__tests__/lib/nearby-feed-cache.test.ts`,
    `src/__tests__/components/HomeClient.offline-feed.test.tsx`.
- **In-memory SWR**: `src/lib/api-cache.ts` dedupes in-flight requests and
  serves stale entries while revalidating; it is a latency reducer, not an
  outage mechanism — it does not survive a reload.

## Leg 2 — Queued writes

Writes that matter queue; writes that cannot be queued fail loudly.

- **Chat outbox**: `src/lib/chat/offlineOutbox.ts` + `src/hooks/useChatOutbox.ts`.
  Undeliverable messages park in localStorage with a stable client-generated
  `clientId` (dedupe key, retry identity, UI identity), capped at 50 entries
  with a 7-day TTL so a stale queue cannot replay week-old messages. The flush
  loop is single-flight: concurrent `online` events and manual retries never
  double-send; entries leave the queue only after confirmed success; failures
  back off and resume on the next trigger.
  - Pinned by: `src/__tests__/lib/chat/offlineOutbox.test.ts`,
    `src/__tests__/hooks/useChatOutbox.network-loss.test.ts` (offline → queue
    → reconnect → exactly-once, in order).
- **Listing publish is NOT queued**: `PublishListingModal` refuses with a clear
  "No internet connection. Please check your network and try again." message
  when `navigator.onLine` is false. Image
  upload + post creation is a multi-step transactional flow; a partial queue
  would publish listings the server never validated. This is a deliberate
  contract decision, not a gap.
- **Server actions**: every mutation routes through `withErrorHandling`
  (`src/lib/errors/server-actions.ts`) and returns a typed `ActionResult` —
  the client renders the message, never a raw exception.

## Leg 3 — Clear errors

Every failure mode has a named surface; no failure is silent.

- **`MaintenanceBanner`** (`src/components/maintenance/MaintenanceBanner.tsx`):
  polls `/api/health`, shows the banner only after 3 consecutive failures
  (single probe flaps never page the user), hides on recovery, is dismissible,
  and backs off polling 5→10 min. The health route probes the product-data
  view (`posts_with_location`), not the PostgREST root — a probe that reports
  the wrong thing is worse than no probe.
  - Pinned by: `src/__tests__/components/MaintenanceBanner.test.tsx`,
    `src/__tests__/api/health-route.test.ts`.
- **`OfflineIndicator`** (`src/components/ui/offline-indicator.tsx`): mounted
  in the root layout; shows "You're offline" on the `offline` event and hides
  on `online`. It reflects the device's network state only — it never claims
  the estate is up or down.
  - Pinned by: `src/__tests__/components/OfflineIndicator.test.tsx`.
- **Route error boundaries**: `src/app/error.tsx` (root, forwards to Sentry
  with the digest) plus per-segment `error.tsx` files render `ErrorDisplay`
  with a reset action. A segment that fails renders its boundary, not a blank
  page.
- **`/api/health`** (`src/app/api/health/route.ts`): the estate's statement
  about itself — `healthy` / `degraded` / `unhealthy` with per-service states
  and latency. Redis-only degradation reports `degraded`; database down
  reports 503. The banner and the ops watchers read this route, so it must
  keep telling the truth (see its test file's header for the incident that
  taught that).

## Invariants

1. A failed read never renders as "nothing here" — the empty state requires a
   confirmed empty result, not a failed request.
2. A cached view never masquerades as live: the snapshot restores the radius
   and center it was searched at, and a visible feed is never replaced by a
   stale one.
3. Queued messages replay exactly once, in order, and only after confirmation;
   an ambiguous send retries the SAME `clientId`.
4. The banner needs 3 consecutive failures — one flap is not an outage.
5. No degradation path swallows its own failure silently: storage errors
   degrade to "no cache", never to a crash.

## Mobile posture

`foodshare-app` hardcodes `https://api.foodshare.club` / `https://foodshare.club`
(`APIClient.swift`), so any tunnel outage takes the production app down with
the site. The app has no offline content cache and no write outbox today; its
degradation surface is its own network error states. Bringing the app to this
contract is separate work — do not read this doc as covering it.

## Recovery pointers

- Tunnel outage: `docs/04-deployment/CLOUDFLARE-TUNNEL-OUTAGE-RUNBOOK.md`
- Tunnel flapping: `docs/04-deployment/CLOUDFLARE-TUNNEL-FAILOVER-RUNBOOK.md`
- Watchdog: `docs/04-deployment/WATCHDOG_RUNBOOK_2026-11-16.md`
- Caching internals: `docs/context/CACHING.md`
