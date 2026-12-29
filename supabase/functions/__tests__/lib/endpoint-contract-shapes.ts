/**
 * Endpoint contract derivation (t_5dc58252)
 *
 * ONE derivation, two enforcement points. This module recomputes the canonical
 * request/response shape contract for the five core web<->edge endpoints from
 * the schema/transformer code it can see:
 *
 *   - the backend contract test imports it against the LIVE tree  -> backend CI
 *   - the web contract test imports the VENDORED copy (same bytes,
 *     mirrored by `supabase/functions/__tests__/`) against web's mirror -> web CI
 *
 * Both compare the derivation against the committed fixture
 * `__tests__/fixtures/endpoint-contracts.json`, which the generator script
 * (`scripts/generate-endpoint-contracts.ts`) produces from the backend tip.
 * Because the derivation is shared, a pin can never quietly diverge from the
 * generator: any producer-side shape change (key added/removed/renamed,
 * top-level type flip, schema rule change) makes live code disagree with the
 * fixture and reddens backend CI; a vendored copy that lags the fixture
 * reddens web CI. The fixture is the contract; this module is how both sides
 * re-derive it.
 *
 * Deliberately dependency-light so both runtimes can load it: bare `zod`
 * (mapped in deno.json, a real dependency in web's package.json) and relative
 * imports only. No Deno.* APIs here — the chat import chain pulls
 * `_shared/logger.ts`, which bun needs a `@sentry/deno` mock + Deno.env stub
 * for; that setup lives in the web test, not here.
 */

import { z } from "zod";

import { ERROR_CODES } from "../../_shared/errors.ts";
import {
  createProductSchema,
  listingSearchQuerySchema,
  listQuerySchema,
  mutationQuerySchema,
  updateProductSchema,
} from "../../api-v1-products/lib/schemas.ts";
import { transformProduct } from "../../_shared/product-transformers.ts";
import {
  foodCreateRoomSchema,
  foodSendMessageSchema,
  foodUpdateRoomSchema,
} from "../../api-v1-chat/lib/food-chat.ts";
import { transformFoodMessage, transformFoodRoom } from "../../api-v1-chat/lib/transformers.ts";
import {
  querySchema as reviewQuerySchema,
  submitReviewSchema,
} from "../../api-v1-reviews/lib/schemas.ts";
import { transformReview } from "../../api-v1-reviews/lib/transformers.ts";
import {
  updateAddressSchema,
  updateLocaleSchema,
  updateProfileSchema,
  uploadAvatarSchema,
} from "../../api-v1-profile/lib/schemas.ts";
import { transformProfile } from "../../api-v1-profile/lib/transformers.ts";
import {
  batchOperationsSchema,
  querySchema as engagementQuerySchema,
  setEngagementSchema,
  shareSchema,
  toggleEngagementSchema,
} from "../../api-v1-engagement/lib/schemas.ts";

// =============================================================================
// Helpers
// =============================================================================

/** Stable JSON Schema for a request schema (input side — what the client sends). */
function requestSchema(schema: z.ZodType): unknown {
  return z.toJSONSchema(schema, { io: "input" });
}

/**
 * Response shape pin from a payload object.
 *
 * Captures the sorted top-level key list and the per-key typeof of the
 * canonical value: the shape contract consumers read. A key added/removed/
 * renamed, or a top-level type flip, changes this signature.
 */
export function responseShape(payload: Record<string, unknown>): {
  keys: string[];
  types: Record<string, string>;
} {
  const keys = Object.keys(payload).sort();
  const types: Record<string, string> = {};
  for (const key of keys) {
    const value = payload[key];
    types[key] = Array.isArray(value) ? "array" : value === null ? "null" : typeof value;
  }
  return { keys, types };
}

// =============================================================================
// Canonical sample rows (exercise each transformer realistically; all values
// are fixed so the derivation is deterministic across runtimes)
// =============================================================================

export const PRODUCT_ROW: Record<string, unknown> = {
  id: 41,
  post_name: "Leftover pasta",
  post_description: "Fresh pasta from Friday dinner",
  post_type: "food",
  post_address: "12 Market St",
  images: ["https://cdn.example.com/a.jpg", "https://cdn.example.com/b.jpg"],
  is_active: true,
  profile_id: "11111111-1111-4111-8111-111111111111",
  category_id: 7,
  pickup_time: "18:00",
  prepared_at: "2026-12-18T10:00:00.000Z",
  use_by: "2026-12-19T18:00:00.000Z",
  storage_instructions: "Keep refrigerated",
  expires_at: "2026-12-20T00:00:00.000Z",
  created_at: "2026-12-18T12:00:00.000Z",
  updated_at: "2026-12-18T12:00:00.000Z",
  version: 3,
  sync_version: 3,
  location_json: { type: "Point", coordinates: [-122.4194, 37.7749] },
  metadata: { ai_description_assisted: true },
};

export const FOOD_ROOM_ROW: Record<string, unknown> = {
  id: "22222222-2222-4222-8222-222222222222",
  post_id: 41,
  posts: {
    id: 41,
    post_name: "Leftover pasta",
    post_type: "food",
    images: ["https://cdn.example.com/a.jpg"],
  },
  sharer_profile: {
    id: "11111111-1111-4111-8111-111111111111",
    display_name: "Ada",
    first_name: "Ada",
    avatar_url: null,
  },
  requester_profile: null,
  sharer: "11111111-1111-4111-8111-111111111111",
  last_message: "Is it still available?",
  last_message_time: "2026-12-18T12:05:00.000Z",
  last_message_sent_by: "33333333-3333-4333-8333-333333333333",
  last_message_seen_by: null,
  post_arranged_to: null,
  post_arranged_at: null,
  created_at: "2026-12-18T12:00:00.000Z",
};

