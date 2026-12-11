/**
 * Create-handler cover guarantee (t_fcdab516).
 *
 * The create schema allows 0 images, but the handler runs the /cover/ensure
 * tier ladder before commit, so no 0-image row persists through the API:
 * a 0-image create lands at least one stored, readback-verified image, and a
 * forced ensure failure fails the create loudly with nothing inserted.
 * Schema bounds: create allows 0–3; update allows empty for server cover
 * generation and up to 3. Tier 2 (generation) is never attempted in the create
 * context — the service-only /cover/ensure repair route owns tier 2 — so
 * a 0-image create always falls through to the deterministic title-card
 * floor. Uses the repo's DI-mock convention — no network, no live
 * credentials.
 */

import { assertEquals, assertRejects } from "@std/assert";
import type { HandlerContext } from "../_shared/api-handler.ts";
import { ServerError, ValidationError } from "../_shared/errors.ts";
import { type CoverEnsureDependencies } from "../api-v1-images/lib/cover-ensure.ts";
import { renderTitleCard } from "../api-v1-images/lib/cover-title-card.ts";
import { createProduct } from "../api-v1-products/lib/handlers/create-product.ts";
import { updateProduct } from "../api-v1-products/lib/handlers/update-product.ts";
import {
  type CoverInput,
  createListingCover,
  fallbackCover,
  type TitleCardCoverProvenance,
  titleCardFloor,
} from "../api-v1-products/lib/listing-cover.ts";
import {
  type CreateProductBody,
  createProductSchema,
  type ListQuery,
  type UpdateProductBody,
  updateProductSchema,
} from "../api-v1-products/lib/schemas.ts";

const OWNER = "11111111-1111-4111-8111-111111111111";
const STORAGE_ORIGIN = "https://api.foodshare.club";
const storedUrl = (path: string) => `${STORAGE_ORIGIN}/storage/v1/object/public/posts/${path}`;
const ownImageUrl = (name: string) => storedUrl(`${OWNER}/${name}`);

// ---------------------------------------------------------------------------
// Schema bounds — the real API schemas, not copies
// ---------------------------------------------------------------------------

const schemaBody = {
  title: "Organic apples",
  description: "Fresh apples from the garden",
  postType: "food",
};

Deno.test("schema bounds: create accepts 0 images and defaults to empty", () => {
  const explicit = createProductSchema.safeParse({ ...schemaBody, images: [] });
  assertEquals(explicit.success, true);
  const omitted = createProductSchema.safeParse(schemaBody);
  assertEquals(omitted.success, true);
  if (omitted.success) assertEquals(omitted.data.images, []);
});

Deno.test("schema bounds: create accepts up to 3 images and rejects 4 or 5", () => {
  const images = (n: number) => Array.from({ length: n }, (_, i) => ownImageUrl(`img-${i}.jpg`));
  assertEquals(createProductSchema.safeParse({ ...schemaBody, images: images(3) }).success, true);
  assertEquals(createProductSchema.safeParse({ ...schemaBody, images: images(4) }).success, false);
  assertEquals(createProductSchema.safeParse({ ...schemaBody, images: images(5) }).success, false);
});

Deno.test("schema bounds: update allows empty for server cover generation, rejects above 3, accepts 1–3 and omission", () => {
  const images = (n: number) => Array.from({ length: n }, (_, i) => ownImageUrl(`img-${i}.jpg`));
  const update = (payload: Record<string, unknown>) =>
    updateProductSchema.safeParse({ version: 1, ...payload });
  assertEquals(update({ images: [] }).success, true);
  assertEquals(update({ images: images(4) }).success, false);
  assertEquals(update({ images: images(1) }).success, true);
  assertEquals(update({ images: images(3) }).success, true);
  assertEquals(update({ title: "Updated title" }).success, true);
});

// ---------------------------------------------------------------------------
// Tier-3 floor — the title card shared by the update path
// ---------------------------------------------------------------------------

