/**
 * Listing writes must use the service-role client.
 *
 * `ctx.supabase` carries the caller's JWT and the anon key, so the containment
 * migrations revoke its writes (42501). The caller fake below has no write
 * method, so a regression to it throws instead of depending on RLS.
 */
import { assertEquals } from "./test-utils.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { createProduct } from "../api-v1-products/lib/handlers/create-product.ts";
import type { CoverEnsureDependencies } from "../api-v1-images/lib/cover-ensure.ts";
import { renderTitleCard } from "../api-v1-images/lib/cover-title-card.ts";
import { deleteProduct } from "../api-v1-products/lib/handlers/delete-product.ts";
import { updateProduct } from "../api-v1-products/lib/handlers/update-product.ts";
import type {
  CreateProductBody,
  ListQuery,
  UpdateProductBody,
} from "../api-v1-products/lib/schemas.ts";

const OWNER = "00000000-0000-0000-0000-0000000000aa";
const OTHER = "00000000-0000-0000-0000-0000000000bb";
const PRODUCT_ID = 4242;

/** Read-only PostgREST query: select().eq().maybeSingle(). No write methods. */
function readQuery(row: Record<string, unknown> | null) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq"]) builder[method] = () => builder;
  builder.maybeSingle = () => Promise.resolve({ data: row, error: null });
  return builder;
}

/** Write query: update().eq().select().maybeSingle(). No select-first reads. */
function writeQuery(row: Record<string, unknown> | null) {
  const builder: Record<string, unknown> = {};
  for (const method of ["update", "eq", "select"]) builder[method] = () => builder;
  builder.maybeSingle = () => Promise.resolve({ data: row, error: null });
  return builder;
}

function callerClient(row: Record<string, unknown>) {
  const client = { from: () => readQuery(row) };
  return client as unknown as SupabaseClient;
}

function writerClient(row: Record<string, unknown>) {
  const writes: string[] = [];
  const client = {
    from(table: string) {
      writes.push(table);
      return writeQuery(row);
    },
  };
  return { client: client as unknown as SupabaseClient, writes };
}

Deno.test("deleteProduct deactivates through the privileged client, not the caller client", async () => {
  const writer = writerClient({ id: PRODUCT_ID });
  const response = await deleteProduct({
    supabase: callerClient({ id: PRODUCT_ID, profile_id: OWNER }),
    rpcClient: writer.client,
    userId: OWNER,
    query: { id: String(PRODUCT_ID) } as ListQuery,
  } as HandlerContext<unknown, ListQuery>);

  assertEquals(response.status, 204);
  assertEquals(writer.writes, ["posts"]);
});

Deno.test("deleteProduct still refuses another owner's listing before writing", async () => {
  const writer = writerClient({ id: PRODUCT_ID });
  let status = 0;
  try {
    await deleteProduct({
      supabase: callerClient({ id: PRODUCT_ID, profile_id: OTHER }),
      rpcClient: writer.client,
      userId: OWNER,
      query: { id: String(PRODUCT_ID) } as ListQuery,
    } as HandlerContext<unknown, ListQuery>);
  } catch (error) {
    status = (error as { statusCode?: number }).statusCode ?? 0;
  }

  assertEquals(status, 403);
  assertEquals(writer.writes, []);
});

Deno.test("createProduct inserts through the privileged client and returns the row", async () => {
  const inserts: Record<string, unknown>[] = [];
  const writer: Record<string, unknown> = {
    from(table: string) {
      assertEquals(table, "posts");
      return {
        insert(payload: Record<string, unknown>) {
          inserts.push(payload);
          return {
            select: () => ({
              single: () =>
                Promise.resolve({
                  data: {
                    id: 77,
                    version: 1,
                    profile_id: OWNER,
                    post_name: payload.post_name,
                    post_description: payload.post_description,
                    images: payload.images,
                    post_type: payload.post_type,
                    is_active: true,
                  },
                  error: null,
                }),
            }),
          };
        },
      };
    },
  };
  const rpcCalls: string[] = [];
  const caller = {
    rpc(name: string) {
      rpcCalls.push(name);
      return Promise.resolve({ data: { valid: true }, error: null });
    },
    from() {
      throw new Error("createProduct must not write through the caller client");
    },
  };

  let storedCover: Uint8Array | undefined;
  const coverDependencies: CoverEnsureDependencies = {
    isAlive: () => Promise.resolve(false),
    generate: () => Promise.reject(new Error("generation unavailable")),
    render: renderTitleCard,
    store: (_path, bytes) => {
      storedCover = bytes;
      return Promise.resolve(
        "https://api.foodshare.club/storage/v1/object/public/posts/x/y.jpg",
      );
    },
    verify: () => Promise.resolve(storedCover ?? new Uint8Array()),
    remove: () => Promise.resolve(),
  };
  const response = await createProduct(
    {
      supabase: caller as unknown as SupabaseClient,
      rpcClient: writer as unknown as SupabaseClient,
      userId: OWNER,
      body: {
        title: "Apples",
        description: "Surplus apples",
        postType: "food",
        categoryMode: "manual",
        images: [],
        latitude: 51.5072,
        longitude: -0.1276,
        pickupAddress: "1 Verification Way, London",
      } as CreateProductBody,
      ctx: { requestId: "test-create" },
      headers: new Headers(),
      corsHeaders: {},
    } as unknown as HandlerContext<CreateProductBody>,
    {
      validateImages: () => Promise.resolve({ valid: true }),
      coverDependencies,
    },
  );

  assertEquals(response.status, 201);
  assertEquals(rpcCalls, ["validate_listing"]);
  assertEquals(inserts.length, 1);
  assertEquals(inserts[0].profile_id, OWNER);
  assertEquals(inserts[0].post_name, "Apples");
  assertEquals(
    inserts[0].images,
    ["https://api.foodshare.club/storage/v1/object/public/posts/x/y.jpg"],
  );
});

Deno.test("updateProduct writes through the privileged client, not the caller client", async () => {
  const writer = writerClient({ id: PRODUCT_ID, version: 4 });
  const response = await updateProduct({
    supabase: callerClient({
      id: PRODUCT_ID,
      profile_id: OWNER,
      version: 3,
      post_type: "food",
      post_name: "Apples",
      post_description: "Surplus apples",
      images: [],
      metadata: {},
    }),
    rpcClient: writer.client,
    userId: OWNER,
    query: { id: String(PRODUCT_ID) } as ListQuery,
    body: { version: 3, title: "More apples" } as UpdateProductBody,
  } as HandlerContext<UpdateProductBody, ListQuery>);

  assertEquals(response.status, 200);
  assertEquals(writer.writes, ["posts"]);
});
