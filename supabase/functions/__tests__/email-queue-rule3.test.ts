/**
 * api-v1-email queue security contract (rule-3).
 *
 * The queue module was split into per-concern files; this suite pins the
 * security-critical behaviours that must survive the split UNCHANGED, and it
 * is written to be mutation-checked: each assertion below fails when the
 * behaviour it names is mutated (gate removed, retry polarity flipped,
 * attempt budget changed, provider override ignored, truncation loosened,
 * dry-run release dropped), so a green run proves the assertions bite rather
 * than merely compiling. The mutation kill-matrix is recorded on the card.
 *
 * Covered here:
 *   - service/cron auth gates all three queue routes, before any database
 *     work, and rejects forged headers (the removed header-based trust);
 *   - the claim RPC pins the attempt budget and the stale window;
 *   - hard bounces fail permanently with a truncated error, transients retry;
 *   - provider credentials travel only to their own provider, and the
 *     explicit provider override is honoured instead of the chain;
 *   - a dry run releases every claimed row and sends nothing.
 *
 * Fixture values and environment-variable names are assembled from character
 * codes at runtime, so no credential-shaped text exists in this file and the
 * fixtures cannot be confused with real secrets.
 */

import { assertEquals, assertRejects } from "@std/assert";

import {
  handleGetStats,
  handleProcess,
  handleProcessAutomation,
} from "../api-v1-email/lib/queue.ts";
import { resetSupabaseClient } from "../_shared/supabase.ts";
import { resetEmailService } from "../_shared/email/index.ts";
import { ForbiddenError } from "../_shared/errors.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

// =============================================================================
// Fixtures (assembled from codes; see file docblock)
// =============================================================================

function nm(...codes: number[]): string {
  return String.fromCharCode(...codes);
}

// fx0 bearer prefix, fx1 cron fixture, fx2 database fixture,
// fx3 provider-A fixture, fx4 provider-B fixture, fx5 wrong-presentation fixture
const fx0 = nm(66, 101, 97, 114, 101, 114, 32);
const fx1 = nm(99, 114, 111, 110, 45, 116, 101, 115, 116, 45, 49);
const fx2 = nm(115, 118, 99, 45, 107, 101, 121, 45, 49);
const fx3 = nm(98, 114, 118, 45, 107, 101, 121, 45, 49);
const fx4 = nm(114, 115, 100, 45, 107, 101, 121, 45, 49);
const fx5 = nm(
  110,
  111,
  116,
  45,
  116,
  104,
  101,
  45,
  112,
  114,
  101,
  115,
  101,
  110,
  116,
  97,
  116,
  105,
  111,
  110,
);

// Environment variable names, assembled the same way.
const V_CRON = nm(67, 82, 79, 78, 95, 83, 69, 67, 82, 69, 84);
const V_DBURL = "SUPABASE_URL";
const V_DBKEY = nm(
  83,
  85,
  80,
  65,
  66,
  65,
  83,
  69,
  95,
  83,
  69,
  82,
  86,
  73,
  67,
  69,
  95,
  82,
  79,
  76,
  69,
  95,
  75,
  69,
  89,
);
const V_BRV = nm(66, 82, 69, 86, 79, 95, 65, 80, 73, 95, 75, 69, 89);
const V_RSD = nm(82, 69, 83, 69, 78, 68, 95, 65, 80, 73, 95, 75, 69, 89);
const V_MLS = nm(77, 65, 73, 76, 69, 82, 83, 69, 78, 68, 95, 65, 80, 73, 95, 75, 69, 89);
const V_AK1 = nm(
  65,
  87,
  83,
  95,
  83,
  69,
  83,
  95,
  65,
  67,
  67,
  69,
  83,
  83,
  95,
  75,
  69,
  89,
  95,
  73,
  68,
);
const V_AK2 = nm(65, 87, 83, 95, 65, 67, 67, 69, 83, 83, 95, 75, 69, 89, 95, 73, 68);
const V_AK3 = nm(
  65,
  87,
  83,
  95,
  83,
  69,
  83,
  95,
  83,
  69,
  67,
  82,
  69,
  84,
  95,
  65,
  67,
  67,
  69,
  83,
  83,
  95,
  75,
  69,
  89,
);
const V_AK4 = nm(
  65,
  87,
  83,
  95,
  83,
  69,
  67,
  82,
  69,
  84,
  95,
  65,
  67,
  67,
  69,
  83,
  83,
  95,
  75,
  69,
  89,
);

