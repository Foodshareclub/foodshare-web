import type { NearbyPost } from "@/lib/data/nearby-posts";

/**
 * Last-known snapshot of the location-scoped (geofence) listing feed.
 *
 * The nearby feed is a live PostGIS read. When the network is gone the client
 * keeps the last confirmed page so the tab can still show the items and the
 * radius it last searched at, instead of a false "nothing shared" empty state
 * or a bare error. Best-effort by design: every entry point swallows storage
 * errors (private mode, quota, corrupt JSON) and degrades to "no snapshot",
 * which leaves the existing online behavior untouched.
 *
 * Client-side only — no server imports. Keyed per product type so one tab's
 * cache never surfaces in another's, and versioned so a shape change invalidates
 * every stored snapshot instead of being misread.
 */

const SNAPSHOT_VERSION = 1;
const STORAGE_KEY_PREFIX = "foodshare.nearby-feed.v1";

export interface NearbyFeedSnapshot {
  version: number;
  productType: string;
  /** Center the geofence was searched at, so hydration restores the whole query state. */
  lat: number;
  lng: number;
  /** The radius the snapshot's page was actually searched at, in meters. */
  radiusMeters: number;
  /** Country behind the radius unit, for the empty-state formatter. */
  country: string | null;
  posts: NearbyPost[];
  hasMore: boolean;
  /** Keyset cursor in wire form, ready to hand back to the route. */
  nextCursor: string | null;
  /** Epoch millis of the write; diagnostics only, never an expiry. */
  savedAt: number;
}

function storageKey(productType: string): string {
  return `${STORAGE_KEY_PREFIX}.${productType}`;
}

function isSnapshot(value: unknown, productType: string): value is NearbyFeedSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Record<string, unknown>;
  if (candidate.version !== SNAPSHOT_VERSION) return false;
  if (candidate.productType !== productType) return false;
  if (typeof candidate.lat !== "number" || !Number.isFinite(candidate.lat)) return false;
  if (typeof candidate.lng !== "number" || !Number.isFinite(candidate.lng)) return false;
  if (typeof candidate.radiusMeters !== "number" || !Number.isFinite(candidate.radiusMeters)) return false;
  if (candidate.radiusMeters <= 0) return false;
  if (!(candidate.country === null || typeof candidate.country === "string")) return false;
  if (!Array.isArray(candidate.posts)) return false;
  if (typeof candidate.hasMore !== "boolean") return false;
  if (!(candidate.nextCursor === null || typeof candidate.nextCursor === "string")) return false;
  if (typeof candidate.savedAt !== "number" || !Number.isFinite(candidate.savedAt)) return false;
  // The grid keys and links on `id`; a row without one cannot render.
  return candidate.posts.every(
    (post) => typeof post === "object" && post !== null && typeof (post as { id?: unknown }).id === "number",
  );
}

/**
 * Persist the most recent confirmed geofence page for a tab. Overwrites any
 * previous snapshot — the newest confirmed feed wins, an empty one included,
 * so the offline view never resurrects items the live feed has already dropped.
 */
export function saveNearbyFeedSnapshot(snapshot: Omit<NearbyFeedSnapshot, "version" | "savedAt">): void {
  if (typeof window === "undefined") return;
  try {
    const stored: NearbyFeedSnapshot = {
      ...snapshot,
      version: SNAPSHOT_VERSION,
      savedAt: Date.now(),
    };
    window.localStorage.setItem(storageKey(snapshot.productType), JSON.stringify(stored));
  } catch {
    // Best-effort: a failed write must never break the feed it describes.
  }
}

/**
 * Read the last-known snapshot for a tab. Returns null when there is none,
 * when the stored JSON is corrupt, or when it belongs to a different shape —
 * callers treat null as "no resilience available" and keep current behavior.
 */
export function readNearbyFeedSnapshot(productType: string): NearbyFeedSnapshot | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(storageKey(productType));
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isSnapshot(parsed, productType) ? parsed : null;
  } catch {
    return null;
  }
}
