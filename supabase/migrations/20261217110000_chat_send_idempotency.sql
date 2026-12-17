-- Chat send idempotency key: exactly-once for the ambiguous-failure window.
--
-- Why: the web client outbox (t_9fa2d559) eliminates every client-caused
-- duplicate send path, but one window remains: the server committed the
-- insert and the response was lost (network cut mid-request). The flush
-- retry re-sends the same logical message and the row duplicates. The client
-- now carries a stable per-message key (clientId, crypto.randomUUID) on
-- every attempt — first send and every retry — so the server can collapse
-- the replay: the insert below is backed by a partial unique index on
-- (room_id, profile_id, client_message_id), and both write paths map the
-- resulting unique violation (23505) to a success ACK.
--
-- Scope: additive nullable column + partial unique index. Rows without a key
-- (legacy clients, server-generated system messages) keep NULL and are
-- excluded by the WHERE clause, so existing behaviour is untouched. The key
-- is per-sender-per-room: two different senders may independently use the
-- same UUID, and one sender may reuse a UUID across rooms.
ALTER TABLE public.room_participants ADD COLUMN IF NOT EXISTS client_message_id uuid;

CREATE UNIQUE INDEX IF NOT EXISTS uq_room_participants_client_message
ON public.room_participants (room_id, profile_id, client_message_id)
WHERE client_message_id IS NOT NULL;