/**
 * Products API v1 Edge Function Tests
 *
 * Tests for the api-v1-products Edge Function endpoints.
 * Run with: deno test --allow-env --allow-net
 */

import {
  assertEquals,
  assertExists,
  cleanupTestEnv,
  createMockProduct,
  createMockRequest,
  createMockUser,
  setupTestEnv,
} from "./test-utils.ts";
import { z } from "zod";
import { transformProduct, transformProductDetail } from "../_shared/product-transformers.ts";

// ============================================================================
// Test Setup
// ============================================================================

Deno.test({
  name: "Products API - Test Suite",
  fn: async (t) => {
    setupTestEnv();

    // ========================================================================
    // Schema Validation Tests
    // ========================================================================

    await t.step("createProductSchema - validates required fields", () => {
      const createProductSchema = z.object({
        title: z.string().min(3).max(100),
        description: z.string().max(2000).optional(),
        images: z.array(z.url()).min(1).max(5),
        postType: z.enum(["food", "non-food", "request"]),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      });

      // Valid input
      const validInput = {
        title: "Fresh Vegetables",
        images: ["https://example.com/image.jpg"],
        postType: "food",
        latitude: 51.5074,
        longitude: -0.1278,
      };

      const result = createProductSchema.safeParse(validInput);
      assertEquals(result.success, true);
    });

    await t.step("createProductSchema - rejects invalid title", () => {
      const createProductSchema = z.object({
        title: z.string().min(3).max(100),
        images: z.array(z.url()).min(1).max(5),
        postType: z.enum(["food", "non-food", "request"]),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      });

      // Title too short
      const invalidInput = {
        title: "AB",
        images: ["https://example.com/image.jpg"],
        postType: "food",
        latitude: 51.5074,
        longitude: -0.1278,
      };

      const result = createProductSchema.safeParse(invalidInput);
      assertEquals(result.success, false);
    });

    await t.step("createProductSchema - rejects invalid coordinates", () => {
      const createProductSchema = z.object({
        title: z.string().min(3).max(100),
        images: z.array(z.url()).min(1).max(5),
        postType: z.enum(["food", "non-food", "request"]),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      });

      // Latitude out of range
      const invalidInput = {
        title: "Test Product",
        images: ["https://example.com/image.jpg"],
        postType: "food",
        latitude: 100, // Invalid: > 90
        longitude: -0.1278,
      };

      const result = createProductSchema.safeParse(invalidInput);
      assertEquals(result.success, false);
    });

    await t.step("createProductSchema - rejects empty images array", () => {
      const createProductSchema = z.object({
        title: z.string().min(3).max(100),
        images: z.array(z.url()).min(1).max(5),
        postType: z.enum(["food", "non-food", "request"]),
        latitude: z.number().min(-90).max(90),
        longitude: z.number().min(-180).max(180),
      });

      const invalidInput = {
        title: "Test Product",
        images: [], // Invalid: min 1 required
        postType: "food",
        latitude: 51.5074,
        longitude: -0.1278,
      };

      const result = createProductSchema.safeParse(invalidInput);
      assertEquals(result.success, false);
    });

    // ========================================================================
    // Request Handling Tests
    // ========================================================================

    await t.step("createMockRequest - creates valid GET request", () => {
      const request = createMockRequest({
        method: "GET",
        path: "/api-v1-products",
        searchParams: { postType: "food", limit: "10" },
      });

      assertEquals(request.method, "GET");
      const url = new URL(request.url);
      assertEquals(url.searchParams.get("postType"), "food");
      assertEquals(url.searchParams.get("limit"), "10");
    });

    await t.step(
      "createMockRequest - creates valid POST request with body",
      () => {
        const body = {
          title: "Test Product",
          images: ["https://example.com/image.jpg"],
          postType: "food",
          latitude: 51.5074,
          longitude: -0.1278,
        };

        const request = createMockRequest({
          method: "POST",
          path: "/api-v1-products",
          body,
          headers: {
            Authorization: "Bearer test-token",
          },
        });

        assertEquals(request.method, "POST");
        assertEquals(request.headers.get("Authorization"), "Bearer test-token");
        assertEquals(request.headers.get("Content-Type"), "application/json");
      },
    );

    // ========================================================================
    // Mock Data Tests
    // ========================================================================

    await t.step("createMockProduct - generates valid product data", () => {
      const product = createMockProduct();

      assertExists(product.id);
      assertExists(product.title);
      assertExists(product.images);
      assertEquals(product.is_active, true);
      assertEquals(typeof product.latitude, "number");
      assertEquals(typeof product.longitude, "number");
    });

    await t.step("createMockProduct - accepts overrides", () => {
      const product = createMockProduct({
        title: "Custom Title",
        is_active: false,
      });

      assertEquals(product.title, "Custom Title");
      assertEquals(product.is_active, false);
    });

    await t.step("createMockUser - generates valid user data", () => {
      const user = createMockUser();

      assertExists(user.id);
      assertExists(user.email);
      assertEquals(user.role, "authenticated");
    });

    // ========================================================================
    // Query Parameter Validation Tests
    // ========================================================================

    await t.step("listQuerySchema - validates optional parameters", () => {
      const listQuerySchema = z.object({
        postType: z.enum(["food", "non-food", "request"]).optional(),
        limit: z.string().optional(),
        cursor: z.string().optional(),
      });

      // Empty query is valid
      const emptyResult = listQuerySchema.safeParse({});
      assertEquals(emptyResult.success, true);

      // With filters
      const withFilters = listQuerySchema.safeParse({
        postType: "food",
        limit: "20",
      });
      assertEquals(withFilters.success, true);
    });

    await t.step("listQuerySchema - rejects invalid postType", () => {
      const listQuerySchema = z.object({
        postType: z.enum(["food", "non-food", "request"]).optional(),
      });

      const result = listQuerySchema.safeParse({
        postType: "invalid-type",
      });
      assertEquals(result.success, false);
    });

    // ========================================================================
    // Update Schema Tests
    // ========================================================================

    await t.step(
      "updateProductSchema - requires version for optimistic locking",
      () => {
        const updateProductSchema = z.object({
          title: z.string().min(3).max(100).optional(),
          description: z.string().max(2000).optional(),
          version: z.number().int().positive(),
        });

        // Missing version
        const withoutVersion = updateProductSchema.safeParse({
          title: "Updated Title",
        });
        assertEquals(withoutVersion.success, false);

        // With version
        const withVersion = updateProductSchema.safeParse({
          title: "Updated Title",
          version: 1,
        });
        assertEquals(withVersion.success, true);
      },
    );

    // ========================================================================
    // Cleanup
    // ========================================================================

    cleanupTestEnv();
  },
});

