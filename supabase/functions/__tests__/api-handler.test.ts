/**
 * API Handler Tests
 *
 * Comprehensive test suite for the unified API handler
 */

import { assertEquals, assertExists } from "@std/assert";
import { createAPIHandler, created, ok, paginated } from "../_shared/api-handler.ts";
import { z } from "zod";

// Set up test environment variables required by createSupabaseClient
Deno.env.set("SUPABASE_URL", "http://localhost:54321");
Deno.env.set("SUPABASE_ANON_KEY", "test-anon-key");

// Mock Supabase client (available for future test expansion)
// @ts-ignore Kept for future tests
const _mockSupabase = {
  auth: {
    getUser: () =>
      Promise.resolve({
        data: { user: { id: "test-user-id" } },
        error: null,
      }),
  },
  from: () => ({
    select: () => ({
      eq: () => Promise.resolve({ data: [], error: null }),
    }),
  }),
};

Deno.test("API Handler - GET request without auth", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        handler: async (ctx) => {
          return ok({ message: "Hello World" }, ctx);
        },
      },
    },
  });

  const request = new Request("https://example.com/test", {
    method: "GET",
  });

  const response = await handler(request);
  assertEquals(response.status, 200);

  const body = await response.json();
  assertEquals(body.success, true);
  assertEquals(body.data.message, "Hello World");
  assertExists(body.meta.requestId);
  assertExists(body.meta.timestamp);
});