const floorInput: CoverInput = {
  title: "Organic apples",
  description: "Fresh apples from the garden",
  postType: "food",
  images: [],
};

Deno.test("floor: renders, stores and readback-verifies one image with title-card provenance", async () => {
  const { deps, calls, stored } = ladderDeps();
  const outcome = await titleCardFloor(
    floorInput,
    OWNER,
    deps.store,
    deps.verify,
    deps.render,
  );
  assertEquals(outcome.images.length, 1);
  assertEquals(stored.has(outcome.images[0]), true);
  assertEquals(calls.render, 1);
  assertEquals(calls.store.length, 1);
  assertEquals(calls.store[0].startsWith(`${OWNER}/title-cards/`), true);
  assertEquals(outcome.cover.kind, "title-card");
  assertEquals(outcome.cover.renderer, "local-png-v1");
  assertEquals(outcome.cover.contextHash.length, 64);
});

Deno.test("floor: deterministic — the same listing yields the same content-addressed path", async () => {
  const firstDeps = ladderDeps().deps;
  const first = await titleCardFloor(
    floorInput,
    OWNER,
    firstDeps.store,
    firstDeps.verify,
  );
  const secondDeps = ladderDeps().deps;
  const second = await titleCardFloor(
    floorInput,
    OWNER,
    secondDeps.store,
    secondDeps.verify,
  );
  assertEquals(first.images, second.images);
});

Deno.test("floor: the default renderer is the production title card, offline", async () => {
  const { deps, stored } = ladderDeps();
  const outcome = await titleCardFloor(
    {
      title: "Community fridge restock",
      description: "Milk, bread, greens",
      postType: "food",
      images: [],
    },
    OWNER,
    deps.store,
    deps.verify,
  );
  assertEquals(outcome.images.length, 1);
  assertEquals(stored.has(outcome.images[0]), true);
  assertEquals(outcome.cover.kind, "title-card");
});

Deno.test("floor: a readback mismatch fails loudly", async () => {
  const { deps } = ladderDeps({
    verify: () => Promise.resolve(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])),
  });
  await assertRejects(
    () => titleCardFloor(floorInput, OWNER, deps.store, deps.verify, deps.render),
    ServerError,
  );
});

Deno.test("floor: a broken renderer fails loudly and nothing is stored", async () => {
  const { deps, calls } = ladderDeps({
    render: () => {
      throw new ServerError("renderer exploded");
    },
  });
  await assertRejects(
    () => titleCardFloor(floorInput, OWNER, deps.store, deps.verify, deps.render),
    ServerError,
  );
  assertEquals(calls.store.length, 0);
});

Deno.test("floor: a store failure propagates — no silent zero-image path", async () => {
  const { deps } = ladderDeps({
    store: () => Promise.reject(new ServerError("storage unavailable")),
  });
  await assertRejects(
    () => titleCardFloor(floorInput, OWNER, deps.store, deps.verify, deps.render),
    ServerError,
  );
});

Deno.test("fallback: a catalog refusal lands a stored title card", async () => {
  const stored = new Map<string, Uint8Array>();
  const outcome = await fallbackCover(
    {
      title: "Help at the community garden",
      description: "Saturday morning volunteering",
      postType: "volunteer",
      images: [],
    },
    OWNER,
    [],
    (path, bytes, _contentType) => {
      const url = storedUrl(path);
      stored.set(url, bytes);
      return Promise.resolve(url);
    },
    (url) => {
      const bytes = stored.get(url);
      return bytes ? Promise.resolve(bytes) : Promise.reject(new Error("readback 404"));
    },
  );
  assertEquals(outcome.images.length, 1);
  assertEquals(stored.has(outcome.images[0]), true);
  if (outcome.cover.kind !== "title-card") throw new Error("expected a title-card cover");
  assertEquals(outcome.cover.renderer, "local-png-v1");
});

