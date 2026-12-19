/**
 * Endpoint contract pin — consumer side (t_5dc58252)
 *
 * The web-side enforcement point of the Pact-style contract pinned at the
 * producer by foodshare-backend `supabase/functions/__tests__/
 * endpoint-contract.test.ts` (backend PR #147, kanban t_5dc58252).
 *
 * Three legs, all against the vendored mirror (byte-identical to backend
 * origin/main, enforced by the `vendored` CI gate):
 *
 *  1. Mirror integrity — the vendored schemas/transformers must reproduce
 *     the committed fixture `supabase/functions/__tests__/fixtures/
 *     endpoint-contracts.json`. Catches a vendored copy that lags or was
 *     hand-edited: the fixture was generated from a backend tip, and the
 *     derivation re-run against the mirror must agree with it.
 *  2. Consumer declaration pins — web's response interfaces must agree with
 *     the fixture key sets in the reviewed direction per endpoint (see the
 *     per-endpoint comments). Catches a producer rename/removal that web
 *     depends on, at type-check time (tsrs) and runtime (bun).
 *  3. Error taxonomy — every ERROR_CODES value in the fixture must be either
 *     mapped by web's ERROR_CODE_MAP or in the documented INTERNAL_ERROR
 *     fallback set. Catches backend taxonomy growth that web silently drops.
 *
 * The derivation module is imported through a computed dynamic specifier so
 * `supabase/**` stays outside the tsrs type program (web's tsconfig excludes
 * it; static imports would trip TS5097). The vendored chat schema chain pulls
 * `_shared/logger.ts`, which needs a `@sentry/deno` mock + Deno.env stub
 * under bun — set up before the import below.
 *
 * Fixture regeneration is a producer-side action: change the backend schemas
 * intentionally, regenerate there, and land the mirrored vendored sync. This
 * test never edits the fixture.
 */

import { expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { ProductResponse } from "@/lib/api/types";
import { ERROR_CODE_MAP } from "@/lib/api/types";
import type { MessageResponse, RoomResponse } from "@/lib/api/chat";
import type { ReviewResponse } from "@/lib/api/reviews";
import type { ProfileResponse } from "@/lib/api/profile";
import type { EngagementStatus, ToggleBookmarkResponse, ToggleLikeResponse } from "@/lib/api/engagement";

// --- bun runtime shims for the vendored chat import chain -------------------
mock.module("@sentry/deno", () => ({
  init: () => {},
  captureException: () => {},
  flush: async () => {},
}));
(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } };

// --- vendored contract derivation + fixture ---------------------------------
const VENDOR = join(import.meta.dir, "..", "..", "..", "..", "supabase", "functions");

interface ResponseShape {
  keys: string[];
  types: Record<string, string>;
}
interface Contracts {
  version: number;
  endpoints: Record<
    string,
    {
      requests: Record<string, unknown>;
      responses: Record<string, ResponseShape>;
    }
  >;
  errorCodes: string[];
}

const derivation = (await import(join(VENDOR, "__tests__", "lib", "endpoint-contract-shapes.ts"))) as {
  buildEndpointContracts: () => Contracts;
  responseShape: (payload: Record<string, unknown>) => ResponseShape;
};

const fixture = JSON.parse(
  readFileSync(join(VENDOR, "__tests__", "fixtures", "endpoint-contracts.json"), "utf8"),
) as Contracts & { generatedFrom: string };

/** Canonical JSON stringify with recursively sorted keys (order-insensitive). */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, val) => {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      return Object.fromEntries(Object.entries(val).sort(([a], [b]) => a.localeCompare(b)));
    }
    return val;
  });
}

// Leg 1 — mirror integrity ----------------------------------------------------