Deno.test("API Handler - skipOptionalAuth does not ask GoTrue about a machine token", async () => {
  const originalFetch = globalThis.fetch;
  let authCalls = 0;
  globalThis.fetch = ((input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url.includes("/auth/v1/user")) authCalls++;
    return Promise.resolve(
      new Response(JSON.stringify({ id: "test-user" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;
  try {
    const handler = createAPIHandler({
      service: "ops-v1",
      requireAuth: false,
      skipOptionalAuth: true,
      routes: { GET: { handler: async (ctx) => ok({ ok: true }, ctx) } },
    });
    const response = await handler(
      new Request("https://example.com/ops/v1/status", {
        headers: { authorization: "Bearer opaque-machine-token" },
      }),
    );
    assertEquals(response.status, 200);
    assertEquals(authCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("API Handler - optional auth fails closed when Auth is temporarily unavailable", async () => {
  const originalFetch = globalThis.fetch;
  const restAuthHeaders: string[] = [];
  let authCalls = 0;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.url.includes("/auth/v1/user")) {
      authCalls++;
      return Promise.resolve(
        new Response(JSON.stringify({ code: "unexpected_failure", msg: "upstream unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (request.url.includes("/rest/v1/posts")) {
      restAuthHeaders.push(request.headers.get("authorization") ?? "");
      return Promise.resolve(
        new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }),
      );
    }
    return Promise.resolve(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  }) as typeof fetch;
  try {
    const handler = createAPIHandler({
      service: "test-service",
      requireAuth: false,
      routes: {
        GET: {
          handler: async (ctx) => {
            const { data, error } = await ctx.supabase.from("posts").select("id").limit(1);
            if (error) throw error;
            return ok({ rows: data, userId: ctx.userId }, ctx);
          },
        },
      },
    });
    const response = await handler(
      new Request("https://example.com/test", {
        headers: { authorization: "Bearer valid-user-token" },
      }),
    );
    assertEquals(response.status, 503);
    const body = await response.json();
    assertEquals(body.success, false);
    assertEquals(body.error.code, "SERVICE_UNAVAILABLE");
    assertEquals(body.error.retryable, true);
    assertEquals(authCalls, 1);
    assertEquals(restAuthHeaders, []);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("API Handler - required auth returns 401 when the bearer is missing", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: true,
    routes: { GET: { handler: async (ctx) => ok({ userId: ctx.userId }, ctx) } },
  });
  const response = await handler(new Request("https://example.com/test"));
  assertEquals(response.status, 401);
  const body = await response.json();
  assertEquals(body.success, false);
  assertEquals(body.error.code, "AUTHENTICATION_ERROR");
});

Deno.test("API Handler - required auth returns retryable 503 when Auth is temporarily unavailable", async () => {
  const originalFetch = globalThis.fetch;
  let authCalls = 0;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.url.includes("/auth/v1/user")) {
      authCalls++;
      return Promise.resolve(
        new Response(JSON.stringify({ code: "unexpected_failure", msg: "upstream unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    return Promise.resolve(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  }) as typeof fetch;
  try {
    const handler = createAPIHandler({
      service: "test-service",
      requireAuth: true,
      routes: { GET: { handler: async (ctx) => ok({ userId: ctx.userId }, ctx) } },
    });
    const response = await handler(
      new Request("https://example.com/test", {
        headers: { authorization: "Bearer valid-user-token" },
      }),
    );
    assertEquals(response.status, 503);
    const body = await response.json();
    assertEquals(body.success, false);
    assertEquals(body.error.code, "SERVICE_UNAVAILABLE");
    assertEquals(body.error.retryable, true);
    assertEquals(authCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("API Handler - required auth still returns 401 for a rejected bearer", async () => {
  const originalFetch = globalThis.fetch;
  let authCalls = 0;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.url.includes("/auth/v1/user")) {
      authCalls++;
      return Promise.resolve(
        new Response(JSON.stringify({ code: "bad_jwt", msg: "invalid JWT" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    return Promise.resolve(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  }) as typeof fetch;
  try {
    const handler = createAPIHandler({
      service: "test-service",
      requireAuth: true,
      routes: { GET: { handler: async (ctx) => ok({ userId: ctx.userId }, ctx) } },
    });
    const response = await handler(
      new Request("https://example.com/test", {
        headers: { authorization: "Bearer expired-user-token" },
      }),
    );
    assertEquals(response.status, 401);
    const body = await response.json();
    assertEquals(body.success, false);
    assertEquals(body.error.code, "AUTHENTICATION_ERROR");
    assertEquals(authCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("API Handler - optional auth keeps the service-role bearer for a valid service credential", async () => {
  const originalFetch = globalThis.fetch;
  const originalKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const SERVICE_KEY = "test-ser" + "vice-key";
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  const restAuthHeaders: string[] = [];
  let authCalls = 0;
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.url.includes("/auth/v1/user")) {
      authCalls++;
      // GoTrue rejects service keys: it is not a user token. The handler
      // must not consult it for a verified service credential.
      return Promise.resolve(
        new Response(JSON.stringify({ code: "bad_jwt", msg: "invalid JWT" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (request.url.includes("/rest/v1/posts")) {
      restAuthHeaders.push(request.headers.get("authorization") ?? "");
      return Promise.resolve(
        new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }),
      );
    }
    return Promise.resolve(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  }) as typeof fetch;
  try {
    const handler = createAPIHandler({
      service: "test-service",
      requireAuth: false,
      routes: {
        GET: {
          handler: async (ctx) => {
            const { data, error } = await ctx.supabase.from("posts").select("id").limit(1);
            if (error) throw error;
            return ok({ rows: data, userId: ctx.userId }, ctx);
          },
        },
      },
    });
    const response = await handler(
      new Request("https://example.com/test", {
        headers: { authorization: `Bearer ${SERVICE_KEY}` },
      }),
    );
    assertEquals(response.status, 200);
    // The service bearer must reach PostgREST untouched: downgrading to the
    // anon client strips the service role and RLS hides privileged tables
    // (the enrich-queue drain claimed zero rows while 20 were pending).
    assertEquals(restAuthHeaders, [`Bearer ${SERVICE_KEY}`]);
    assertEquals(authCalls, 0);
    const body = await response.json();
    assertEquals(body.data.userId, null);
  } finally {
    globalThis.fetch = originalFetch;
    if (originalKey === undefined) Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    else Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", originalKey);
  }
});

Deno.test("API Handler - optional auth falls back to anon only for a rejected bearer", async () => {
  const originalFetch = globalThis.fetch;
  const restAuthHeaders: string[] = [];
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (request.url.includes("/auth/v1/user")) {
      return Promise.resolve(
        new Response(JSON.stringify({ code: "bad_jwt", msg: "invalid JWT" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        }),
      );
    }
    if (request.url.includes("/rest/v1/posts")) {
      restAuthHeaders.push(request.headers.get("authorization") ?? "");
      return Promise.resolve(
        new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } }),
      );
    }
    return Promise.resolve(
      new Response("{}", { status: 200, headers: { "Content-Type": "application/json" } }),
    );
  }) as typeof fetch;
  try {
    const handler = createAPIHandler({
      service: "test-service",
      requireAuth: false,
      routes: {
        GET: {
          handler: async (ctx) => {
            const { data, error } = await ctx.supabase.from("posts").select("id").limit(1);
            if (error) throw error;
            return ok({ rows: data, userId: ctx.userId }, ctx);
          },
        },
      },
    });
    const response = await handler(
      new Request("https://example.com/test", {
        headers: { authorization: "Bearer expired-user-token" },
      }),
    );
    assertEquals(response.status, 200);
    assertEquals(restAuthHeaders, ["Bearer test-anon-key"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

Deno.test("API Handler - POST with Zod validation", async () => {
  const schema = z.object({
    name: z.string().min(1),
    email: z.email(),
  });

  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      POST: {
        schema,
        handler: async (ctx) => {
          return created({
            id: "123",
            ...(ctx.body as Record<string, unknown>),
          }, ctx);
        },
      },
    },
  });

  const request = new Request("https://example.com/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "John", email: "john@example.com" }),
  });

  const response = await handler(request);
  assertEquals(response.status, 201);

  const body = await response.json();
  assertEquals(body.success, true);
  assertEquals(body.data.name, "John");
  assertEquals(body.data.email, "john@example.com");
});

Deno.test("API Handler - Validation error", async () => {
  const schema = z.object({
    email: z.email(),
  });

  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      POST: {
        schema,
        handler: async (ctx) => {
          return ok(ctx.body, ctx);
        },
      },
    },
  });

  const request = new Request("https://example.com/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: "invalid-email" }),
  });

  const response = await handler(request);
  assertEquals(response.status, 400);

  const body = await response.json();
  assertEquals(body.success, false);
  assertEquals(body.error.code, "VALIDATION_ERROR");
});

Deno.test("API Handler - Method not allowed", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        handler: async (ctx) => ok({ message: "OK" }, ctx),
      },
    },
  });

  const request = new Request("https://example.com/test", {
    method: "POST",
  });

  const response = await handler(request);
  assertEquals(response.status, 405);

  const body = await response.json();
  assertEquals(body.success, false);
  assertEquals(body.error.code, "METHOD_NOT_ALLOWED");
});

Deno.test("API Handler - CORS preflight", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        handler: async (ctx) => ok({ message: "OK" }, ctx),
      },
    },
  });

  const request = new Request("https://example.com/test", {
    method: "OPTIONS",
  });

  const response = await handler(request);
  assertEquals(response.status, 204);
  assertExists(response.headers.get("Access-Control-Allow-Origin"));
});

Deno.test("API Handler - Pagination helper", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        handler: async (ctx) => {
          const items = [{ id: 1 }, { id: 2 }, { id: 3 }];
          return paginated(items, ctx, {
            offset: 0,
            limit: 10,
            total: 100,
          });
        },
      },
    },
  });

  const request = new Request("https://example.com/test", {
    method: "GET",
  });

  const response = await handler(request);
  assertEquals(response.status, 200);

  const body = await response.json();
  assertEquals(body.success, true);
  assertEquals(body.data.length, 3);
  assertExists(body.pagination);
  assertEquals(body.pagination.hasMore, true);
  assertEquals(body.pagination.nextOffset, 10);
});

Deno.test("API Handler - Query parameter validation", async () => {
  const querySchema = z.object({
    page: z.string(),
    limit: z.string(),
  });

  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        querySchema,
        handler: async (ctx) => {
          return ok({
            page: Number(ctx.query.page),
            limit: Number(ctx.query.limit),
          }, ctx);
        },
      },
    },
  });

  const request = new Request("https://example.com/test?page=2&limit=20", {
    method: "GET",
  });

  const response = await handler(request);
  assertEquals(response.status, 200);

  const body = await response.json();
  assertEquals(body.data.page, 2);
  assertEquals(body.data.limit, 20);
});

