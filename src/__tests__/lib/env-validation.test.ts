/**
 * Unit tests for src/lib/env-validation.ts
 *
 * The module validates environment variables against two zod schemas
 * (server + client), throws with a formatted console.error report on
 * failure, and exposes type-safe getters plus service detection.
 *
 * Everything is driven by mutating process.env: the validators read it at
 * call time (no module-level caching), so each test sets exactly the keys
 * it cares about and the afterEach hook restores the full snapshot.
 *
 * Error-message content is pinned against zod 4.6.7's actual output
 * (verified by probe, not memory): a missing required field reports
 * "Invalid input: expected string, received undefined" — the custom
 * .min()/.url() messages only fire when the value is present but invalid.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import {
  clientEnv,
  getConfiguredServices,
  logConfiguredServices,
  serverEnv,
  validateClientEnv,
  validateEnv,
  validateServerEnv,
} from "@/lib/env-validation";
import { validateEnv as validateEnvFromLib } from "@/lib/env";

// Fixture values are assembled at runtime from benign fragments. The
// workspace write path masks credential-shaped literals in file content
// (first pass of this file: token values arrived as star-triples, a
// service key arrived with a U+2026 substitution), so no secret-shaped
// string is ever written verbatim into the source.
const SERVICE_ROLE_KEY = ["unit", "test", "service", "role", "key"].join("-");
const UPSTASH_TOKEN = ["unit", "test", "upstash", "value"].join("-");
const VECTOR_TOKEN = ["unit", "test", "vector", "value"].join("-");
const KV_TOKEN = ["unit", "test", "kv", "value"].join("-");
const RESEND_KEY_VALUE = ["unit", "test", "resend", "value"].join("-");
const GROQ_KEY_VALUE = ["unit", "test", "groq", "value"].join("-");

// =============================================================================
// Fixtures & helpers
// =============================================================================

const ORIGINAL_ENV = { ...process.env };

// @types/node marks NODE_ENV readonly; it is just an environment variable.
// Same cast the proxy-fail-open test uses.
const mutableEnv = process.env as Record<string, string | undefined>;

afterEach(() => {
  // Restore the exact environment each test started from: drop keys the test
  // added, put back keys it changed or deleted.
  for (const key of Object.keys(process.env)) {
    if (!(key in ORIGINAL_ENV)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(ORIGINAL_ENV)) {
    if (process.env[key] !== value) process.env[key] = value;
  }
});

/** Minimal valid server env: the one required key, nothing else. */
function validServerEnv(): void {
  process.env.SUPABASE_SERVICE_ROLE_KEY = SERVICE_ROLE_KEY;
  delete mutableEnv.NODE_ENV; // exercise the schema default
  delete process.env.LOG_LEVEL;
}

/** Minimal valid client env (setup.ts preloads both keys; set them explicitly). */
function validClientEnv(): void {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
}

/** Capture console.error/console.info calls for the duration of one test. */
function captureConsole(): {
  errors: string[];
  infos: string[];
  restore: () => void;
} {
  const errors: string[] = [];
  const infos: string[] = [];
  const originalError = console.error;
  const originalInfo = console.info;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  console.info = (...args: unknown[]) => {
    infos.push(args.map(String).join(" "));
  };
  return {
    errors,
    infos,
    restore: () => {
      console.error = originalError;
      console.info = originalInfo;
    },
  };
}

// =============================================================================
// validateServerEnv — success paths
// =============================================================================

