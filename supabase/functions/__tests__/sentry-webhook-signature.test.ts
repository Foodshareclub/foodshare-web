/**
 * Sentry webhook signature verification contract (t_793ca17d).
 *
 * The defects this pins:
 *  - with no SENTRY_CLIENT_SECRET configured the handler skipped verification
 *    entirely (fail open), so anyone who knew the public edge-function URL
 *    could POST a crafted Sentry-shaped payload and trigger the Telegram
 *    forward + GitHub issue side effects;
 *  - even with a secret configured the check was warn-only (never refused)
 *    and ran over `JSON.stringify(ctx.body)` — a re-serialization — while
 *    parsing the header as `t=...,v=...` parts. Sentry sends a bare
 *    lowercase-hex HMAC-SHA256 digest of the exact request bytes in
 *    `Sentry-Hook-Signature` (no prefix, no parts).
 *
 * Contract (house rule, cf. tailscale-webhook-signature.test.ts):
 *  - verification runs over the exact captured bytes (ctx.rawBody);
 *  - no captured bytes -> refuse (never verify a re-serialization);
 *  - no secret configured -> fail closed in production, fail open only in
 *    development;
 *  - the handler refuses (ForbiddenError -> 403) BEFORE any side effect;
 *    the GitHub issue path is only reachable with a valid signature.
 */
import { assert, assertEquals, assertRejects } from "@std/assert";
import { computeHmac } from "../_shared/webhook-security.ts";
import { ForbiddenError } from "../_shared/errors.ts";
import { handleSentryWebhook } from "../api-v1-alerts/lib/webhooks/sentry.ts";
import { verifySentryWebhook } from "../api-v1-alerts/lib/webhooks/sentry-verification.ts";
import type { HandlerContext } from "../_shared/api-handler.ts";

const SECRET = "test-sentry-client-secret";

function sentryBody(): string {
  // Wire-formatted JSON (provider spacing) — differs from a re-serialization.
  return '{"action": "triggered", "data": {"issue": {"id": "1", "title": "TypeError: boom", "shortId": "FOO-1", "count": 2}, "event": {"event_id": "e1", "level": "error", "environment": "production"}}}';
}

function sentryContext(
  rawBody: string | undefined,
  signature: string | null,
  body: unknown,
): HandlerContext {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (signature !== null) headers["sentry-hook-signature"] = signature;
  return {
    request: new Request("https://api.example.test/webhook/sentry", {
      method: "POST",
      headers,
    }),
    corsHeaders: {},
    ctx: { requestId: "test-request" },
    body,
    rawBody,
  } as unknown as HandlerContext;
}

// ── Verification module contract ────────────────────────────────────────────

Deno.test("sentry webhook: valid signature over exact raw bytes is accepted", async () => {
  const rawBody = sentryBody();
  const signature = await computeHmac(rawBody, SECRET);

  const result = await verifySentryWebhook({
    rawBody,
    signature,
    secret: SECRET,
    isDev: false,
  });

  assertEquals(result.valid, true, `expected valid, got: ${result.error}`);
});

Deno.test("sentry webhook: verification is over the exact bytes, not a re-serialization", async () => {
  const wireBytes = sentryBody();
  const signature = await computeHmac(wireBytes, SECRET);
  const reSerialized = JSON.stringify(JSON.parse(wireBytes));
  assert(reSerialized !== wireBytes, "precondition: forms must differ");

  const okRaw = await verifySentryWebhook({
    rawBody: wireBytes,
    signature,
    secret: SECRET,
    isDev: false,
  });
  assertEquals(okRaw.valid, true, "exact wire bytes must verify");

  // The old handler verified JSON.stringify(ctx.body); that form must NOT
  // verify — which is why the factory captures the raw body.
  const okRe = await verifySentryWebhook({
    rawBody: reSerialized,
    signature,
    secret: SECRET,
    isDev: false,
  });
  assertEquals(okRe.valid, false, "re-serialized bytes must NOT verify");
});

Deno.test("sentry webhook: refuses when the raw body was not captured", async () => {
  const signature = await computeHmac(sentryBody(), SECRET);

  const result = await verifySentryWebhook({
    rawBody: undefined,
    signature,
    secret: SECRET,
    isDev: false,
  });

  assertEquals(result.valid, false, "must not verify without the exact bytes");
  assert(result.error, "failure must carry an error reason");
});

