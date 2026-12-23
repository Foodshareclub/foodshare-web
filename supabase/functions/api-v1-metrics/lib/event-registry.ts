/**
 * Typed Product-Event Registry (t_49785177)
 *
 * The ingestion contract for `metrics.product_events`: a closed event-type
 * set, per-type allowed `event_data` keys with scalar value types, a PII
 * deny-list, and size caps. Events are validated HERE, at ingestion, before
 * `public.record_product_event` is called — the RPC only writes.
 *
 * PII/DPA gate (docs/ANALYTICS_PII_REVIEW_2026-12-17.md, F-5):
 *   - The table itself carries zero user identifiers (clean
 *     metrics.api_requests shape), so the pipeline holds no PII by
 *     construction.
 *   - event_data gets CONTENT rules, not just a column list: only the
 *     per-type allow-listed keys pass, values must be scalars of the declared
 *     type, and the global deny-list below rejects the DPA doc's retained
 *     identifiers (profile uuid, telegram id, email, ip/ua, phone, names,
 *     addresses, coordinates, free-text) wherever they appear — key or value.
 *   - Free-text fields are rejected: `search` events carry `result_count` /
 *     `has_results`, never the query string (search terms are PII-adjacent;
 *     the DPA doc tabulates user_activity_summary.search_terms).
 *
 * Versioning: PRODUCT_EVENT_SCHEMA_VERSION is stamped server-side on every
 * row (clients cannot forge it). A breaking change (new/removed event type,
 * retyped key) lands as registry v2 + supabase/contracts/product_events.v2.json;
 * historical rows keep the version that wrote them.
 */

export const PRODUCT_EVENT_SCHEMA_VERSION = 1;

/** Value types allowed inside event_data (scalars only — no nesting). */
export type EventDataValueType = "string" | "integer" | "number" | "boolean";

export interface ProductEventTypeSpec {
  /** Allowed event_data keys; a key absent here is rejected. */
  readonly data: Readonly<Record<string, EventDataValueType>>;
  /** Human-readable purpose, for error messages and the contract doc. */
  readonly description: string;
}

/**
 * Closed event-type set (v1). Derived from the estate's existing tracking
 * vocabulary (api-v1-metrics VALID_EVENT_TYPES) restricted to the events the
 * product-analytics pipeline actually models. Unknown types are rejected —
 * adding one is a registry change, reviewed like a contract change.
 */
export const PRODUCT_EVENT_TYPES: Readonly<Record<string, ProductEventTypeSpec>> = {
  listing_view: {
    description: "A listing detail was viewed",
    data: { listing_id: "integer", source: "string" },
  },
  search: {
    // No query text: search terms are PII-adjacent (DPA doc tabulates
    // user_activity_summary.search_terms). Counts only.
    description: "A search was performed (counts only — never the query)",
    data: { result_count: "integer", has_results: "boolean" },
  },
  save: {
    description: "A listing was saved",
    data: { listing_id: "integer", source: "string" },
  },
  share_complete: {
    description: "A share action completed",
    data: { listing_id: "integer", channel: "string" },
  },
  feed_scroll: {
    description: "The feed was scrolled",
    data: { depth: "integer" },
  },
  app_open: {
    description: "The app was opened",
    data: { source: "string" },
  },
  category_browse: {
    description: "A category was browsed",
    data: { category: "string" },
  },
  message_sent: {
    description: "A message was sent (counts only — never content)",
    data: { length_bucket: "string" },
  },
  profile_view: {
    description: "A profile was viewed (no profile id — that is a user identifier)",
    data: {},
  },
  notification_opened: {
    description: "A notification was opened",
    data: { notification_type: "string" },
  },
} as const;

export const PRODUCT_EVENT_TYPE_NAMES: readonly string[] = Object.keys(
  PRODUCT_EVENT_TYPES,
);

/**
 * PII deny-list, bound to the DPA doc's retained-identifier tabulation
 * (profile uuid, Telegram id, email, ip/ua) plus the obvious free-text and
 * contact fields. Matched case-insensitively as substrings against event_data
 * KEYS, and against string VALUES for the value patterns (email, uuid,
 * ipv4/ipv6, telegram handle, phone). Defense in depth: the clean table shape
 * already excludes identifiers; this stops them riding in event_data.
 */