Deno.test("createListingCover: no overrides falls from the catalog to the floor", async () => {
  const { deps, stored } = ladderDeps();
  const supabase = {
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: () => Promise.resolve({ data: [] }),
        }),
      }),
    }),
  };
  const outcome = await createListingCover(
    {
      title: "Help at the community garden",
      description: "Saturday morning volunteering",
      postType: "volunteer",
      images: [],
    },
    OWNER,
    supabase as never,
    "test-request",
    undefined,
    {
      quota: () => Promise.resolve(true),
      search: () => Promise.reject(new Error("no reference")),
      generate: () => Promise.reject(new Error("no generation")),
      download: () => Promise.reject(new Error("unused")),
      store: deps.store,
      verify: deps.verify,
      render: deps.render,
    },
  );
  assertEquals(outcome.images.length, 1);
  assertEquals(stored.has(outcome.images[0]), true);
  if (outcome.cover?.kind !== "title-card") {
    throw new Error("expected the catalog refusal to land a title card");
  }
  assertEquals(outcome.cover.renderer, "local-png-v1");
});

// ---------------------------------------------------------------------------
// Handler guarantee — DI mocks per the cover-ensure test convention
// ---------------------------------------------------------------------------

function ladderDeps(overrides: Partial<CoverEnsureDependencies> = {}) {
  const stored = new Map<string, Uint8Array>();
  const calls = { store: [] as string[], remove: [] as string[], generate: 0, render: 0 };
  const deps: CoverEnsureDependencies = {
    isAlive: () => Promise.resolve(false),
    generate: () => {
      calls.generate++;
      return Promise.reject(new Error("generation unavailable"));
    },
    render: (title, description) => {
      calls.render++;
      return renderTitleCard(title, description);
    },
    store: (path, bytes, _contentType) => {
      calls.store.push(path);
      const url = storedUrl(path);
      stored.set(url, bytes);
      return Promise.resolve(url);
    },
    verify: (url) => {
      const bytes = stored.get(url);
      if (!bytes) return Promise.reject(new Error("readback 404"));
      return Promise.resolve(bytes);
    },
    remove: (path) => {
      calls.remove.push(path);
      stored.delete(storedUrl(path));
      return Promise.resolve();
    },
    ...overrides,
  };
  return { deps, calls, stored };
}

function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, Deno.env.get(key));
    if (value === undefined) Deno.env.delete(key);
    else Deno.env.set(key, value);
  }
  return fn().finally(() => {
    for (const [key, value] of previous) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  });
}

interface InsertPayload {
  images: string[];
  metadata: { cover?: { kind: string } };
}

function mockCreateContext(options: {
  images?: string[];
  rpcError?: { message: string } | null;
  insertError?: { message: string } | null;
  invalid?: boolean;
} = {}) {
  const rpcCalls: unknown[] = [];
  const inserts: InsertPayload[] = [];
  const images = options.images ?? [];
  const supabase = {
    rpc: (name: string, args: unknown) => {
      if (name !== "validate_listing") throw new Error(`Unexpected rpc: ${name}`);
      rpcCalls.push(args);
      return Promise.resolve({
        data: { valid: !options.invalid, errors: [], sanitized: {} },
        error: options.rpcError ?? null,
      });
    },
    from: (table: string) => {
      if (table !== "posts") throw new Error(`Unexpected table: ${table}`);
      return {
        insert: (payload: InsertPayload) => {
          inserts.push(payload);
          return {
            select: () => ({
              single: () =>
                Promise.resolve({
                  data: options.insertError ? null : {
                    id: 42,
                    profile_id: OWNER,
                    post_name: "Organic apples",
                    post_type: "food",
                    images: payload.images,
                    is_active: true,
                    version: 1,
                  },
                  error: options.insertError ?? null,
                }),
            }),
          };
        },
      };
    },
    functions: { invoke: () => Promise.resolve({ data: null, error: null }) },
  };
  const body: CreateProductBody = {
    title: "Organic apples",
    description: "Fresh apples from the garden",
    postType: "food",
    images,
    latitude: 51.5074,
    longitude: -0.1278,
  };
  const ctx = {
    request: new Request(`${STORAGE_ORIGIN}/functions/v1/api-v1-products`, { method: "POST" }),
    body,
    userId: OWNER,
    supabase,
    rpcClient: supabase,
    ctx: { requestId: "test-request" },
    corsHeaders: {},
  } as unknown as HandlerContext<CreateProductBody>;
  return { ctx, rpcCalls, inserts };
}

