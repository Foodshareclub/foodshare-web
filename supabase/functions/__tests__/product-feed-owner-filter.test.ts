import { assertEquals, assertRejects } from "./test-utils.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { AuthenticationError } from "../_shared/errors.ts";
import { cache } from "../_shared/cache.ts";
import { getFeed, listProducts } from "../api-v1-products/lib/handlers/get-products.ts";
import { type ListQuery, listQuerySchema } from "../api-v1-products/lib/schemas.ts";

const viewer = "00000000-0000-4000-8000-000000000001";
const otherOwner = "00000000-0000-4000-8000-000000000002";
const rows = [viewer, otherOwner].map((owner, index) => ({
  id: 100 + index,
  profile_id: owner,
  post_name: `Listing ${index}`,
  post_type: "food",
  is_active: true,
  is_arranged: false,
  latitude: 38,
  longitude: -121,
  distance_meters: 50 + index,
  created_at: "2026-10-12T00:00:00Z",
}));

function database(listings = rows) {
  const ownerFilters: unknown[] = [];
  const nearbyRadii: unknown[] = [];
  const client = {
    rpc(name: string, params: Record<string, unknown>) {
      if (name === "get_user_unread_counts") {
        assertEquals(params.p_user_id, viewer);
        return Promise.resolve({ data: [{ unread_notifications: 2 }], error: null });
      }
      assertEquals(name, "get_nearby_posts");
      nearbyRadii.push(params.radius_meters);
      return Promise.resolve({ data: rows, error: null });
    },
    from(table: string) {
      assertEquals(table, "posts_with_location");
      let selected = [...listings];
      const builder = {
        select() {
          return builder;
        },
        order() {
          return builder;
        },
        limit(limit: number) {
          selected = selected.slice(0, limit);
          return builder;
        },
        range(start: number, end: number) {
          selected = selected.slice(start, end + 1);
          return builder;
        },
        in(_column: string, ids: number[]) {
          selected = selected.filter((row) => ids.includes(row.id));
          return builder;
        },
        eq(column: string, value: unknown) {
          if (column === "profile_id") ownerFilters.push(value);
          selected = selected.filter((row) => row[column as keyof typeof row] === value);
          return builder;
        },
        // oxlint-disable-next-line unicorn/no-thenable
        then(resolve: (result: unknown) => unknown) {
          return Promise.resolve({ data: selected, error: null, count: selected.length }).then(
            resolve,
          );
        },
      };
      return builder;
    },
  } as unknown as SupabaseClient;
  return { client, ownerFilters, nearbyRadii };
}

function context(client: SupabaseClient, userId: string | null, query: ListQuery) {
  return { supabase: client, userId, query, corsHeaders: {} } as HandlerContext<unknown, ListQuery>;
}

Deno.test("authenticated aggregated feed includes other owners while counts and privacy use the viewer", async () => {
  const db = database();
  const response = await getFeed(
    context(db.client, viewer, listQuerySchema.parse({ lat: "38", lng: "-121", limit: "20" })),
  );
  const payload = await response.json();
  assertEquals(response.headers.get("Cache-Control"), "private, no-store");
  assertEquals(payload.data.listings.map((row: { profile_id: string }) => row.profile_id), [
    viewer,
    otherOwner,
  ]);
  assertEquals(db.ownerFilters, []);
  assertEquals(payload.data.counts.notifications, 2);
  assertEquals(payload.data.listings[0].coordinates_approximate, false);
  assertEquals(payload.data.listings[1].coordinates_approximate, true);
});

Deno.test("the feed rejects a missing session as unauthenticated, before any read", async () => {
  const error = await assertRejects(
    () =>
      getFeed(
        context({} as SupabaseClient, null, listQuerySchema.parse({ lat: "38", lng: "-121" })),
      ),
    AuthenticationError,
  );
  if (!(error instanceof AuthenticationError)) throw error;
  assertEquals(error.statusCode, 401);
  assertEquals(error.code, "AUTHENTICATION_ERROR");
});

Deno.test("a bearer header makes the list non-cacheable before token validation", async () => {
  cache.clear();
  const db = database();
  const query = listQuerySchema.parse({ limit: "2" });
  const ctx = {
    ...context(db.client, null, query),
    headers: new Headers({ authorization: "Bearer invalid-token" }),
  };

  const response = await listProducts(ctx);
  assertEquals(response.headers.get("Cache-Control"), "private, no-store");
  cache.clear();
});

for (const location of [{}, { lat: "38", lng: "-121" }]) {
  Deno.test(`public owner filter is honored independently of viewer identity ${JSON.stringify(location)}`, async () => {
    cache.clear();
    const db = database();
    const query = listQuerySchema.parse({ ...location, userId: otherOwner });
    const guestResponse = await listProducts(context(db.client, null, query));
    const guest = await guestResponse.json();
    assertEquals(guest.data.map((row: { profile_id: string }) => row.profile_id), [otherOwner]);
    assertEquals(db.ownerFilters, [otherOwner]);
    assertEquals(guest.data[0].coordinates_approximate, true);
    assertEquals(
      guestResponse.headers.get("Cache-Control"),
      "public, max-age=30, s-maxage=60, stale-while-revalidate=120",
    );
    const memberResponse = await listProducts(context(db.client, viewer, query));
    const member = await memberResponse.json();
    assertEquals(memberResponse.headers.get("Cache-Control"), "private, no-store");
    assertEquals(member.data[0].coordinates_approximate, true);
    assertEquals(member.data[0].latitude, guest.data[0].latitude);
    const ownerResponse = await listProducts(context(db.client, otherOwner, query));
    const owner = await ownerResponse.json();
    assertEquals(ownerResponse.headers.get("Cache-Control"), "private, no-store");
    assertEquals(owner.data[0].coordinates_approximate, false);
    assertEquals(owner.data[0].latitude, 38);
    assertEquals(owner.data[0].longitude, -121);
    cache.clear();
  });
}

Deno.test("nearby food requests honor the radius above 100 km on both feed endpoints", async () => {
  const db = database();
  const query = listQuerySchema.parse({
    lat: "38",
    lng: "-121",
    postType: "food",
    radiusKm: "160",
  });
  await listProducts(context(db.client, viewer, query));
  await getFeed(context(db.client, viewer, query));
  assertEquals(db.nearbyRadii, [160_000, 160_000]);
});

Deno.test("a nearby refresh re-reads the database and updates the local result cache", async () => {
  cache.clear();
  const db = database();
  const query = listQuerySchema.parse({ lat: "38", lng: "-121", postType: "food", radiusKm: "5" });
  const ctx = context(db.client, null, query);
  await listProducts(ctx);
  await listProducts(ctx);
  assertEquals(db.nearbyRadii, [5_000]);

  const refresh = await listProducts({
    ...ctx,
    headers: new Headers({ "Cache-Control": "no-cache" }),
  });
  assertEquals(refresh.headers.get("Cache-Control"), "private, no-store");
  await listProducts(ctx);
  assertEquals(db.nearbyRadii, [5_000, 5_000]);
  cache.clear();
});

Deno.test("pantry directory offsets return the next rows without a location", async () => {
  const db = database(rows.map((row) => ({ ...row, post_type: "pantry" })));
  for (const offset of [0, 1]) {
    const query = listQuerySchema.parse({
      limit: "1",
      offset: String(offset),
      postType: "pantry",
    });
    const response = await listProducts(context(db.client, null, query));
    const { data, pagination } = await response.json();
    assertEquals(data.map((row: { id: number }) => row.id), [rows[offset].id]);
    assertEquals(pagination.hasMore, offset === 0);
  }
});