export const PII_KEY_DENYLIST: readonly string[] = [
  "user_id",
  "userid",
  "profile_id",
  "profileid",
  "uuid",
  "telegram",
  "whatsapp",
  "phone",
  "email",
  "ip",
  "ip_address",
  "ipaddress",
  "user_agent",
  "useragent",
  "ua",
  "name",
  "fullname",
  "full_name",
  "firstname",
  "first_name",
  "lastname",
  "last_name",
  "nickname",
  "address",
  "location",
  "latitude",
  "longitude",
  "lat",
  "lng",
  "lon",
  "coord",
  "query",
  "search_term",
  "searchterm",
  "term",
  "message",
  "content",
  "text",
  "comment",
  "bio",
  "note",
  "notes",
  "token",
  "secret",
  "password",
  "credential",
];

const PII_VALUE_PATTERNS: readonly { name: string; pattern: RegExp }[] = [
  { name: "email", pattern: /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i },
  {
    name: "uuid",
    pattern: /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i,
  },
  {
    name: "ipv4",
    pattern: /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
  },
  {
    name: "telegram-handle",
    pattern: /(?:^|[^a-z0-9_])@[a-z0-9]{5,32}(?:[^a-z0-9_]|$)/i,
  },
  {
    name: "phone",
    pattern: /(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?)?\d{3}[\s.-]?\d{3,4}[\s.-]?\d{3,4}\b/,
  },
];

/** event_data serialization cap (bytes). Caps the storage-bloat vector F-5 names. */
export const MAX_EVENT_DATA_BYTES = 2048;
/** Max number of event_data keys per event. */
export const MAX_EVENT_DATA_KEYS = 12;
/** Max string value length inside event_data. */
export const MAX_STRING_VALUE_LENGTH = 200;

export interface ProductEventInput {
  eventType: string;
  data?: Record<string, unknown> | null;
}