// ============================================================================
// Integration Tests (require running Supabase)
// ============================================================================

Deno.test({
  name: "Products API - Integration Tests",
  ignore: Deno.env.get("CI") !== "true", // B-1-2 documented skip: placeholder — needs a live Supabase instance + deployed Edge Function; steps make no real requests until an integration harness exists
  fn: async (t) => {
    await t.step("GET /api-v1-products - returns product list", async () => {
      // This would make a real request to the Edge Function
      // Skipped by default, enabled in CI
      console.log("Integration test placeholder");
    });

    await t.step(
      "POST /api-v1-products - creates product with valid auth",
      async () => {
        // This would make a real request to the Edge Function
        console.log("Integration test placeholder");
      },
    );

    await t.step(
      "POST /api-v1-products - rejects unauthenticated request",
      async () => {
        // This would make a real request to the Edge Function
        console.log("Integration test placeholder");
      },
    );
  },
});

// ============================================================================
// Images dedupe in product transformers (t_a0bd9af5)
// ============================================================================

Deno.test({
  name: "Products API - transformProduct dedupes repeated image URLs",
  fn: async (t) => {
    const cardUrl = "https://cdn.test/posts/u1/cover-ensure/4366002f.png";
    const photoUrl = "https://cdn.test/posts/u1/photo.jpg";

    await t.step("collapses repeated URLs preserving first-occurrence order", () => {
      // Prod id=1920 shape: the same title-card URL stored three times.
      const tripled = transformProduct({
        id: 1920,
        post_name: "title card",
        images: [cardUrl, cardUrl, cardUrl],
      });
      assertEquals(tripled.images, [cardUrl]);

      const mixed = transformProduct({
        id: 1913,
        post_name: "mixed",
        images: [cardUrl, photoUrl, cardUrl, photoUrl],
      });
      assertEquals(mixed.images, [cardUrl, photoUrl]);
    });

    await t.step("transformed output is duplicate-free", () => {
      const out = transformProduct({
        id: 1917,
        post_name: "dup-free check",
        images: [cardUrl, cardUrl, photoUrl, cardUrl],
      });
      const urls = out.images as string[];
      assertEquals(new Set(urls).size, urls.length);
    });

    await t.step("transformProductDetail inherits the dedupe", () => {
      // Prod id=36 shape: legacy duplicate pair. The detail transformer's
      // inferred return type drops the row index signature, so re-widen
      // through a fresh literal to assert on `images`.
      const detail = transformProductDetail({
        id: 36,
        post_name: "legacy",
        images: [cardUrl, cardUrl],
      });
      const out: Record<string, unknown> = { ...detail };
      assertEquals(out.images, [cardUrl]);
    });

    await t.step("non-string entries pass through; missing images untouched", () => {
      const out = transformProduct({
        id: 2,
        post_name: "mixed types",
        images: [null, cardUrl, "telegram:photo", cardUrl],
      });
      assertEquals(out.images, [null, cardUrl, "telegram:photo"]);

      const none = transformProduct({ id: 3, post_name: "no images" });
      assertEquals(none.images, undefined);
    });
  },
});