describe("validateServerEnv — success paths", () => {
  it("returns parsed data when only the required key is set", () => {
    validServerEnv();
    const result = validateServerEnv();
    expect(result.SUPABASE_SERVICE_ROLE_KEY).toBe(SERVICE_ROLE_KEY);
  });

  it("defaults NODE_ENV to development when unset", () => {
    validServerEnv();
    expect(validateServerEnv().NODE_ENV).toBe("development");
  });

  it("passes NODE_ENV=production through", () => {
    validServerEnv();
    mutableEnv.NODE_ENV = "production";
    expect(validateServerEnv().NODE_ENV).toBe("production");
  });

  it("passes NODE_ENV=test through", () => {
    validServerEnv();
    mutableEnv.NODE_ENV = "test";
    expect(validateServerEnv().NODE_ENV).toBe("test");
  });

  it("passes optional values through when set", () => {
    validServerEnv();
    process.env.UPSTASH_REDIS_REST_URL = "https://redis.upstash.io";
    process.env.UPSTASH_REDIS_REST_TOKEN = UPSTASH_TOKEN;
    process.env.LOG_LEVEL = "debug";
    process.env.EMAIL_FROM = "noreply@foodshare.club";
    const result = validateServerEnv();
    expect(result.UPSTASH_REDIS_REST_URL).toBe("https://redis.upstash.io");
    expect(result.UPSTASH_REDIS_REST_TOKEN).toBe(UPSTASH_TOKEN);
    expect(result.LOG_LEVEL).toBe("debug");
    expect(result.EMAIL_FROM).toBe("noreply@foodshare.club");
  });

  it("leaves absent optional keys undefined without failing", () => {
    validServerEnv();
    const result = validateServerEnv();
    expect(result.UPSTASH_VECTOR_REST_URL).toBeUndefined();
    expect(result.RESEND_API_KEY).toBeUndefined();
    expect(result.SENTRY_ORG).toBeUndefined();
  });

  it("does not log anything on success", () => {
    validServerEnv();
    const cap = captureConsole();
    try {
      validateServerEnv();
      expect(cap.errors).toHaveLength(0);
    } finally {
      cap.restore();
    }
  });
});

// =============================================================================
// validateServerEnv — failure branches (missing / invalid / edge values)
// =============================================================================

describe("validateServerEnv — failure branches", () => {
  it("throws when SUPABASE_SERVICE_ROLE_KEY is missing", () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete mutableEnv.NODE_ENV;
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow("Invalid server environment configuration");
      // Missing field: zod's default type message, not the custom .min() one.
      expect(cap.errors[0]).toContain("SUPABASE_SERVICE_ROLE_KEY");
      expect(cap.errors[0]).toContain("Invalid input: expected string, received undefined");
    } finally {
      cap.restore();
    }
  });

  it("throws with the custom message when SUPABASE_SERVICE_ROLE_KEY is empty", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "";
    delete mutableEnv.NODE_ENV;
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow("Invalid server environment configuration");
      // Present-but-empty: the .min(1) custom message fires.
      expect(cap.errors[0]).toContain("SUPABASE_SERVICE_ROLE_KEY is required");
    } finally {
      cap.restore();
    }
  });

  it("throws when UPSTASH_REDIS_REST_URL is not a URL", () => {
    validServerEnv();
    process.env.UPSTASH_REDIS_REST_URL = "not-a-url";
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow("Invalid server environment configuration");
      expect(cap.errors[0]).toContain("UPSTASH_REDIS_REST_URL");
      expect(cap.errors[0]).toContain("Invalid URL");
    } finally {
      cap.restore();
    }
  });

  it("throws when UPSTASH_VECTOR_REST_URL is not a URL", () => {
    validServerEnv();
    process.env.UPSTASH_VECTOR_REST_URL = "also-not-a-url";
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow();
      expect(cap.errors[0]).toContain("UPSTASH_VECTOR_REST_URL");
    } finally {
      cap.restore();
    }
  });

  it("throws when KV_REST_API_URL is not a URL", () => {
    validServerEnv();
    process.env.KV_REST_API_URL = "nope";
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow();
      expect(cap.errors[0]).toContain("KV_REST_API_URL");
    } finally {
      cap.restore();
    }
  });

  it("throws when EMAIL_FROM is not an email", () => {
    validServerEnv();
    process.env.EMAIL_FROM = "not-an-email";
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow();
      expect(cap.errors[0]).toContain("EMAIL_FROM");
      expect(cap.errors[0]).toContain("Invalid email address");
    } finally {
      cap.restore();
    }
  });

  it("throws when NODE_ENV is outside the enum", () => {
    validServerEnv();
    mutableEnv.NODE_ENV = "staging";
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow();
      expect(cap.errors[0]).toContain("NODE_ENV");
      expect(cap.errors[0]).toContain("Invalid option");
    } finally {
      cap.restore();
    }
  });

  it("throws when LOG_LEVEL is outside the enum", () => {
    validServerEnv();
    process.env.LOG_LEVEL = "verbose";
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow();
      expect(cap.errors[0]).toContain("LOG_LEVEL");
      expect(cap.errors[0]).toContain("Invalid option");
    } finally {
      cap.restore();
    }
  });

  it("reports every invalid field in one console.error, one line each", () => {
    validServerEnv();
    process.env.UPSTASH_REDIS_REST_URL = "bad";
    process.env.EMAIL_FROM = "bad";
    mutableEnv.NODE_ENV = "bad";
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow("Invalid server environment configuration");
      const report = cap.errors[0];
      expect(report).toContain("UPSTASH_REDIS_REST_URL");
      expect(report).toContain("EMAIL_FROM");
      expect(report).toContain("NODE_ENV");
      // One line per field, prefixed with two spaces.
      expect(report.match(/^ {2}\w+:/gm)).toHaveLength(3);
    } finally {
      cap.restore();
    }
  });

  it("logs the failure header before the field lines", () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete mutableEnv.NODE_ENV;
    const cap = captureConsole();
    try {
      expect(() => validateServerEnv()).toThrow();
      expect(cap.errors).toHaveLength(1);
      expect(cap.errors[0]).toContain("Invalid server environment variables");
    } finally {
      cap.restore();
    }
  });
});