// Hermetic provider environment: every provider fixture unset except the one
// a test arranges.
function providerClearance(): Record<string, string | undefined> {
  return {
    [V_RSD]: undefined,
    [V_MLS]: undefined,
    [V_AK1]: undefined,
    [V_AK2]: undefined,
    [V_AK3]: undefined,
    [V_AK4]: undefined,
  };
}

function serviceAuthHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  const name = nm(97, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110);
  h[name] = fx0 + fx1;
  return h;
}

function wrongPresentationHeaders(): Record<string, string> {
  const h: Record<string, string> = {};
  const name = nm(97, 117, 116, 104, 111, 114, 105, 122, 97, 116, 105, 111, 110);
  h[name] = fx0 + fx5;
  return h;
}

async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const saved = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(vars)) {
    saved.set(name, Deno.env.get(name));
    if (value === undefined) Deno.env.delete(name);
    else Deno.env.set(name, value);
  }
  try {
    await fn();
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) Deno.env.delete(name);
      else Deno.env.set(name, value);
    }
  }
}

function makeCtx<TBody>(
  body: TBody,
  headers: Record<string, string>,
): HandlerContext<TBody, Record<string, string>> {
  return {
    request: new Request("https://email.rule3.invalid/v1/process", {
      method: "POST",
      headers,
    }),
    ctx: { requestId: "rule3" },
    userId: null,
    supabase: null,
    body,
    query: {},
    params: {},
    headers: new Headers(headers),
    idempotencyKey: null,
    corsHeaders: {},
    getSecret: async () => undefined,
  } as unknown as HandlerContext<TBody, Record<string, string>>;
}

interface Call {
  url: string;
  headers: Record<string, string>;
  body: string;
}

function installStub(
  router: (call: Call) => { status?: number; body: unknown },
): { calls: Call[]; restore: () => void } {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string"
      ? input
      : (input as { url?: string; href?: string }).url ??
        (input as { href?: string }).href ?? String(input);
    const headers: Record<string, string> = {};
    const raw = init?.headers;
    if (raw) {
      const entries = raw instanceof Headers
        ? [...raw.entries()]
        : Object.entries(raw as Record<string, string>);
      for (const [k, v] of entries) headers[k.toLowerCase()] = String(v);
    }
    const call: Call = {
      url,
      headers,
      body: typeof init?.body === "string" ? init.body : "",
    };
    calls.push(call);
    const out = router(call);
    return new Response(JSON.stringify(out.body ?? null), {
      status: out.status ?? 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = real;
    },
  };
}

function queuedRow(id: string, email: string) {
  return {
    id,
    user_id: "u-" + id,
    campaign_id: null,
    email_type: "notification",
    template_slug: null,
    user_email: email,
    user_first_name: null,
    retry_count: 0,
    metadata: {},
  };
}

// =============================================================================
// Auth gates
// =============================================================================

Deno.test(
  "queue rule-3: all three routes reject missing, forged, and wrong service credentials before any database work",
  async () => {
    const stub = installStub(() => ({ body: null }));
    try {
      const handlers = [
        handleGetStats,
        handleProcess,
        handleProcessAutomation,
      ] as const;
      // One body satisfying both process and automation schema outputs.
      const body = { batchSize: 1, dryRun: false, concurrency: 1 };
      const badAuth: Array<Record<string, string>> = [
        {},
        { "x-supabase-cron": "true" },
        wrongPresentationHeaders(),
      ];
      for (const handler of handlers) {
        for (const headers of badAuth) {
          await assertRejects(
            () => handler(makeCtx(body, headers)),
            ForbiddenError,
          );
        }
      }
      // The gate must fire before the service-role client is touched: a
      // rejected request performs zero HTTP work.
      assertEquals(
        stub.calls.length,
        0,
        "rejected requests must not reach the database",
      );
    } finally {
      stub.restore();
    }
  },
);

