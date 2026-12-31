import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { clientEnv, validateClientEnv } from "@/lib/env-validation";
import { validateEnv } from "@/lib/env";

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
    expect(validateEnv().success).toBe(true);
  });

  it("lib/env rejects a config with neither key", () => {
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
    const result = validateEnv();
    expect(result.success).toBe(false);
    expect(result.errors.join("\n")).toContain("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY");
  });
});