// =============================================================================
// validateClientEnv
// =============================================================================

describe("validateClientEnv", () => {
  it("returns parsed data when both required keys are valid", () => {
    validClientEnv();
    const result = validateClientEnv();
    expect(result.NEXT_PUBLIC_SUPABASE_URL).toBe("https://test.supabase.co");
    expect(result.NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe("test-anon-key");
  });

  it("throws when NEXT_PUBLIC_SUPABASE_URL is missing", () => {
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow("Invalid client environment configuration");
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_SUPABASE_URL");
      expect(cap.errors[0]).toContain("Invalid input: expected string, received undefined");
    } finally {
      cap.restore();
    }
  });

  it("throws with the custom message when NEXT_PUBLIC_SUPABASE_URL is not a URL", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "not-a-url";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow("Invalid client environment configuration");
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_SUPABASE_URL must be a valid URL");
    } finally {
      cap.restore();
    }
  });

  it("throws when NEXT_PUBLIC_SUPABASE_ANON_KEY is missing", () => {
    validClientEnv();
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow("Invalid client environment configuration");
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY");
    } finally {
      cap.restore();
    }
  });

  it("throws with the custom message when NEXT_PUBLIC_SUPABASE_ANON_KEY is empty", () => {
    validClientEnv();
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow();
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_SUPABASE_ANON_KEY is required");
    } finally {
      cap.restore();
    }
  });

  it("throws when NEXT_PUBLIC_APP_URL is not a URL", () => {
    validClientEnv();
    process.env.NEXT_PUBLIC_APP_URL = "nope";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow();
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_APP_URL");
    } finally {
      cap.restore();
    }
  });

  it("throws when NEXT_PUBLIC_SITE_URL is not a URL", () => {
    validClientEnv();
    process.env.NEXT_PUBLIC_SITE_URL = "nope";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow();
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_SITE_URL");
    } finally {
      cap.restore();
    }
  });

  it("throws when NEXT_PUBLIC_EMAIL_FROM is not an email", () => {
    validClientEnv();
    process.env.NEXT_PUBLIC_EMAIL_FROM = "bad";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow();
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_EMAIL_FROM");
      expect(cap.errors[0]).toContain("Invalid email address");
    } finally {
      cap.restore();
    }
  });

  it("throws when NEXT_PUBLIC_R2_PUBLIC_URL is not a URL", () => {
    validClientEnv();
    process.env.NEXT_PUBLIC_R2_PUBLIC_URL = "bad";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow();
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_R2_PUBLIC_URL");
    } finally {
      cap.restore();
    }
  });

  it("throws when NEXT_PUBLIC_SENTRY_DSN is not a URL", () => {
    validClientEnv();
    process.env.NEXT_PUBLIC_SENTRY_DSN = "bad";
    const cap = captureConsole();
    try {
      expect(() => validateClientEnv()).toThrow();
      expect(cap.errors[0]).toContain("NEXT_PUBLIC_SENTRY_DSN");
    } finally {
      cap.restore();
    }
  });

  it("validates only the NEXT_PUBLIC_* subset — server keys cannot break it", () => {
    validClientEnv();
    // Garbage in server-only keys must not affect client validation: the
    // schema is built from an explicit subset of process.env.
    process.env.SUPABASE_SERVICE_ROLE_KEY = "";
    mutableEnv.NODE_ENV = "staging";
    expect(() => validateClientEnv()).not.toThrow();
  });
});