test("vendored schemas/transformers reproduce the committed endpoint contract fixture", () => {
  const live = derivation.buildEndpointContracts();
  expect(live.version).toBe(fixture.version);
  expect(Object.keys(live.endpoints).sort()).toEqual(Object.keys(fixture.endpoints).sort());
  for (const [endpoint, spec] of Object.entries(fixture.endpoints)) {
    const liveEndpoint = live.endpoints[endpoint];
    expect(liveEndpoint, `fixture pins unknown endpoint "${endpoint}"`).toBeDefined();
    expect(Object.keys(liveEndpoint!.requests).sort()).toEqual(Object.keys(spec.requests).sort());
    for (const [name, expected] of Object.entries(spec.requests)) {
      expect(canonical(liveEndpoint!.requests[name])).toBe(canonical(expected));
    }
    expect(Object.keys(liveEndpoint!.responses).sort()).toEqual(Object.keys(spec.responses).sort());
    for (const [name, expected] of Object.entries(spec.responses)) {
      expect(liveEndpoint!.responses[name]).toEqual(expected);
    }
  }
  expect(live.errorCodes).toEqual(fixture.errorCodes);
});

// Leg 2 — consumer declaration pins -------------------------------------------
//
// The pinned key unions below ARE the fixture key sets (leg 1 asserts that at
// runtime, so the hardcoding cannot silently drift). The type-level assertions
// encode the reviewed agreement direction per endpoint:
//
//   product:  web models a subset of the producer (SEO/canonical fields belong
//             to the SSR layer). Pin: every web key must exist producer-side.
//   chat:     exact agreement both ways.
//   review:   web models a superset (the `reviewer` join is assembled above
//             the transformer). Pin: every producer key must be declared web-side.
//   profile:  web models a subset (producer adds profileVisibility). Pin: every
//             web key must exist producer-side.
//   engagement: exact agreement both ways.

type Expect<T extends true> = T;
type KeysUnion<T> = keyof T;

const PRODUCT_KEYS = [
  "canonicalSlug",
  "canonicalUrl",
  "canonical_slug",
  "canonical_url",
  "category_id",
  "created_at",
  "description_ai_assisted",
  "expires_at",
  "id",
  "images",
  "is_active",
  "latitude",
  "location_json",
  "longitude",
  "metadata",
  "pickup_time",
  "post_address",
  "post_description",
  "post_name",
  "post_slug",
  "post_type",
  "prepared_at",
  "profile_id",
  "slug",
  "storage_instructions",
  "sync_version",
  "updated_at",
  "use_by",
  "version",
] as const;
const CHAT_ROOM_KEYS = [
  "arrangedAt",
  "createdAt",
  "hasUnread",
  "id",
  "isArranged",
  "isSharer",
  "lastMessage",
  "lastMessageTime",
  "otherParticipant",
  "post",
  "postId",
] as const;
const CHAT_MESSAGE_KEYS = ["id", "image", "roomId", "sender", "senderId", "text", "timestamp"] as const;
const REVIEW_KEYS = ["createdAt", "feedback", "id", "postId", "rating", "revieweeId", "reviewerId"] as const;
const PROFILE_KEYS = [
  "avatarUrl",
  "bio",
  "createdAt",
  "firstName",
  "id",
  "isVolunteer",
  "lastName",
  "location",
  "name",
  "phone",
  "profileVisibility",
  "ratingAverage",
  "ratingCount",
  "updatedAt",
] as const;
const ENGAGEMENT_STATUS_KEYS = ["isBookmarked", "isLiked", "likeCount", "postId"] as const;
const TOGGLE_LIKE_KEYS = ["isLiked", "likeCount", "postId"] as const;
const TOGGLE_BOOKMARK_KEYS = ["isBookmarked", "postId"] as const;

// Type-level pins (checked by tsrs; erased by bun).
type _ProductWebSubset = Expect<
  Exclude<KeysUnion<ProductResponse>, (typeof PRODUCT_KEYS)[number]> extends never ? true : false
>;
type _ChatRoomExact = Expect<
  Exclude<KeysUnion<RoomResponse>, (typeof CHAT_ROOM_KEYS)[number]> extends never
    ? Exclude<(typeof CHAT_ROOM_KEYS)[number], KeysUnion<RoomResponse>> extends never
      ? true
      : false
    : false
>;
type _ChatMessageExact = Expect<
  Exclude<KeysUnion<MessageResponse>, (typeof CHAT_MESSAGE_KEYS)[number]> extends never
    ? Exclude<(typeof CHAT_MESSAGE_KEYS)[number], KeysUnion<MessageResponse>> extends never
      ? true
      : false
    : false
>;
type _ReviewProducerSubset = Expect<
  Exclude<(typeof REVIEW_KEYS)[number], KeysUnion<ReviewResponse>> extends never ? true : false