// ============================================================================
// AI Act Art. 50 disclosure flag (t_3fdc6f25): descriptionAiAssisted
// schema -> posts.metadata.ai_description_assisted -> payload read-back
// ============================================================================

import { createProductSchema, updateProductSchema } from "../api-v1-products/lib/schemas.ts";
import { createProduct } from "../api-v1-products/lib/handlers/create-product.ts";
import { updateProduct } from "../api-v1-products/lib/handlers/update-product.ts";
import type { CoverEnsureDependencies } from "../api-v1-images/lib/cover-ensure.ts";
import { renderTitleCard } from "../api-v1-images/lib/cover-title-card.ts";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { HandlerContext } from "../_shared/api-handler.ts";
import type {
  CreateProductBody,
  ListQuery,
  UpdateProductBody,
} from "../api-v1-products/lib/schemas.ts";

const AI_LABEL_OWNER = "00000000-0000-0000-0000-0000000000aa";
const AI_LABEL_PRODUCT_ID = 4242;

Deno.test("createProductSchema - descriptionAiAssisted flag (t_3fdc6f25)", async (t) => {
  const base = {
    title: "Sourdough loaf",
    postType: "food",
    images: [],
    latitude: 51.5072,
    longitude: -0.1276,
  };

  await t.step("true is accepted", () => {
    assertEquals(
      createProductSchema.safeParse({ ...base, descriptionAiAssisted: true }).success,
      true,
    );
  });
  await t.step("false is accepted", () => {
    assertEquals(
      createProductSchema.safeParse({ ...base, descriptionAiAssisted: false }).success,
      true,
    );
  });
  await t.step("absence is accepted (unlabeled)", () => {
    assertEquals(createProductSchema.safeParse(base).success, true);
  });
  await t.step("non-boolean is rejected", () => {
    assertEquals(
      createProductSchema.safeParse({ ...base, descriptionAiAssisted: "yes" }).success,
      false,
    );
  });
});

Deno.test("updateProductSchema - descriptionAiAssisted flag (t_3fdc6f25)", async (t) => {
  await t.step("true, false and absence are accepted", () => {
    assertEquals(
      updateProductSchema.safeParse({ version: 1, descriptionAiAssisted: true }).success,
      true,
    );
    assertEquals(
      updateProductSchema.safeParse({ version: 1, descriptionAiAssisted: false }).success,
      true,
    );
    assertEquals(updateProductSchema.safeParse({ version: 1 }).success, true);
  });
  await t.step("non-boolean is rejected", () => {
    assertEquals(
      updateProductSchema.safeParse({ version: 1, descriptionAiAssisted: 1 }).success,
      false,
    );
  });
});