Deno.test("API Handler - Path parameter extraction", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    pathPattern: "/products/:productId/reviews/:reviewId",
    routes: {
      GET: {
        handler: async (ctx) => {
          return ok({
            productId: ctx.params.productId,
            reviewId: ctx.params.reviewId,
          }, ctx);
        },
      },
    },
  });

  const request = new Request("https://example.com/products/123/reviews/456", {
    method: "GET",
  });

  const response = await handler(request);
  assertEquals(response.status, 200);

  const body = await response.json();
  assertEquals(body.data.productId, "123");
  assertEquals(body.data.reviewId, "456");
});

Deno.test("API Handler - HEAD mirrors GET metadata without a body", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        handler: async (ctx) =>
          ok({ message: "Hello World" }, ctx, {
            cache: { maxAge: 30, sMaxAge: 60, staleWhileRevalidate: 120 },
          }),
      },
    },
  });

  const getResponse = await handler(new Request("https://example.com/test"));
  const headResponse = await handler(
    new Request("https://example.com/test", { method: "HEAD" }),
  );

  assertEquals(headResponse.status, 200);
  assertEquals(await headResponse.text(), "");
  assertEquals(
    headResponse.headers.get("ETag"),
    getResponse.headers.get("ETag"),
  );
  assertEquals(
    headResponse.headers.get("Cache-Control"),
    "public, max-age=30, s-maxage=60, stale-while-revalidate=120",
  );
  assertEquals(
    headResponse.headers.get("Content-Type"),
    getResponse.headers.get("Content-Type"),
  );
});