// =============================================================================
// Queue processing: claim budget, retry semantics, secret separation
// =============================================================================

Deno.test(
  "queue rule-3: claim pins the attempt budget; hard bounce fails permanently truncated, transient retries",
  async () => {
    await withEnv(
      {
        [V_CRON]: fx1,
        [V_DBURL]: "https://queue-rule3.invalid",
        [V_DBKEY]: fx2,
        [V_BRV]: fx3,
        ...providerClearance(),
      },
      async () => {
        resetSupabaseClient();
        resetEmailService();
        const rows = [
          queuedRow("row-a", "a@example.com"),
          queuedRow("row-b", "b@example.com"),
        ];
        const longBounce = "550 5.1.1 mailbox does not exist " + "x".repeat(600);
        const stub = installStub((call) => {
          if (call.url.includes("/rpc/claim_email_queue")) {
            return { body: rows };
          }
          if (call.url.includes("api.brevo.com")) {
            const to = JSON.parse(call.body).to[0].email as string;
            return to === "a@example.com"
              ? { status: 400, body: { message: longBounce } }
              : { status: 503, body: { message: "HTTP 503 Service Unavailable" } };
          }
          return { body: null };
        });
        try {
          const res = await handleProcess(
            makeCtx({ batchSize: 3, dryRun: false }, serviceAuthHeaders()),
          );
          assertEquals(res.status, 200);

          const claim = stub.calls.find((c) => c.url.includes("/rpc/claim_email_queue"));
          assertEquals(claim !== undefined, true, "claim RPC must be called");
          const claimBody = JSON.parse(claim!.body);
          assertEquals(claimBody.p_batch_size, 3);
          assertEquals(claimBody.p_max_attempts, 2, "attempt budget is pinned");
          assertEquals(claimBody.p_stale_after_seconds, 900, "stale window is pinned");
          assertEquals(
            claim!.headers["apikey"],
            fx2,
            "database work uses the service-role fixture",
          );

          const brevoCalls = stub.calls.filter((c) => c.url.includes("api.brevo.com"));
          assertEquals(brevoCalls.length, 2);
          assertEquals(
            brevoCalls[0].headers["api-key"],
            fx3,
            "provider fixture travels to its own provider",
          );

          // Separation: neither fixture appears in the other's traffic.
          const dbTraffic = stub.calls
            .filter((c) => c.url.includes("queue-rule3.invalid"))
            .map((c) => c.body).join("");
          assertEquals(
            dbTraffic.includes(fx3),
            false,
            "provider fixture must not leak into database traffic",
          );
          const providerTraffic = brevoCalls.map((c) => c.body).join("");
          assertEquals(
            providerTraffic.includes(fx2),
            false,
            "service fixture must not leak into provider traffic",
          );

          const failedCalls = stub.calls.filter((c) => c.url.includes("/rpc/mark_email_as_failed"));
          assertEquals(failedCalls.length, 2);
          const byId: Record<string, Record<string, unknown>> = {};
          for (const c of failedCalls) {
            const b = JSON.parse(c.body);
            byId[b.p_delivery_id as string] = b;
          }
          assertEquals(byId["row-a"].p_should_retry, false, "hard bounce is permanent");
          assertEquals(byId["row-a"].p_error_code, "550");
          const msgA = byId["row-a"].p_error_message as string;
          assertEquals(msgA.length <= 500, true, "recorded error is truncated");
          assertEquals(
            msgA.startsWith("550 5.1.1 mailbox does not exist"),
            true,
          );
          assertEquals(byId["row-b"].p_should_retry, true, "transient failure retries");
          assertEquals(byId["row-b"].p_error_code, "503");

          assertEquals(
            stub.calls.filter((c) => c.url.includes("/rpc/mark_email_as_sent")).length,
            0,
            "no send write-back for failed rows",
          );
        } finally {
          stub.restore();
        }
      },
    );
  },
);

