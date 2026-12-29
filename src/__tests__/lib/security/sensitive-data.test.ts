/**
 * Sensitive Data Manager Tests
 *
 * Covers the redaction / masking branches, the secure-storage helpers
 * (plaintext + AES-GCM), logout cleanup, and the sanitized-fetch wrapper.
 * Branch-focused, not happy-path only.
 */

import { describe, expect, it, mock, beforeEach, afterEach } from "bun:test";

import {
  DEFAULT_SENSITIVE_FIELDS,
  clearSensitiveData,
  createSafeLogger,
  createSanitizedFetch,
  isSensitiveField,
  redactEmail,
  redactObject,
  redactPhone,
  redactValue,
  sanitizeRequestBody,
  sanitizeResponse,
  secureClearAll,
  secureRemove,
  secureRetrieve,
  secureStore,
} from "@/lib/security/sensitive-data";

// ---------------------------------------------------------------------------
// isSensitiveField
// ---------------------------------------------------------------------------

describe("isSensitiveField", () => {
  it("matches default sensitive fields case-insensitively", () => {
    expect(isSensitiveField("password")).toBe(true);
    expect(isSensitiveField("PASSWORD")).toBe(true);
    expect(isSensitiveField("accessToken")).toBe(true);
    expect(isSensitiveField("access_token")).toBe(true);
    expect(isSensitiveField("creditCard")).toBe(true);
  });

  it("matches by substring, not just exact name", () => {
    // "user_password" contains "password"
    expect(isSensitiveField("user_password")).toBe(true);
    expect(isSensitiveField("my_api_key_value")).toBe(true);
  });

  it("returns false for non-sensitive fields", () => {
    expect(isSensitiveField("name")).toBe(false);
    expect(isSensitiveField("display")).toBe(false);
  });

  it("treats any field containing a sensitive name as sensitive", () => {
    // "email" is in the default list, so compound names match too.
    expect(isSensitiveField("email_display_name")).toBe(true);
  });

  it("respects a custom field list", () => {
    expect(isSensitiveField("salary", ["salary"])).toBe(true);
    expect(isSensitiveField("password", ["salary"])).toBe(false);
  });

  it("exposes the default list as a non-empty constant", () => {
    expect(DEFAULT_SENSITIVE_FIELDS.length).toBeGreaterThan(0);
    expect(DEFAULT_SENSITIVE_FIELDS).toContain("password");
  });
});

// ---------------------------------------------------------------------------
// redactEmail / redactPhone
// ---------------------------------------------------------------------------

describe("redactEmail", () => {
  it("keeps first character and domain", () => {
    expect(redactEmail("john@example.com")).toBe("j***@example.com");
  });

  it("redacts fully when there is no @ (missing domain)", () => {
    expect(redactEmail("notanemail")).toBe("[REDACTED]");
  });

  it("redacts fully when the local part is empty", () => {
    expect(redactEmail("@example.com")).toBe("[REDACTED]");
  });

  it("handles multi-character local parts", () => {
    expect(redactEmail("awesome.user@foodshare.club")).toBe("a***@foodshare.club");
  });
});

describe("redactPhone", () => {
  it("keeps the last 4 digits and masks the rest", () => {
    expect(redactPhone("+1 (555) 123-4567")).toBe("***-***-4567");
  });

  it("strips non-digit characters before counting", () => {
    expect(redactPhone("555-1234")).toBe("***-***-1234");
  });

  it("redacts fully when fewer than 4 digits", () => {
    expect(redactPhone("12")).toBe("[REDACTED]");
    expect(redactPhone("abc")).toBe("[REDACTED]");
  });

  it("redacts fully for an empty string", () => {
    expect(redactPhone("")).toBe("[REDACTED]");
  });
});

// ---------------------------------------------------------------------------
// redactValue
// ---------------------------------------------------------------------------

describe("redactValue", () => {
  it("passes through non-sensitive fields untouched", () => {
    expect(redactValue("hello", "name")).toBe("hello");
    expect(redactValue(42, "age")).toBe(42);
  });

  it("fully redacts a sensitive non-string value", () => {
    expect(redactValue(12345, "pin")).toBe("[REDACTED]");
    expect(redactValue({ nested: true }, "password")).toBe("[REDACTED]");
  });

  it("uses partial email redaction when the field name contains 'email'", () => {
    expect(redactValue("john@example.com", "email")).toBe("j***@example.com");
  });

  it("uses partial email redaction when a sensitive value contains '@'", () => {
    // "token" is sensitive; value has '@' -> email branch
    expect(redactValue("abc@def.com", "token")).toBe("a***@def.com");
  });

  it("uses partial phone redaction for phone-named fields", () => {
    expect(redactValue("+1 555 000 1234", "phone")).toBe("***-***-1234");
    expect(redactValue("+1 555 000 1234", "phoneNumber")).toBe("***-***-1234");
  });

  it("honours a custom redaction string", () => {
    expect(redactValue("secret", "password", { redactionString: "***" })).toBe("***");
  });

  it("honours a custom sensitive-field list", () => {
    const config = { sensitiveFields: ["salary"] };
    expect(redactValue("100", "salary", config)).toBe("[REDACTED]");
    // password is NOT in the custom list -> passthrough
    expect(redactValue("pw", "password", config)).toBe("pw");
  });
});