/** Cover-ladder DI identical to product-write-client.test.ts (tier-0 floor). */
function aiLabelCoverDependencies(capture: { stored?: Uint8Array }): CoverEnsureDependencies {
  return {
    isAlive: () => Promise.resolve(false),
    generate: () => Promise.reject(new Error("generation unavailable")),
    render: renderTitleCard,
    store: (_path, bytes) => {
      capture.stored = bytes;
      return Promise.resolve(
        "https://api.foodshare.club/storage/v1/object/public/posts/x/y.jpg",
      );
    },
    verify: () => Promise.resolve(capture.stored ?? new Uint8Array()),
    remove: () => Promise.resolve(),
  };
}

/** Run createProduct against a capturing writer; returns insert payloads + JSON. */
async function runCreateWithFlag(body: Record<string, unknown>) {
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
                    profile_id: AI_LABEL_OWNER,
                    post_name: payload.post_name,
                    post_description: payload.post_description,
                    images: payload.images,
                    post_type: payload.post_type,
                    is_active: true,
                    // The stored row echoes what was written, including metadata.
                    metadata: payload.metadata,
                  },
                  error: null,
                }),
            }),
          };
        },
      };
    },
  };
  const caller = {
    rpc(_name: string) {
      return Promise.resolve({ data: { valid: true }, error: null });
    },
    from() {
      throw new Error("createProduct must not write through the caller client");
    },
  };
  const coverCapture: { stored?: Uint8Array } = {};
  const response = await createProduct(
    {
      supabase: caller as unknown as SupabaseClient,
      rpcClient: writer as unknown as SupabaseClient,
      userId: AI_LABEL_OWNER,
      body,
      ctx: { requestId: "test-ai-label" },
      headers: new Headers(),
      corsHeaders: {},
    } as unknown as HandlerContext<CreateProductBody>,
    {
      validateImages: () => Promise.resolve({ valid: true }),
      coverDependencies: aiLabelCoverDependencies(coverCapture),
    },
  );
  const json = await response.json() as { data: Record<string, unknown> };
  return { inserts, response, json };
}

const CREATE_BASE_BODY = {
  title: "Apples",
  description: "Surplus apples",
  postType: "food",
  categoryMode: "manual",
  images: [],
  latitude: 51.5072,
  longitude: -0.1276,
};

Deno.test("createProduct persists the AI label into metadata and returns it (t_3fdc6f25)", async (t) => {
  await t.step("flag true -> metadata.ai_description_assisted written + payload true", async () => {
    const { inserts, response, json } = await runCreateWithFlag({
      ...CREATE_BASE_BODY,
      descriptionAiAssisted: true,
    });
    assertEquals(response.status, 201);
    assertEquals(inserts.length, 1);
    const metadata = inserts[0].metadata as Record<string, unknown>;
    assertEquals(metadata.ai_description_assisted, true);
    assertEquals(json.data.description_ai_assisted, true);
  });

  await t.step("flag false -> no affirmative mark written, payload false", async () => {
    const { inserts, json } = await runCreateWithFlag({
      ...CREATE_BASE_BODY,
      descriptionAiAssisted: false,
    });
    const metadata = inserts[0].metadata as Record<string, unknown>;
    assertEquals("ai_description_assisted" in metadata, false);
    assertEquals(json.data.description_ai_assisted, false);
  });

  await t.step("absence -> unlabeled, payload false", async () => {
    const { inserts, json } = await runCreateWithFlag({ ...CREATE_BASE_BODY });
    const metadata = inserts[0].metadata as Record<string, unknown>;
    assertEquals("ai_description_assisted" in metadata, false);
    assertEquals(json.data.description_ai_assisted, false);
  });
});