Deno.test("create guarantee: 0-image create persists at least one stored image", async () => {
  const { deps, calls, stored } = ladderDeps();
  const { ctx, rpcCalls, inserts } = mockCreateContext({ images: [] });
  const response = await createProduct(ctx, {
    coverDependencies: deps,
    validateImages: () => Promise.resolve({ valid: true }),
  });
  assertEquals(response.status, 201);
  const payload = await response.json();
  assertEquals(payload.success, true);
  assertEquals(payload.data.images.length >= 1, true);
  assertEquals(inserts.length, 1);
  assertEquals(inserts[0].images, payload.data.images);
  assertEquals(inserts[0].images.length, 1);
  // The persisted URL is the readback-verified stored object.
  assertEquals(stored.has(inserts[0].images[0]), true);
  assertEquals(
    inserts[0].images[0].startsWith(
      `${STORAGE_ORIGIN}/storage/v1/object/public/posts/${OWNER}/cover-ensure/`,
    ),
    true,
  );
  assertEquals(inserts[0].metadata.cover?.kind, "title-card");
  // Tier 2 is never attempted in the create context — zero generation calls
  // means zero paid fal-ai requests before validate_listing can reject.
  assertEquals(calls.generate, 0);
  // The transactional validation gate saw the guaranteed images, not the empty input.
  assertEquals((rpcCalls[0] as { p_images: string[] }).p_images, inserts[0].images);
  assertEquals(calls.store.length, 1);
});

Deno.test("create guarantee: no generation attempted in the create context", async () => {
  const { deps, calls } = ladderDeps();
  const { ctx, inserts } = mockCreateContext({ images: [] });
  const response = await createProduct(ctx, {
    coverDependencies: deps,
    validateImages: () => Promise.resolve({ valid: true }),
  });
  assertEquals(response.status, 201);
  // Tier 2 is never attempted in the create context — the floor is forced.
  assertEquals(calls.generate, 0);
  assertEquals(calls.render, 1);
  assertEquals(inserts[0].images.length >= 1, true);
  assertEquals(inserts[0].metadata.cover?.kind, "title-card");
});

Deno.test("create guarantee: a broken floor fails the create loudly, nothing inserts", async () => {
  const { deps, calls } = ladderDeps({
    render: () => {
      throw new ServerError("renderer exploded");
    },
  });
  const { ctx, rpcCalls, inserts } = mockCreateContext({ images: [] });
  await assertRejects(() =>
    createProduct(ctx, {
      coverDependencies: deps,
      validateImages: () => Promise.resolve({ valid: true }),
    }), ServerError);
  assertEquals(inserts.length, 0);
  assertEquals(rpcCalls.length, 0);
  assertEquals(calls.store.length, 0);
});

Deno.test("create guarantee: a forced store failure fails the create loudly", async () => {
  const { deps } = ladderDeps({
    store: () => Promise.reject(new ServerError("storage unavailable")),
  });
  const { ctx, inserts } = mockCreateContext({ images: [] });
  await assertRejects(() =>
    createProduct(ctx, {
      coverDependencies: deps,
      validateImages: () => Promise.resolve({ valid: true }),
    }), ServerError);
  assertEquals(inserts.length, 0);
});