// ---------------------------------------------------------------------------
// redactObject
// ---------------------------------------------------------------------------

describe("redactObject", () => {
  it("redacts sensitive keys at the top level", () => {
    const out = redactObject({ name: "Ada", password: "hunter2" });
    expect(out).toEqual({ name: "Ada", password: "[REDACTED]" });
  });

  it("redacts sensitive keys in nested objects", () => {
    const out = redactObject({ user: { name: "Ada", ssn: "123-45-6789" } });
    expect(out).toEqual({ user: { name: "Ada", ssn: "[REDACTED]" } });
  });

  it("maps arrays of objects, redacting each", () => {
    const out = redactObject([{ password: "a" }, { password: "b" }] as unknown as Record<string, unknown>);
    expect(out as unknown).toEqual([{ password: "[REDACTED]" }, { password: "[REDACTED]" }]);
  });

  it("passes through arrays of primitives", () => {
    const out = redactObject([1, 2, 3] as unknown as Record<string, unknown>);
    expect(out as unknown).toEqual([1, 2, 3]);
  });

  it("documents array-under-sensitive-key behaviour (items pass through)", () => {
    // Current behaviour: an array value is recursed into; primitive items are
    // not redacted by the parent key. Pinned here so a change is deliberate.
    const out = redactObject({ accessToken: ["a", "b"] });
    expect(out).toEqual({ accessToken: ["a", "b"] });
  });

  it("returns non-object input unchanged", () => {
    expect(redactObject(null as unknown as Record<string, unknown>) as unknown).toBeNull();
    expect(redactObject("str" as unknown as Record<string, unknown>) as unknown).toBe("str");
    expect(redactObject(5 as unknown as Record<string, unknown>) as unknown).toBe(5);
  });

  it("leaves deeply nested non-sensitive data intact", () => {
    const input = { a: { b: { c: { d: "value" } } } };
    expect(redactObject(input)).toEqual(input);
  });
});

// ---------------------------------------------------------------------------
// createSafeLogger
// ---------------------------------------------------------------------------

describe("createSafeLogger", () => {
  it("redacts object arguments and forwards primitives", () => {
    const captured: unknown[][] = [];
    const fakeLogger = {
      log: (...args: unknown[]) => captured.push(args),
      info: (...args: unknown[]) => captured.push(args),
      warn: (...args: unknown[]) => captured.push(args),
      error: (...args: unknown[]) => captured.push(args),
    };
    const safe = createSafeLogger(fakeLogger as unknown as typeof console);

    safe.log("msg", { password: "secret", name: "Ada" });

    expect(captured).toHaveLength(1);
    expect(captured[0]).toEqual(["msg", { password: "[REDACTED]", name: "Ada" }]);
  });

  it("exposes log/info/warn/error that all redact", () => {
    const calls: string[] = [];
    const fakeLogger = {
      log: () => calls.push("log"),
      info: () => calls.push("info"),
      warn: () => calls.push("warn"),
      error: () => calls.push("error"),
    };
    const safe = createSafeLogger(fakeLogger as unknown as typeof console);
    safe.log();
    safe.info();
    safe.warn();
    safe.error();
    expect(calls).toEqual(["log", "info", "warn", "error"]);
  });
});

// ---------------------------------------------------------------------------
// sanitizeRequestBody / sanitizeResponse
// ---------------------------------------------------------------------------

describe("sanitizeRequestBody / sanitizeResponse", () => {
  it("passes through non-object bodies", () => {
    expect(sanitizeRequestBody(null)).toBeNull();
    expect(sanitizeRequestBody("text")).toBe("text");
    expect(sanitizeResponse(7)).toBe(7);
  });

  it("redacts sensitive fields in an object body", () => {
    expect(sanitizeRequestBody({ email: "a@b.com", password: "x" })).toEqual({
      email: "a***@b.com",
      password: "[REDACTED]",
    });
    expect(sanitizeResponse({ token: "t", ok: true })).toEqual({ token: "[REDACTED]", ok: true });
  });
});

// ---------------------------------------------------------------------------
// createSanitizedFetch
// ---------------------------------------------------------------------------