>;
type _ProfileWebSubset = Expect<
  Exclude<KeysUnion<ProfileResponse>, (typeof PROFILE_KEYS)[number]> extends never ? true : false
>;
type _EngagementExact = Expect<
  (
    Exclude<KeysUnion<EngagementStatus>, (typeof ENGAGEMENT_STATUS_KEYS)[number]> extends never
      ? Exclude<(typeof ENGAGEMENT_STATUS_KEYS)[number], KeysUnion<EngagementStatus>> extends never
        ? true
        : false
      : false
  ) extends true
    ? true
    : false
>;
type _ToggleLikeExact = Expect<
  (
    Exclude<KeysUnion<ToggleLikeResponse>, (typeof TOGGLE_LIKE_KEYS)[number]> extends never
      ? Exclude<(typeof TOGGLE_LIKE_KEYS)[number], KeysUnion<ToggleLikeResponse>> extends never
        ? true
        : false
      : false
  ) extends true
    ? true
    : false
>;
type _ToggleBookmarkExact = Expect<
  (
    Exclude<KeysUnion<ToggleBookmarkResponse>, (typeof TOGGLE_BOOKMARK_KEYS)[number]> extends never
      ? Exclude<(typeof TOGGLE_BOOKMARK_KEYS)[number], KeysUnion<ToggleBookmarkResponse>> extends never
        ? true
        : false
      : false
  ) extends true
    ? true
    : false
>;

test("web response declarations agree with the pinned fixture key sets", () => {
  const responses = fixture.endpoints;
  const pinned: Array<[string[], readonly string[], string]> = [
    [responses.products.responses.product!.keys, PRODUCT_KEYS, "product"],
    [responses.chat.responses.foodRoom!.keys, CHAT_ROOM_KEYS, "foodRoom"],
    [responses.chat.responses.foodMessage!.keys, CHAT_MESSAGE_KEYS, "foodMessage"],
    [responses.reviews.responses.review!.keys, REVIEW_KEYS, "review"],
    [responses.profile.responses.profile!.keys, PROFILE_KEYS, "profile"],
    [responses.engagement.responses.status!.keys, ENGAGEMENT_STATUS_KEYS, "engagement.status"],
    [responses.engagement.responses.toggleLike!.keys, TOGGLE_LIKE_KEYS, "engagement.toggleLike"],
    [responses.engagement.responses.toggleBookmark!.keys, TOGGLE_BOOKMARK_KEYS, "engagement.toggleBookmark"],
  ];
  for (const [fixtureKeys, declared, label] of pinned) {
    expect(
      [...fixtureKeys].sort(),
      `${label}: fixture key set changed — update the pinned union intentionally`,
    ).toEqual([...declared].sort());
  }
});

// Leg 3 — error taxonomy -------------------------------------------------------

test("web error taxonomy covers every backend ERROR_CODES value", () => {
  // Backend codes intentionally NOT mapped by web: they fall through
  // mapErrorCode() to INTERNAL_ERROR. A new backend code must extend this set
  // (a reviewed decision) or gain a mapping — it may not be dropped silently.
  const FALLBACK_EXCEPTIONS = [
    "AI_BUDGET_EXCEEDED",
    "BAD_GATEWAY",
    "CONFIGURATION_ERROR",
    "DATABASE_ERROR",
    "EXTERNAL_SERVICE_ERROR",
    "SERVER_ERROR",
    "UNPROCESSABLE_ENTITY",
    "UNKNOWN_ERROR",
  ] as const;
  const unmapped = fixture.errorCodes.filter((code) => !(code in ERROR_CODE_MAP));
  expect(unmapped.sort()).toEqual([...FALLBACK_EXCEPTIONS].sort());
  // And web's map must not carry keys that exist on neither side.
  const webOnlyAliases = ["RATE_LIMITED", "UNAUTHORIZED"];
  for (const key of Object.keys(ERROR_CODE_MAP)) {
    const known = fixture.errorCodes.includes(key) || webOnlyAliases.includes(key);
    expect(known, `ERROR_CODE_MAP key "${key}" matches no backend code and is not a documented web alias`).toBe(true);
  }
});
