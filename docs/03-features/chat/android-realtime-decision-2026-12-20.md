# Android (Skip) chat Realtime — decision: HTTP-only is the accepted architecture

Date: 2026-12-20
Card: t_54afb760 (foodshare board)
Status: decided — no Android code change; `subscribe` stays a deliberate no-op.

## Context

Chat Realtime delivery works end-to-end on iOS and web: backend migration
`20261217080000_chat_realtime_delivery.sql` put `room_participants` + `rooms`
into the `supabase_realtime` publication with a participant-scoped SELECT
policy; iOS subscribes via `SupabaseMessagingRepository+Realtime`
(`realtimeV2` → `postgresChange(InsertAction.self, filter: "room_id=eq.<uuid>")`);
web subscribes via `useUnifiedChat` with a documented degraded-mode polling
fallback (this README → "Realtime Delivery and Polling Fallback").

Android (Skip) uses the on-demand HTTP path
(`AndroidMessagingRepository` → `/functions/v1/api-v1-chat`) and its
`subscribeToMessages` is a deliberate no-op. This card asked whether to wire
Android to the same Realtime contract or document HTTP-only as the accepted
Android architecture.

## Decision

**HTTP-only is the accepted Android chat architecture.** The pinned Skip
toolchain cannot carry the Realtime contract, and the gaps are structural, not
implementation effort. Android delivery semantics are therefore: fetch on
screen open + pull-to-refresh (`.refreshable`), sends via the offline write
queue with idempotency keys, no presence/typing (NoOp service).

## Evidence (verified against the pinned toolchain, 2026-12-20)

The app pins `skip-supabase` 0.4.0 (`Package.swift`:
`https://github.com/skiptools/skip-supabase.git`, exact `0.4.0`). The package
*does* ship a realtime bridge (`SkipSupabaseRealtime`: `realtimeV2`,
`channel()`, `onPostgresChange(AnyAction.self, …)`), but every load-bearing
element of the iOS/web contract is missing or unwired on the Android side:

1. **No server-side filter.** The bridge's `onPostgresChange` doc states the
   `filter` parameter is "Not yet wired through on Android", and the Kotlin
   helper confirms it: `RealtimeFlowHelper.anyChangeFlow` sets only `table`
   (`Sources/SkipSupabase/Skip/RealtimeFlowHelper.kt`; `PostgresChangeFilter`
   is imported but never applied). The iOS contract is
   `room_id=eq.<uuid>`-filtered; unfiltered Android would receive every
   participant's message across all of the user's rooms. RLS still scopes
   delivery to rooms the user participates in (privacy holds), but this is a
   contract mismatch plus wasted decode work per event.
2. **No typed-action overloads, no record decoding.** Only `AnyAction` is
   delivered ("typed (`InsertAction.self` etc.) overloads are not yet provided
   on Android"), and records arrive as raw `[String: AnyJSON]` — there is no
   `decodeRecord`. The shared `Message` model uses explicit snake_case
   `CodingKeys` (`room_id`, `profile_id`, …), which the Android strategic
   decoder (`.convertFromSnakeCase`) cannot decode directly; wiring this would
   require a parallel row-DTO + mapping layer that exists nowhere else in the
   messaging feature.
3. **No subscribe status → no degraded-mode fallback.** The bridge's
   `subscribe()` swallows errors ("matches supabase-swift's non-throwing
   surface"). The web fallback trips on `CHANNEL_ERROR`/`TIMED_OUT`/`CLOSED`;
   with no status signal, Android could not document equivalent degraded
   behavior (the card's acceptance requires it if implemented).
4. **Presence is explicitly unbridged.** `NoOpChatPresenceService` records the
   standing position: "Skip does not bridge the Supabase Realtime channel yet,
   so Android cannot observe who is typing or online." Even with message
   events wired, typing/online parity would remain out of reach.

In-tree precedent is unanimous: every realtime consumer is Apple-guarded —
`RealtimeService.swift`, `SupabaseMessagingRepository+Realtime.swift`,
`SupabaseNotificationRepository`, `SupabaseChatPresenceService` all sit behind
`#if !SKIP && !os(Android)`. No Android code path has ever consumed a
supabase-kt realtime flow.

## What Android gets instead (already shipped)

- Fetch on screen open + pull-to-refresh (`MessagingView` `.refreshable`).
- Sends via `AndroidPendingWriteSupport.withOfflineQueue` with stable
  idempotency keys (room creation and message send share the queue path).
- Identical wire types and domain mapping as iOS (`api-v1-chat` Edge Function),
  so both platforms produce identical `Room`/`Message` values.

## Revisit triggers

Reopen as a new card if any of these land:

- skip-supabase wires `filter` through `RealtimeFlowHelper` and adds typed
  action overloads + a record decoder (or supabase-kt exposes them through a
  Skip-safe surface).
- A subscribe-status signal becomes available (degraded-mode detection).
- The product requires Android presence/typing — that is presence work
  regardless of message delivery (see blocked card t_447d6951).

The backend contract is platform-agnostic and already supports all of this
(migration `20261217080000` makes no client assumptions); no backend work is
implied by a future revisit.

## Coordination note

The god-file split (t_183d107e) reorganizes the messaging repositories into
`+Realtime.swift` extensions on local main. This decision is docs-only, so
there is no conflict: the split's `SupabaseMessagingRepository+Realtime.swift`
remains `#if !SKIP && !os(Android)`-guarded, exactly as decided here.