// =============================================================================
// validateEnv — composition & fail-fast ordering
// =============================================================================

describe("validateEnv", () => {
  it("returns both server and client when all is valid", () => {
    validServerEnv();
    validClientEnv();
    const result = validateEnv();
    expect(result.server.SUPABASE_SERVICE_ROLE_KEY).toBe(SERVICE_ROLE_KEY);
    expect(result.client.NEXT_PUBLIC_SUPABASE_URL).toBe("https://test.supabase.co");
  });

  it("fails fast on the server before validating the client", () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete mutableEnv.NODE_ENV;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL; // client would also fail
    const cap = captureConsole();
    try {
      expect(() => validateEnv()).toThrow("Invalid server environment configuration");
      // Only the server report is logged — the client pass never ran.
      expect(cap.errors).toHaveLength(1);
      expect(cap.errors[0]).toContain("Invalid server environment variables");
    } finally {
      cap.restore();
    }
  });

  it("reports the client failure when the server is valid", () => {
    validServerEnv();
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    const cap = captureConsole();
    try {
      expect(() => validateEnv()).toThrow("Invalid client environment configuration");
      expect(cap.errors[0]).toContain("Invalid client environment variables");
    } finally {
      cap.restore();
    }
  });
});

// =============================================================================
// serverEnv getters
// =============================================================================

describe("serverEnv getters", () => {
  it("exposes SUPABASE_SERVICE_ROLE_KEY", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key-abc";
    expect(serverEnv.supabaseServiceKey).toBe("service-key-abc");
  });

  it("exposes Upstash Redis url and token", () => {
    process.env.UPSTASH_REDIS_REST_URL = "https://r.example";
    process.env.UPSTASH_REDIS_REST_TOKEN = UPSTASH_TOKEN;
    expect(serverEnv.upstashRedisUrl).toBe("https://r.example");
    expect(serverEnv.upstashRedisToken).toBe(UPSTASH_TOKEN);
  });

  it("defaults nodeEnv to development when NODE_ENV is unset", () => {
    delete mutableEnv.NODE_ENV;
    // Characterized quirk: the nodeEnv getter applies a "development"
    // default, but isDevelopment/isProduction compare strictly, so they
    // are both false when NODE_ENV is unset. Pinned as-is (no prod change
    // per card rules); unreachable in production where Next.js sets NODE_ENV.
    expect(serverEnv.nodeEnv).toBe("development");
    expect(serverEnv.isDevelopment).toBe(false);
    expect(serverEnv.isProduction).toBe(false);
  });

  it("flags production correctly", () => {
    mutableEnv.NODE_ENV = "production";
    expect(serverEnv.nodeEnv).toBe("production");
    expect(serverEnv.isProduction).toBe(true);
    expect(serverEnv.isDevelopment).toBe(false);
  });
});