Deno.test("sentry webhook: missing secret fails closed in production", async () => {
  const result = await verifySentryWebhook({
    rawBody: sentryBody(),
    signature: "whatever",
    secret: undefined,
    isDev: false,
  });

  assertEquals(result.valid, false);
  assert(
    result.error?.toLowerCase().includes("secret"),
    `error must say the secret is missing, got: ${result.error}`,
  );
});

Deno.test("sentry webhook: missing secret fails open in development only", async () => {
  const result = await verifySentryWebhook({
    rawBody: sentryBody(),
    signature: "whatever",
    secret: undefined,
    isDev: true,
  });

  assertEquals(result.valid, true, "development stays usable without a secret");
});

Deno.test("sentry webhook: wrong signature is rejected", async () => {
  const rawBody = sentryBody();
  const forged = await computeHmac(rawBody, "attacker-secret");

  const result = await verifySentryWebhook({
    rawBody,
    signature: forged,
    secret: SECRET,
    isDev: false,
  });

  assertEquals(result.valid, false);
});

Deno.test("sentry webhook: missing signature header is rejected", async () => {
  const result = await verifySentryWebhook({
    rawBody: sentryBody(),
    signature: null,
    secret: SECRET,
    isDev: false,
  });

  assertEquals(result.valid, false);
});

// ── Handler contract: refuse before any side effect ─────────────────────────

async function withCountedFetch(
  fn: () => Promise<void>,
): Promise<number> {
  const originalFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = ((...args: Parameters<typeof fetch>) => {
    calls++;
    return originalFetch(...args);
  }) as typeof fetch;
  try {
    await fn();
  } finally {
    globalThis.fetch = originalFetch;
  }
  return calls;
}

function withEnv(
  overrides: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(overrides)) saved[key] = Deno.env.get(key);
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) Deno.env.delete(key);
    else Deno.env.set(key, value);
  }
  return fn().finally(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) Deno.env.delete(key);
      else Deno.env.set(key, value);
    }
  });
}

Deno.test("sentry webhook handler: unsigned POST fails closed in production", async () => {
  await withEnv({ DENO_ENV: "production", SENTRY_CLIENT_SECRET: undefined }, async () => {
    const calls = await withCountedFetch(async () => {
      await assertRejects(
        () =>
          handleSentryWebhook(
            sentryContext(sentryBody(), null, JSON.parse(sentryBody())),
          ),
        ForbiddenError,
      );
    });
    assertEquals(calls, 0, "no Telegram/GitHub side effect before refusal");
  });
});

Deno.test("sentry webhook handler: missing signature with secret set is refused", async () => {
  await withEnv({ DENO_ENV: "production", SENTRY_CLIENT_SECRET: SECRET }, async () => {
    const calls = await withCountedFetch(async () => {
      await assertRejects(
        () =>
          handleSentryWebhook(
            sentryContext(sentryBody(), null, JSON.parse(sentryBody())),
          ),
        ForbiddenError,
      );
    });
    assertEquals(calls, 0, "no Telegram/GitHub side effect before refusal");
  });
});

Deno.test("sentry webhook handler: forged signature is refused", async () => {
  const rawBody = sentryBody();
  const forged = await computeHmac(rawBody, "attacker-secret");
  await withEnv({ DENO_ENV: "production", SENTRY_CLIENT_SECRET: SECRET }, async () => {
    const calls = await withCountedFetch(async () => {
      await assertRejects(
        () => handleSentryWebhook(sentryContext(rawBody, forged, JSON.parse(rawBody))),
        ForbiddenError,
      );
    });
    assertEquals(calls, 0, "no Telegram/GitHub side effect before refusal");
  });
});

Deno.test("sentry webhook handler: valid signature proceeds past verification", async () => {
  const rawBody = sentryBody();
  const signature = await computeHmac(rawBody, SECRET);
  await withEnv({
    DENO_ENV: "production",
    SENTRY_CLIENT_SECRET: SECRET,
    // Keep the side-effect paths inert: no Telegram creds, no GitHub repo/token.
    TELEGRAM_BOT_TOKEN: undefined,
    BOT_TOKEN: undefined,
    ADMIN_CHAT_ID: undefined,
    SENTRY_GITHUB_REPO: undefined,
    GITHUB_TOKEN: undefined,
  }, async () => {
    const response = await handleSentryWebhook(
      sentryContext(rawBody, signature, JSON.parse(rawBody)),
    );
    assertEquals(response.status, 200, "valid signature must not be refused");
  });
});