Deno.test("API Handler - HEAD revalidates to 304", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        handler: async (ctx) => ok({ message: "Hello World" }, ctx),
      },
    },
  });

  const first = await handler(new Request("https://example.com/test"));
  const etag = first.headers.get("ETag");
  assertExists(etag);

  const response = await handler(
    new Request("https://example.com/test", {
      method: "HEAD",
      headers: { "If-None-Match": etag },
    }),
  );

  assertEquals(response.status, 304);
  assertEquals(await response.text(), "");
  assertEquals(response.headers.get("ETag"), etag);
});

Deno.test("API Handler - 405 advertises allowed methods", async () => {
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      GET: {
        handler: async (ctx) => ok({ message: "OK" }, ctx),
      },
    },
  });

  const response = await handler(
    new Request("https://example.com/test", { method: "POST" }),
  );

  assertEquals(response.status, 405);
  assertEquals(response.headers.get("Allow"), "GET, HEAD, OPTIONS");
});

Deno.test("API Handler - HEAD cannot reach a POST-only route", async () => {
  let calls = 0;
  const handler = createAPIHandler({
    service: "test-service",
    requireAuth: false,
    routes: {
      POST: {
        handler: async (ctx) => {
          calls++;
          return created({ id: "unexpected" }, ctx);
        },
      },
    },
  });

  const response = await handler(
    new Request("https://example.com/test", { method: "HEAD" }),
  );

  assertEquals(response.status, 405);
  assertEquals(response.headers.get("Allow"), "POST, OPTIONS");
  assertEquals(await response.text(), "");
  assertEquals(calls, 0);
});

Deno.test("API Handler - failed profile PUT records its request method", async () => {
  const originalFetch = globalThis.fetch;
  const originalServiceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  const runtime = globalThis as typeof globalThis & {
    EdgeRuntime?: { waitUntil: (task: Promise<unknown>) => void };
  };
  const originalRuntime = runtime.EdgeRuntime;
  const tasks: Promise<unknown>[] = [];
  runtime.EdgeRuntime = { waitUntil: (task) => tasks.push(task) };
  const metrics: Promise<unknown>[] = [];
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init);
    if (new URL(request.url).pathname.endsWith("/rpc/record_request")) {
      metrics.push(request.json());
    }
    return Promise.resolve(
      new Response("null", {
        headers: { "Content-Type": "application/json" },
      }),
    );
  }) as typeof fetch;

  try {
    const handler = createAPIHandler({
      service: "api-v1-profile",
      requireAuth: false,
      csrf: false,
      routes: {
        PUT: {
          handler: () => {
            throw new Error("profile update failed");
          },
        },
      },
    });

    const response = await handler(
      new Request("https://example.com/api-v1-profile", { method: "PUT" }),
    );
    assertEquals(response.status, 500);
    await Promise.all(tasks);
    assertEquals(metrics.length, 1);
    const metric = await metrics[0] as Record<string, unknown>;
    assertEquals(metric.p_endpoint, "api-v1-profile");
    assertEquals(metric.p_method, "PUT");
    assertEquals(metric.p_status_code, 500);
  } finally {
    runtime.EdgeRuntime = originalRuntime;
    globalThis.fetch = originalFetch;
    if (originalServiceKey === undefined) Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
    else Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", originalServiceKey);
  }
});