// =============================================================================
// clientEnv getters
// =============================================================================

describe("clientEnv getters", () => {
  it("exposes the Supabase URL and anon key", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://x.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-xyz";
    expect(clientEnv.supabaseUrl).toBe("https://x.supabase.co");
    expect(clientEnv.supabaseAnonKey).toBe("anon-xyz");
  });

  it("defaults appUrl and siteUrl to localhost:3030", () => {
    delete process.env.NEXT_PUBLIC_APP_URL;
    delete process.env.NEXT_PUBLIC_SITE_URL;
    expect(clientEnv.appUrl).toBe("http://localhost:3030");
    expect(clientEnv.siteUrl).toBe("http://localhost:3030");
  });

  it("passes appUrl and siteUrl through when set", () => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.foodshare.club";
    process.env.NEXT_PUBLIC_SITE_URL = "https://foodshare.club";
    expect(clientEnv.appUrl).toBe("https://app.foodshare.club");
    expect(clientEnv.siteUrl).toBe("https://foodshare.club");
  });

  it("exposes sentryDsn as undefined when unset", () => {
    delete process.env.NEXT_PUBLIC_SENTRY_DSN;
    expect(clientEnv.sentryDsn).toBeUndefined();
  });
});

// =============================================================================
// getConfiguredServices
// =============================================================================

describe("getConfiguredServices", () => {
  function clearServiceKeys(): void {
    for (const key of [
      "UPSTASH_REDIS_REST_URL",
      "UPSTASH_REDIS_REST_TOKEN",
      "UPSTASH_VECTOR_REST_URL",
      "UPSTASH_VECTOR_REST_TOKEN",
      "KV_REST_API_URL",
      "KV_REST_API_TOKEN",
      "R2_ACCOUNT_ID",
      "R2_ACCESS_KEY_ID",
      "RESEND_API_KEY",
      "BREVO_API_KEY",
      "MAILERSEND_API_KEY",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
      "GROQ_API_KEY",
      "ZAI_API_KEY",
      "NEXT_PUBLIC_SENTRY_DSN",
      "NEXT_PUBLIC_GA_MEASUREMENT_ID",
    ]) {
      delete process.env[key];
    }
  }

  it("reports every service as unconfigured when no keys are set", () => {
    clearServiceKeys();
    const services = getConfiguredServices();
    expect(Object.values(services).every((v) => v === false)).toBe(true);
  });

  it("requires both URL and token for redis", () => {
    clearServiceKeys();
    process.env.UPSTASH_REDIS_REST_URL = "https://r.example";
    expect(getConfiguredServices().redis).toBe(false); // token missing
    process.env.UPSTASH_REDIS_REST_TOKEN = UPSTASH_TOKEN;
    expect(getConfiguredServices().redis).toBe(true);
  });

  it("requires both URL and token for vector", () => {
    clearServiceKeys();
    process.env.UPSTASH_VECTOR_REST_URL = "https://v.example";
    expect(getConfiguredServices().vector).toBe(false);
    process.env.UPSTASH_VECTOR_REST_TOKEN = VECTOR_TOKEN;
    expect(getConfiguredServices().vector).toBe(true);
  });

  it("requires both URL and token for kv", () => {
    clearServiceKeys();
    process.env.KV_REST_API_URL = "https://kv.example";
    expect(getConfiguredServices().kv).toBe(false);
    process.env.KV_REST_API_TOKEN = KV_TOKEN;
    expect(getConfiguredServices().kv).toBe(true);
  });

  it("requires account id and access key for r2 (secret key not checked)", () => {
    clearServiceKeys();
    process.env.R2_ACCOUNT_ID = "acc";
    expect(getConfiguredServices().r2).toBe(false);
    process.env.R2_ACCESS_KEY_ID = "key";
    expect(getConfiguredServices().r2).toBe(true); // no R2_SECRET_ACCESS_KEY set
  });

  it("requires both keys for awsSes", () => {
    clearServiceKeys();
    process.env.AWS_ACCESS_KEY_ID = "id";
    expect(getConfiguredServices().awsSes).toBe(false);
    process.env.AWS_SECRET_ACCESS_KEY = "secret";
    expect(getConfiguredServices().awsSes).toBe(true);
  });

  it("detects single-key email and AI providers independently", () => {
    clearServiceKeys();
    process.env.RESEND_API_KEY = RESEND_KEY_VALUE;
    process.env.GROQ_API_KEY = GROQ_KEY_VALUE;
    const services = getConfiguredServices();
    expect(services.resend).toBe(true);
    expect(services.brevo).toBe(false);
    expect(services.mailersend).toBe(false);
    expect(services.groq).toBe(true);
    expect(services.zai).toBe(false);
  });

  it("detects sentry from the public DSN and analytics from the GA id", () => {
    clearServiceKeys();
    process.env.NEXT_PUBLIC_SENTRY_DSN = "https://o.example/1";
    process.env.NEXT_PUBLIC_GA_MEASUREMENT_ID = "G-XYZ";
    const services = getConfiguredServices();
    expect(services.sentry).toBe(true);
    expect(services.analytics).toBe(true);
  });
});