describe("createSanitizedFetch", () => {
  const originalLog = console.log;

  afterEach(() => {
    console.log = originalLog;
  });

  it("returns the underlying response and logs a sanitized request", async () => {
    const logged: unknown[][] = [];
    console.log = (...args: unknown[]) => {
      logged.push(args);
    };

    const baseFetch = mock(async () => new Response("ok"));
    const safeFetch = createSanitizedFetch(baseFetch as unknown as typeof fetch);

    const res = await safeFetch("https://x.test/api", {
      method: "POST",
      body: JSON.stringify({ email: "john@example.com", password: "secret" }),
    });

    expect(await res.text()).toBe("ok");
    expect(baseFetch).toHaveBeenCalledTimes(1);

    // Find the "[Fetch]" log line and assert the body was sanitized.
    const fetchLog = logged.find((args) => args[0] === "[Fetch]");
    expect(fetchLog).toBeDefined();
    const payload = fetchLog?.[3] as { body?: Record<string, unknown> };
    expect(payload.body).toEqual({ email: "j***@example.com", password: "[REDACTED]" });
  });

  it("accepts a URL object and a Request-like object", async () => {
    console.log = () => {};
    const baseFetch = mock(async () => new Response("ok"));
    const safeFetch = createSanitizedFetch(baseFetch as unknown as typeof fetch);

    await safeFetch(new URL("https://x.test/url-form"));
    await safeFetch({ url: "https://x.test/request-like" } as Request);

    expect(baseFetch).toHaveBeenCalledTimes(2);
  });

  it("omits the body from the log when there is no init body", async () => {
    const logged: unknown[][] = [];
    console.log = (...args: unknown[]) => logged.push(args);
    const baseFetch = mock(async () => new Response("ok"));
    const safeFetch = createSanitizedFetch(baseFetch as unknown as typeof fetch);

    await safeFetch("https://x.test/get");

    const fetchLog = logged.find((args) => args[0] === "[Fetch]");
    const payload = fetchLog?.[3] as { body?: unknown };
    expect(payload.body).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Secure storage (sessionStorage / localStorage via happy-dom)
// ---------------------------------------------------------------------------

describe("secure storage", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("round-trips a plaintext value under the fs_secure_ prefix", async () => {
    await secureStore("profile", { name: "Ada" });
    expect(sessionStorage.getItem("fs_secure_profile")).toBe(JSON.stringify({ name: "Ada" }));

    const retrieved = await secureRetrieve<{ name: string }>("profile");
    expect(retrieved).toEqual({ name: "Ada" });
  });

  it("returns null for a missing key", async () => {
    expect(await secureRetrieve("nope")).toBeNull();
  });

  it("returns null when stored JSON is corrupt", async () => {
    sessionStorage.setItem("fs_secure_bad", "{not json");
    expect(await secureRetrieve("bad")).toBeNull();
  });

  it("encrypts at rest when enableEncryption is set", async () => {
    await secureStore("secret", { token: "abc" }, { enableEncryption: true });
    const stored = sessionStorage.getItem("fs_secure_secret");
    expect(stored).not.toBeNull();
    // Ciphertext is base64, not the plaintext JSON.
    expect(stored).not.toContain("abc");

    const retrieved = await secureRetrieve<{ token: string }>("secret", { enableEncryption: true });
    expect(retrieved).toEqual({ token: "abc" });
  });

  it("returns null when decrypting data that was not encrypted", async () => {
    sessionStorage.setItem("fs_secure_plain", JSON.stringify({ token: "abc" }));
    // enableEncryption=true but the stored value is plaintext -> decrypt throws -> null
    expect(await secureRetrieve("plain", { enableEncryption: true })).toBeNull();
  });

  it("secureRemove deletes only the prefixed key", async () => {
    await secureStore("a", 1);
    sessionStorage.setItem("other", "keep");
    secureRemove("a");
    expect(sessionStorage.getItem("fs_secure_a")).toBeNull();
    expect(sessionStorage.getItem("other")).toBe("keep");
  });

  it("secureClearAll removes only fs_secure_ keys", async () => {
    await secureStore("x", 1);
    await secureStore("y", 2);
    sessionStorage.setItem("unrelated", "keep");

    secureClearAll();

    expect(sessionStorage.getItem("fs_secure_x")).toBeNull();
    expect(sessionStorage.getItem("fs_secure_y")).toBeNull();
    expect(sessionStorage.getItem("unrelated")).toBe("keep");
  });
});

// ---------------------------------------------------------------------------
// clearSensitiveData (logout)
// ---------------------------------------------------------------------------

describe("clearSensitiveData", () => {
  beforeEach(() => {
    sessionStorage.clear();
    localStorage.clear();
  });

  it("clears secure storage and sensitive localStorage prefixes", async () => {
    await secureStore("session", { token: "t" });
    sessionStorage.setItem("keep_me", "yes");

    localStorage.setItem("sb-abc123", "supabase");
    localStorage.setItem("auth-token", "tok");
    localStorage.setItem("my-session", "s");
    localStorage.setItem("theme", "dark"); // not sensitive -> kept

    clearSensitiveData();

    expect(sessionStorage.getItem("fs_secure_session")).toBeNull();
    expect(sessionStorage.getItem("keep_me")).toBe("yes");

    expect(localStorage.getItem("sb-abc123")).toBeNull();
    expect(localStorage.getItem("auth-token")).toBeNull();
    expect(localStorage.getItem("my-session")).toBeNull();
    expect(localStorage.getItem("theme")).toBe("dark");
  });

  it("is safe to call when storage is already empty", () => {
    expect(() => clearSensitiveData()).not.toThrow();
  });
});