Deno.test("create guarantee: readback mismatch fails the create loudly", async () => {
  const { deps } = ladderDeps({
    verify: () => Promise.resolve(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])),
  });
  const { ctx, inserts } = mockCreateContext({ images: [] });
  await assertRejects(() =>
    createProduct(ctx, {
      coverDependencies: deps,
      validateImages: () => Promise.resolve({ valid: true }),
    }), ServerError);
  assertEquals(inserts.length, 0);
});

Deno.test("create guarantee: failed insert removes the stored cover and propagates", async () => {
  const { deps, calls } = ladderDeps();
  const { ctx, inserts } = mockCreateContext({
    images: [],
    insertError: { message: "connection lost" },
  });
  await assertRejects(() =>
    createProduct(ctx, {
      coverDependencies: deps,
      validateImages: () => Promise.resolve({ valid: true }),
    })
  );
  assertEquals(inserts.length, 1); // the single commit attempt failed
  assertEquals(calls.remove.length, 1); // stored object cleaned up
  assertEquals(calls.remove[0].startsWith(`${OWNER}/cover-ensure/`), true);
});

Deno.test("create guarantee: invalid content fails before insert and cleans the cover", async () => {
  const { deps, calls } = ladderDeps();
  const { ctx, inserts } = mockCreateContext({ images: [], invalid: true });
  await assertRejects(
    () =>
      createProduct(ctx, {
        coverDependencies: deps,
        validateImages: () => Promise.resolve({ valid: true }),
      }),
    ValidationError,
  );
  assertEquals(inserts.length, 0);
  assertEquals(calls.remove.length, 1);
});

Deno.test("create guarantee: unavailable validation removes the stored cover and fails", async () => {
  const { deps, calls } = ladderDeps();
  const { ctx, inserts } = mockCreateContext({
    images: [],
    rpcError: { message: "rpc down" },
  });
  await assertRejects(() =>
    createProduct(ctx, {
      coverDependencies: deps,
      validateImages: () => Promise.resolve({ valid: true }),
    }), ServerError);
  assertEquals(inserts.length, 0);
  assertEquals(calls.remove.length, 1);
});

Deno.test("create guarantee: live images are kept untouched, no cover writes", async () => {
  await withEnv({ SUPABASE_PUBLIC_URL: STORAGE_ORIGIN }, async () => {
    const live = ownImageUrl("live.jpg");
    const unexpected = () => {
      throw new Error("Live covers must not trigger generation, render or storage");
    };
    const { deps } = ladderDeps({
      isAlive: (url) => Promise.resolve(url === live),
      generate: unexpected,
      render: unexpected,
      store: unexpected,
    });
    const { ctx, inserts } = mockCreateContext({ images: [live] });
    const response = await createProduct(ctx, {
      coverDependencies: deps,
      validateImages: () => Promise.resolve({ valid: true }),
    });
    assertEquals(response.status, 201);
    assertEquals(inserts[0].images, [live]);
    assertEquals(inserts[0].metadata.cover, undefined);
  });
});

Deno.test("create guarantee: all-dead images are replaced by one stored cover", async () => {
  await withEnv({ SUPABASE_PUBLIC_URL: STORAGE_ORIGIN }, async () => {
    const { deps, stored } = ladderDeps();
    const dead = [ownImageUrl("dead-a.jpg"), ownImageUrl("dead-b.jpg")];
    const { ctx, inserts } = mockCreateContext({ images: dead });
    const response = await createProduct(ctx, {
      coverDependencies: deps,
      validateImages: () => Promise.resolve({ valid: true }),
    });
    assertEquals(response.status, 201);
    assertEquals(inserts[0].images.length, 1);
    assertEquals(stored.has(inserts[0].images[0]), true);
    assertEquals(inserts[0].metadata.cover?.kind, "title-card");
  });
});

// ---------------------------------------------------------------------------
// Update handler — clear-to-empty regenerates instead of emptying the row
// ---------------------------------------------------------------------------

interface UpdateRow {
  id: number;
  profile_id: string;
  version: number;
  post_type: string;
  post_name: string;
  post_description: string | null;
  images: string[];
  metadata: Record<string, unknown> | null;
}