/** Run updateProduct against a capturing writer; returns update payloads + JSON. */
async function runUpdateWithFlag(body: Record<string, unknown>) {
  const updates: Record<string, unknown>[] = [];
  const writer = {
    from(table: string) {
      assertEquals(table, "posts");
      const builder: Record<string, unknown> = {};
      for (const method of ["eq", "select"]) builder[method] = () => builder;
      builder.update = (payload: Record<string, unknown>) => {
        updates.push(payload);
        return builder;
      };
      builder.maybeSingle = () =>
        Promise.resolve({
          data: {
            id: AI_LABEL_PRODUCT_ID,
            version: 4,
            profile_id: AI_LABEL_OWNER,
            post_name: "Sourdough loaf",
            images: [],
            is_active: true,
            metadata: updates[0]?.metadata ?? {},
          },
          error: null,
        });
      return builder;
    },
  };
  const callerRow = {
    id: AI_LABEL_PRODUCT_ID,
    profile_id: AI_LABEL_OWNER,
    version: 3,
    post_type: "food",
    post_name: "Sourdough loaf",
    post_description: "Old text",
    images: [],
    metadata: { classification: { source: "rules" } },
  };
  const caller = {
    from: () => {
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq"]) builder[method] = () => builder;
      builder.maybeSingle = () => Promise.resolve({ data: callerRow, error: null });
      return builder;
    },
  };
  const response = await updateProduct(
    {
      supabase: caller as unknown as SupabaseClient,
      rpcClient: writer as unknown as SupabaseClient,
      userId: AI_LABEL_OWNER,
      query: { id: String(AI_LABEL_PRODUCT_ID) } as ListQuery,
      body,
      headers: new Headers(),
      corsHeaders: {},
    } as unknown as HandlerContext<UpdateProductBody, ListQuery>,
  );
  const json = await response.json() as { data: Record<string, unknown> };
  return { updates, response, json };
}

Deno.test("updateProduct merges the AI label into stored metadata (t_3fdc6f25)", async (t) => {
  await t.step(
    "flag true -> metadata mark set, existing metadata preserved, payload true",
    async () => {
      const { updates, response, json } = await runUpdateWithFlag({
        version: 3,
        descriptionAiAssisted: true,
      });
      assertEquals(response.status, 200);
      assertEquals(updates.length, 1);
      const metadata = updates[0].metadata as Record<string, unknown>;
      assertEquals(metadata.ai_description_assisted, true);
      assertEquals(metadata.classification, { source: "rules" });
      assertEquals(json.data.description_ai_assisted, true);
    },
  );

  await t.step("flag false -> mark cleared to false", async () => {
    const { updates } = await runUpdateWithFlag({
      version: 3,
      descriptionAiAssisted: false,
    });
    const metadata = updates[0].metadata as Record<string, unknown>;
    assertEquals(metadata.ai_description_assisted, false);
  });

  await t.step("absence -> metadata untouched", async () => {
    const { updates } = await runUpdateWithFlag({ version: 3, title: "Renamed" });
    assertEquals(updates[0].metadata, undefined);
  });
});

Deno.test("transformProduct surfaces description_ai_assisted from metadata (t_3fdc6f25)", async (t) => {
  await t.step("metadata mark true -> payload true", () => {
    assertEquals(
      transformProduct({ id: 1, metadata: { ai_description_assisted: true } })
        .description_ai_assisted,
      true,
    );
  });
  await t.step("metadata without the mark -> false", () => {
    assertEquals(
      transformProduct({ id: 2, metadata: { classification: {} } }).description_ai_assisted,
      false,
    );
  });
  await t.step("missing metadata -> false", () => {
    assertEquals(transformProduct({ id: 3 }).description_ai_assisted, false);
  });
  await t.step("non-true mark is not a label", () => {
    assertEquals(
      transformProduct({ id: 4, metadata: { ai_description_assisted: "yes" } })
        .description_ai_assisted,
      false,
    );
  });
  await t.step("detail inherits the flag", () => {
    const detail: Record<string, unknown> = {
      ...transformProductDetail({ id: 5, metadata: { ai_description_assisted: true } }),
    };
    assertEquals(detail.description_ai_assisted, true);
  });
});