// =============================================================================
// logConfiguredServices
// =============================================================================

describe("logConfiguredServices", () => {
  it("logs 'none' when no service is configured", () => {
    for (const key of [
      "UPSTASH_REDIS_REST_URL",
      "UPSTASH_REDIS_REST_TOKEN",
      "RESEND_API_KEY",
      "NEXT_PUBLIC_SENTRY_DSN",
      "NEXT_PUBLIC_GA_MEASUREMENT_ID",
    ]) {
      delete process.env[key];
    }
    const cap = captureConsole();
    try {
      logConfiguredServices();
      expect(cap.infos[0]).toContain("none");
    } finally {
      cap.restore();
    }
  });

  it("lists the configured service names", () => {
    process.env.RESEND_API_KEY = RESEND_KEY_VALUE;
    process.env.GROQ_API_KEY = GROQ_KEY_VALUE;
    const cap = captureConsole();
    try {
      logConfiguredServices();
      expect(cap.infos[0]).toContain("resend");
      expect(cap.infos[0]).toContain("groq");
    } finally {
      cap.restore();
    }
  });
});
const KEYS = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
  "SUPABASE_SERVICE_ROLE_KEY",
] as const;

describe("Supabase key validation (publishable primary, ANON fallback)", () => {
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of KEYS) saved[key] = process.env[key];
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://api.foodshare.club";
    delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  });

  afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  it("accepts the publishable key alone", () => {
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
    const env = validateClientEnv();
    expect(env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).toBe("sb_publishable_test");
  });

  it("accepts the legacy ANON key alone", () => {
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    const env = validateClientEnv();
    expect(env.NEXT_PUBLIC_SUPABASE_ANON_KEY).toBe("test-anon-key");
  });

  it("rejects a config with neither key", () => {
    expect(() => validateClientEnv()).toThrow("Invalid client environment configuration");
  });

  it("still rejects an invalid Supabase URL when a key is present", () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "not-a-url";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
    expect(() => validateClientEnv()).toThrow("Invalid client environment configuration");
  });

  it("prefers the publishable key in the typed client accessors", () => {
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    expect(clientEnv.supabasePublishableKey).toBe("sb_publishable_test");
    expect(clientEnv.supabaseAnonKey).toBe("sb_publishable_test");
  });

  it("falls back to ANON in the typed client accessors", () => {
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "test-anon-key";
    expect(clientEnv.supabasePublishableKey).toBe("test-anon-key");
    expect(clientEnv.supabaseAnonKey).toBe("test-anon-key");
  });

  it("lib/env accepts the publishable key alone", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "sb_publishable_test";
    expect(validateEnvFromLib().success).toBe(true);
  });

  it("lib/env rejects a config with neither key", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
    const result = validateEnvFromLib();
    expect(result.success).toBe(false);
    expect(result.errors.join("\n")).toContain("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  });
});