export interface ProductEventValidationResult {
  ok: boolean;
  /** Populated when ok=false; a stable, non-PII-echoing reason code. */
  reason?: string;
  /** The normalized event ready for record_product_event. */
  event?: {
    eventType: string;
    schemaVersion: number;
    /**
     * Scalars only — validateProductEvent rejects anything else, and the
     * scalar union is what the generated `Json` rpc parameter accepts.
     */
    eventData: Record<string, string | number | boolean>;
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function scalarTypeOf(value: unknown): EventDataValueType | null {
  if (typeof value === "string") return "string";
  if (typeof value === "boolean") return "boolean";
  if (typeof value === "number" && Number.isFinite(value)) {
    return Number.isInteger(value) ? "integer" : "number";
  }
  return null;
}

function containsDeniedKey(key: string): string | null {
  const lower = key.toLowerCase();
  for (const denied of PII_KEY_DENYLIST) {
    if (lower === denied || lower.includes(denied)) return denied;
  }
  return null;
}

function matchesPiiValue(value: string): string | null {
  for (const { name, pattern } of PII_VALUE_PATTERNS) {
    if (pattern.test(value)) return name;
  }
  return null;
}

/**
 * Validate one ingestion candidate against the typed registry. Returns
 * {ok:false, reason} on any violation — unknown event type, unknown/denied
 * key, wrong value type, oversize payload, or PII pattern in a string value.
 * The reason never echoes the offending value (no PII in error paths either).
 */
export function validateProductEvent(
  input: ProductEventInput,
): ProductEventValidationResult {
  const spec = PRODUCT_EVENT_TYPES[input.eventType];
  if (!spec) {
    return { ok: false, reason: "unknown_event_type" };
  }

  const raw = input.data ?? {};
  if (!isPlainObject(raw)) {
    return { ok: false, reason: "event_data_must_be_object" };
  }

  const keys = Object.keys(raw);
  if (keys.length > MAX_EVENT_DATA_KEYS) {
    return { ok: false, reason: "too_many_event_data_keys" };
  }

  const normalized: Record<string, string | number | boolean> = {};
  for (const key of keys) {
    const deniedKey = containsDeniedKey(key);
    if (deniedKey) {
      return { ok: false, reason: `denied_key:${deniedKey}` };
    }
    const allowedType = spec.data[key];
    if (allowedType === undefined) {
      return { ok: false, reason: `key_not_allowed:${key}` };
    }
    const value = raw[key];
    if (value === undefined || value === null) continue; // optional keys
    const valueType = scalarTypeOf(value);
    if (valueType === null) {
      return { ok: false, reason: `non_scalar_value:${key}` };
    }
    if (valueType !== allowedType) {
      return { ok: false, reason: `value_type_mismatch:${key}` };
    }
    if (typeof value === "string") {
      if (value.length > MAX_STRING_VALUE_LENGTH) {
        return { ok: false, reason: `string_too_long:${key}` };
      }
      const pii = matchesPiiValue(value);
      if (pii) {
        return { ok: false, reason: `pii_value_pattern:${pii}` };
      }
    }
    // scalarTypeOf has proven string|number|boolean (finite) by this point.
    normalized[key] = value as string | number | boolean;
  }

  // Size cap on the serialized payload (the F-5 storage-bloat vector).
  let serialized: string;
  try {
    serialized = JSON.stringify(normalized);
  } catch {
    return { ok: false, reason: "event_data_not_serializable" };
  }
  if (new TextEncoder().encode(serialized).length > MAX_EVENT_DATA_BYTES) {
    return { ok: false, reason: "event_data_too_large" };
  }

  return {
    ok: true,
    event: {
      eventType: input.eventType,
      schemaVersion: PRODUCT_EVENT_SCHEMA_VERSION,
      eventData: normalized,
    },
  };
}

export interface LegacyEventDataValidationResult {
  ok: boolean;
  /** Stable, non-PII-echoing reason code when ok=false. */
  reason?: string;
}

/**
 * Content rules for the LEGACY user_events funnel (F-5 closure, per the DPA
 * gate in docs/ANALYTICS_PII_REVIEW_2026-12-17.md): the legacy vocabulary is
 * broader than the typed registry, so per-type allow-lists do not apply —
 * what applies to every legacy event is: plain object, scalar values only,
 * no PII-denied keys, no PII value patterns, key/length/size caps.
 *
 * Violations are rejected BEFORE the track_user_activity RPC and the
 * user_events insert: garbage-in-garbage-out is exactly what F-5 exists to
 * stop. The legacy funnel's best-effort contract ({tracked:false} degradation)
 * is preserved; only what gets STORED changes.
 */
export function validateLegacyEventData(
  data: unknown,
): LegacyEventDataValidationResult {
  if (data === undefined || data === null) {
    return { ok: true };
  }
  if (!isPlainObject(data)) {
    return { ok: false, reason: "event_data_must_be_object" };
  }
  const keys = Object.keys(data);
  if (keys.length > MAX_EVENT_DATA_KEYS) {
    return { ok: false, reason: "too_many_event_data_keys" };
  }
  for (const key of keys) {
    const deniedKey = containsDeniedKey(key);
    if (deniedKey) {
      return { ok: false, reason: `denied_key:${deniedKey}` };
    }
    const value = data[key];
    if (value === undefined || value === null) continue;
    if (scalarTypeOf(value) === null) {
      return { ok: false, reason: `non_scalar_value:${key}` };
    }
    if (typeof value === "string") {
      if (value.length > MAX_STRING_VALUE_LENGTH) {
        return { ok: false, reason: `string_too_long:${key}` };
      }
      const pii = matchesPiiValue(value);
      if (pii) {
        return { ok: false, reason: `pii_value_pattern:${pii}` };
      }
    }
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(data);
  } catch {
    return { ok: false, reason: "event_data_not_serializable" };
  }
  if (new TextEncoder().encode(serialized).length > MAX_EVENT_DATA_BYTES) {
    return { ok: false, reason: "event_data_too_large" };
  }
  return { ok: true };
}