const titleCardProvenance = (contextHash = "0".repeat(64)): TitleCardCoverProvenance => ({
  kind: "title-card",
  renderer: "local-png-v1",
  contextHash,
  matchedAt: "2026-12-10T00:00:00.000Z",
  disclosure: "Rendered locally from the listing title and description",
});

function mockUpdateContext(options: {
  body?: Partial<UpdateProductBody>;
  existing?: UpdateRow;
  updateError?: { message: string } | null;
} = {}) {
  const existing: UpdateRow = options.existing ?? {
    id: 42,
    profile_id: OWNER,
    version: 1,
    post_type: "food",
    post_name: "Organic apples",
    post_description: "Fresh apples from the garden",
    images: [ownImageUrl("old-a.jpg"), ownImageUrl("old-b.jpg")],
    metadata: {},
  };
  const updates: Array<Record<string, unknown>> = [];
  const supabase = {
    from: (table: string) => {
      if (table !== "posts") throw new Error(`Unexpected table: ${table}`);
      return {
        select: (_cols: string) => ({
          eq: (_col: string, _val: unknown) => ({
            maybeSingle: () => Promise.resolve({ data: existing, error: null }),
          }),
        }),
      };
    },
  };
  const rpcClient = {
    from: (table: string) => {
      if (table !== "posts") throw new Error(`Unexpected table: ${table}`);
      return {
        update: (payload: Record<string, unknown>) => {
          updates.push(payload);
          return {
            eq: (_col1: string, _val1: unknown) => ({
              eq: (_col2: string, _val2: unknown) => ({
                eq: (_col3: string, _val3: unknown) => ({
                  select: () => ({
                    maybeSingle: () =>
                      Promise.resolve({
                        data: options.updateError ? null : {
                          ...existing,
                          ...payload,
                          version: existing.version + 1,
                        },
                        error: options.updateError ?? null,
                      }),
                  }),
                }),
              }),
            }),
          };
        },
      };
    },
  };
  const body: UpdateProductBody = { version: 1, images: [], ...options.body };
  const ctx = {
    request: new Request(`${STORAGE_ORIGIN}/functions/v1/api-v1-products?id=42`, { method: "PUT" }),
    body,
    query: { id: "42" },
    userId: OWNER,
    supabase,
    rpcClient,
    ctx: { requestId: "test-update" },
    corsHeaders: {},
  } as unknown as HandlerContext<UpdateProductBody, ListQuery>;
  return { ctx, updates };
}

Deno.test("update guarantee: clearing images regenerates a cover instead of emptying the row", async () => {
  const floorUrl = ownImageUrl("title-cards/xyz.png");
  const seen: CoverInput[] = [];
  const { ctx, updates } = mockUpdateContext();
  const response = await updateProduct(ctx, {
    createCover: async (input) => {
      seen.push(input);
      return { images: [floorUrl], cover: titleCardProvenance() };
    },
  });
  assertEquals(response.status, 200);
  assertEquals(updates.length, 1);
  assertEquals(updates[0].images, [floorUrl]);
  assertEquals(seen.length, 1);
  assertEquals(seen[0].images, []);
  assertEquals(seen[0].title, "Organic apples");
  const metadata = updates[0].metadata as
    | { cover?: { kind: string }; cover_image_archive?: string[] }
    | undefined;
  assertEquals(metadata?.cover?.kind, "title-card");
  assertEquals(metadata?.cover_image_archive, [
    ownImageUrl("old-a.jpg"),
    ownImageUrl("old-b.jpg"),
  ]);
});

Deno.test("update guarantee: a failed regeneration fails the update, nothing writes", async () => {
  const { ctx, updates } = mockUpdateContext();
  await assertRejects(() =>
    updateProduct(ctx, {
      createCover: async () => {
        throw new ServerError("floor down");
      },
    }), ServerError);
  assertEquals(updates.length, 0);
});