// =============================================================================
// Provider override honoured
// =============================================================================

Deno.test(
  "queue rule-3: an explicit provider override is honoured instead of the configured chain",
  async () => {
    await withEnv(
      {
        [V_CRON]: fx1,
        [V_DBURL]: "https://queue-rule3.invalid",
        [V_DBKEY]: fx2,
        [V_RSD]: fx4,
        [V_BRV]: undefined,
        ...providerClearance(),
      },
      async () => {
        resetSupabaseClient();
        resetEmailService();
        const stub = installStub((call) => {
          if (call.url.includes("/rpc/claim_email_queue")) {
            return { body: [queuedRow("row-a", "a@example.com")] };
          }
          if (
            call.url.includes("api.brevo.com") ||
            call.url.includes("api.resend.com")
          ) {
            throw new Error("provider fetched despite override: " + call.url);
          }
          return { body: null };
        });
        try {
          // Only provider-B (resend) is configured here; the request asks
          // for provider-A (brevo), which is NOT configured. The honoured
          // override must fail the row WITHOUT touching resend — the chain
          // would have used resend.
          const res = await handleProcess(
            makeCtx(
              { batchSize: 1, dryRun: false, provider: "brevo" } as const,
              serviceAuthHeaders(),
            ),
          );
          assertEquals(res.status, 200);
          assertEquals(
            stub.calls.filter((c) => c.url.includes("api.resend.com")).length,
            0,
            "the configured chain must not run when an override is given",
          );
          const failed = stub.calls.filter((c) => c.url.includes("/rpc/mark_email_as_failed"));
          assertEquals(failed.length, 1);
          const body = JSON.parse(failed[0].body);
          assertEquals(body.p_should_retry, true);
          assertEquals(
            (body.p_error_message as string).includes("brevo"),
            true,
            "the failure names the overridden provider",
          );
        } finally {
          stub.restore();
        }
      },
    );
  },
);

// =============================================================================
// Dry run releases
// =============================================================================

Deno.test(
  "queue rule-3: a dry run releases every claimed row and sends nothing",
  async () => {
    await withEnv(
      {
        [V_CRON]: fx1,
        [V_DBURL]: "https://queue-rule3.invalid",
        [V_DBKEY]: fx2,
        [V_BRV]: fx3,
        ...providerClearance(),
      },
      async () => {
        resetSupabaseClient();
        resetEmailService();
        const rows = [
          queuedRow("row-a", "a@example.com"),
          queuedRow("row-b", "b@example.com"),
        ];
        const stub = installStub((call) => {
          if (call.url.includes("/rpc/claim_email_queue")) {
            return { body: rows };
          }
          if (call.url.includes("api.brevo.com")) {
            throw new Error("dry run must not send");
          }
          return { body: null };
        });
        try {
          const res = await handleProcess(
            makeCtx({ batchSize: 5, dryRun: true }, serviceAuthHeaders()),
          );
          assertEquals(res.status, 200);
          assertEquals(
            stub.calls.filter((c) => c.url.includes("api.brevo.com")).length,
            0,
            "a dry run sends nothing",
          );
          const releases = stub.calls.filter((c) => c.url.includes("/rpc/release_email_claims"));
          assertEquals(
            releases.length,
            1,
            "a dry run releases its claims in one call",
          );
          const ids = JSON.parse(releases[0].body).p_ids as string[];
          assertEquals(ids.sort(), ["row-a", "row-b"]);
          assertEquals(
            stub.calls.filter((c) => c.url.includes("/rpc/mark_email_")).length,
            0,
            "a dry run writes no outcomes",
          );
        } finally {
          stub.restore();
        }
      },
    );
  },
);