export const FOOD_ROOM_CURRENT_USER = "33333333-3333-4333-8333-333333333333";

export const FOOD_MESSAGE_ROW: Record<string, unknown> = {
  id: "44444444-4444-4444-8444-444444444444",
  room_id: "22222222-2222-4222-8222-222222222222",
  profile_id: FOOD_ROOM_CURRENT_USER,
  text: "Yes, pickup after 6?",
  image: null,
  sender: {
    id: FOOD_ROOM_CURRENT_USER,
    display_name: "Grace",
    first_name: "Grace",
    avatar_url: null,
  },
  timestamp: "2026-12-18T12:06:00.000Z",
};

export const REVIEW_ROW: Record<string, unknown> = {
  id: "55555555-5555-4555-8555-555555555555",
  profile_id: "11111111-1111-4111-8111-111111111111",
  post_id: 41,
  reviewed_rating: 5,
  feedback: "Great food, fast pickup",
  created_at: "2026-12-18T13:00:00.000Z",
};

export const PROFILE_ROW: Record<string, unknown> = {
  id: "11111111-1111-4111-8111-111111111111",
  first_name: "Ada",
  second_name: "Lovelace",
  display_name: "Ada",
  bio: "Food sharing volunteer",
  phone: null,
  location: "San Francisco",
  avatar_url: null,
  created_time: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-12-01T00:00:00.000Z",
  profile_visibility: "public",
};

// =============================================================================
// Engagement response payloads
// =============================================================================
//
// Engagement responses are constructed inline in the handlers (not via a
// shared transformer). These literals mirror the ok() payloads in
// `api-v1-engagement/lib/handlers/{toggle,set,get-engagement}.ts`; the backend
// contract test re-derives them BEHAVIORALLY by invoking the real handlers
// against a mock supabase, so a handler payload change that is not reflected
// here fails backend CI.

export const ENGAGEMENT_TOGGLE_LIKE_PAYLOAD = { postId: 41, isLiked: true, likeCount: 12 };
export const ENGAGEMENT_TOGGLE_BOOKMARK_PAYLOAD = { postId: 41, isBookmarked: true };
export const ENGAGEMENT_STATUS_PAYLOAD = {
  postId: 41,
  isLiked: true,
  isBookmarked: false,
  likeCount: 12,
};

// =============================================================================
// Contract derivation
// =============================================================================

export interface EndpointContracts {
  version: number;
  endpoints: Record<string, {
    requests: Record<string, unknown>;
    responses: Record<string, { keys: string[]; types: Record<string, string> }>;
  }>;
  errorCodes: string[];
}

export const CONTRACT_VERSION = 1;

export function buildEndpointContracts(): EndpointContracts {
  return {
    version: CONTRACT_VERSION,
    endpoints: {
      products: {
        requests: {
          create: requestSchema(createProductSchema),
          update: requestSchema(updateProductSchema),
          listQuery: requestSchema(listQuerySchema),
          searchQuery: requestSchema(listingSearchQuerySchema),
          mutationQuery: requestSchema(mutationQuerySchema),
        },
        responses: {
          product: responseShape(transformProduct(PRODUCT_ROW)),
        },
      },
      chat: {
        requests: {
          createRoom: requestSchema(foodCreateRoomSchema),
          sendMessage: requestSchema(foodSendMessageSchema),
          updateRoom: requestSchema(foodUpdateRoomSchema),
        },
        responses: {
          foodRoom: responseShape(
            transformFoodRoom(FOOD_ROOM_ROW, FOOD_ROOM_CURRENT_USER),
          ),
          foodMessage: responseShape(transformFoodMessage(FOOD_MESSAGE_ROW)),
        },
      },
      reviews: {
        requests: {
          submit: requestSchema(submitReviewSchema),
          query: requestSchema(reviewQuerySchema),
        },
        responses: {
          review: responseShape(transformReview(REVIEW_ROW)),
        },
      },
      profile: {
        requests: {
          update: requestSchema(updateProfileSchema),
          updateAddress: requestSchema(updateAddressSchema),
          uploadAvatar: requestSchema(uploadAvatarSchema),
          updateLocale: requestSchema(updateLocaleSchema),
        },
        responses: {
          profile: responseShape(transformProfile(PROFILE_ROW)),
        },
      },
      engagement: {
        requests: {
          toggle: requestSchema(toggleEngagementSchema),
          set: requestSchema(setEngagementSchema),
          share: requestSchema(shareSchema),
          batch: requestSchema(batchOperationsSchema),
          query: requestSchema(engagementQuerySchema),
        },
        responses: {
          toggleLike: responseShape(ENGAGEMENT_TOGGLE_LIKE_PAYLOAD),
          toggleBookmark: responseShape(ENGAGEMENT_TOGGLE_BOOKMARK_PAYLOAD),
          status: responseShape(ENGAGEMENT_STATUS_PAYLOAD),
        },
      },
    },
    errorCodes: Object.values(ERROR_CODES).sort(),
  };
}
