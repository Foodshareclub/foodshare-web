/**
 * Persistent offline outbox for chat sends (t_9fa2d559).
 *
 * Messages that could not be delivered (device offline, or the send attempt
 * failed) are parked here in localStorage and replayed when connectivity
 * returns. Every entry carries a stable `clientId` generated at compose time:
 *
 *   - dedupe key — the same logical message is never queued twice
 *   - retry identity — a flush retry re-sends the SAME clientId, so a future
 *     server-side idempotency column (follow-up card) can collapse the
 *     ambiguous "committed but response lost" window into exactly-once
 *   - UI identity — the optimistic bubble and the queued strip share it
 *
 * Storage is deliberately dumb: one JSON array, newest last, capped, with a
 * TTL so a stale queue cannot replay week-old messages into a room.
 */

export interface QueuedChatMessage {
  /** Client-generated id (crypto.randomUUID). Stable across retries. */
  clientId: string;
  roomId: string;
  text: string;
  image?: string | null;
  /** Epoch ms when the message was first composed. */
  createdAt: number;
  /** Delivery attempts so far; drives backoff + UI. */
  attempts: number;
}

const OUTBOX_KEY = "foodshare:chat-outbox:v1";
const MAX_ENTRIES = 50;
const TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

function isBrowser(): boolean {
  return typeof window !== "undefined" && typeof window.localStorage !== "undefined";
}

function readRaw(): QueuedChatMessage[] {
  if (!isBrowser()) return [];
  try {
    const raw = window.localStorage.getItem(OUTBOX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const now = Date.now();
    return parsed.filter(
      (m): m is QueuedChatMessage =>
        m !== null &&
        typeof m === "object" &&
        typeof m.clientId === "string" &&
        typeof m.roomId === "string" &&
        typeof m.text === "string" &&
        typeof m.createdAt === "number" &&
        now - m.createdAt <= TTL_MS,
    );
  } catch {
    return [];
  }
}

function writeRaw(items: QueuedChatMessage[]): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.setItem(OUTBOX_KEY, JSON.stringify(items));
  } catch {
    // Storage full / private mode: the in-memory list still drives the UI for
    // this session; persistence is best-effort.
  }
}

/** Queue a message. Entries are deduped by clientId; oldest dropped past the cap. */
export function enqueueOutbox(message: QueuedChatMessage): void {
  const items = readRaw();
  if (items.some((m) => m.clientId === message.clientId)) return;
  items.push(message);
  writeRaw(items.length > MAX_ENTRIES ? items.slice(items.length - MAX_ENTRIES) : items);
}

/** All queued messages, oldest first. Optionally filtered to one room. */
export function listOutbox(roomId?: string): QueuedChatMessage[] {
  const items = readRaw();
  return roomId ? items.filter((m) => m.roomId === roomId) : items;
}

/** Remove one queued message (delivery confirmed or permanently rejected). */
export function removeOutbox(clientId: string): void {
  writeRaw(readRaw().filter((m) => m.clientId !== clientId));
}

/** Record a failed delivery attempt (bumps the attempt counter). */
export function bumpOutboxAttempts(clientId: string): void {
  writeRaw(readRaw().map((m) => (m.clientId === clientId ? { ...m, attempts: m.attempts + 1 } : m)));
}

/** Drop everything (e.g. after sign-out). */
export function clearOutbox(): void {
  if (!isBrowser()) return;
  try {
    window.localStorage.removeItem(OUTBOX_KEY);
  } catch {
    // ignore
  }
}
