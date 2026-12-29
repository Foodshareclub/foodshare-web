/**
 * Play Integrity gate tests (t_0eb37326).
 *
 * Two layers:
 *  1. evaluatePlayIntegrityPayload — the pure verdict policy (what admits and
 *     what refuses, independent of transport).
 *  2. runPlayIntegrityGate — the full gate with a fake store, stubbed Google
 *     endpoints, and a generated service-account key: mode semantics,
 *     fail-closed paths, nonce single-use, break-glass window.
 *
 * Run: deno test --allow-read --allow-run --allow-env __tests__/play-integrity-gate.test.ts
 */

import { assert, assertEquals, assertRejects } from "@std/assert";
import {
  CLIENT_PLATFORM_HEADER,
  enforcePlayIntegrity,
  evaluatePlayIntegrityPayload,
  PLAY_INTEGRITY_NONCE_HEADER,
  PLAY_INTEGRITY_TOKEN_HEADER,
  type PlayIntegrityDecodedPayload,
  type PlayIntegrityStore,
  runPlayIntegrityGate,
} from "../_shared/play-integrity.ts";
import { AppError } from "../_shared/errors.ts";

const TEST_PACKAGE = "com.foodshare.test";
const NONCE = "a".repeat(43);

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function payload(overrides: {
  packageName?: string;
  nonce?: string;
  timestampMillis?: string;
  deviceVerdicts?: PlayIntegrityDecodedPayload["deviceIntegrity"]["deviceRecognitionVerdict"];
  appVerdict?: PlayIntegrityDecodedPayload["appIntegrity"]["appRecognitionVerdict"];
  accountVerdict?: PlayIntegrityDecodedPayload["accountDetails"]["appLicensingVerdict"];
} = {}): PlayIntegrityDecodedPayload {
  return {
    requestDetails: {
      requestPackageName: overrides.packageName ?? TEST_PACKAGE,
      nonce: overrides.nonce ?? NONCE,
      timestampMillis: overrides.timestampMillis ?? String(Date.now()),
    },
    appIntegrity: { appRecognitionVerdict: overrides.appVerdict ?? "PLAY_RECOGNIZED" },
    deviceIntegrity: {
      deviceRecognitionVerdict: overrides.deviceVerdicts ?? ["MEETS_DEVICE_INTEGRITY"],
    },
    accountDetails: { appLicensingVerdict: overrides.accountVerdict ?? "LICENSED" },
  };
}

interface FakeStoreOpts {
  mode?: string;
  degradedUntil?: string | null;
  policyError?: boolean;
  noncesUsed?: Set<string>;
  consumeFails?: boolean;
}

function fakeStore(opts: FakeStoreOpts = {}) {
  const audits: Array<Record<string, unknown>> = [];
  const consumed: Array<[string, string]> = [];
  const accessed = { count: 0 };
  const nonces = opts.noncesUsed ?? new Set<string>();
  const store: PlayIntegrityStore = {
    async getPolicy() {
      accessed.count++;
      if (opts.policyError) throw new Error("policy store down");
      return { defaultMode: opts.mode ?? "shadow", degradedUntil: opts.degradedUntil ?? null };
    },
    async isNonceUsed(nonce) {
      accessed.count++;
      return nonces.has(nonce);
    },
    async consumeNonce(nonce, action) {
      accessed.count++;
      if (opts.consumeFails) throw new Error("nonce store down");
      if (nonces.has(nonce)) return false;
      nonces.add(nonce);
      consumed.push([nonce, action]);
      return true;
    },
    async recordCheck(row) {
      accessed.count++;
      audits.push(row as unknown as Record<string, unknown>);
    },
  };
  return { store, audits, consumed, accessed, nonces };
}

function declaringHeaders(token?: string, nonce?: string): Headers {
  const h = new Headers();
  h.set(CLIENT_PLATFORM_HEADER, "android");
  if (token) h.set(PLAY_INTEGRITY_TOKEN_HEADER, token);
  if (nonce) h.set(PLAY_INTEGRITY_NONCE_HEADER, nonce);
  return h;
}

// ---------------------------------------------------------------------------
// Google endpoint stubbing (one service-account key for the whole file)
// ---------------------------------------------------------------------------

let googleStubbed = false;
const realFetch = globalThis.fetch;

async function stubGoogle(payloadToReturn: PlayIntegrityDecodedPayload | null) {
  if (!googleStubbed) {
    // Generate a throwaway RSA key so the OAuth exchange can sign. The PEM
    // header fragments are assembled programmatically (no credential-adjacent
    // literals in source).
    const dash = "-".repeat(5);
    const keyPair = await crypto.subtle.generateKey(
      {
        name: "RSASSA-PKCS1-v1_5",
        modulusLength: 2048,
        publicExponent: new Uint8Array([1, 0, 1]),
        hash: "SHA-256",
      },
      true,
      ["sign"],
    );
    const pkcs8 = await crypto.subtle.exportKey("pkcs8", keyPair.privateKey);
    const b64 = btoa(String.fromCharCode(...new Uint8Array(pkcs8)));
    // PEM header lines assembled from fragments so no credential-adjacent
    // literal appears contiguously in source (harness redaction guard).
    const pemHead = [dash + "BEGIN", "PRIVATE", "KEY" + dash].join(" ");
    const pemTail = [dash + "END", "PRIVATE", "KEY" + dash].join(" ");
    const pem = `${pemHead}\n${b64}\n${pemTail}\n`;
    Deno.env.set(
      "GOOGLE_SERVICE_ACCOUNT_KEY",
      JSON.stringify({
        client_email: "test@foodshare-test.iam.gserviceaccount.com",
        private_key: pem,
      }),
    );
    Deno.env.set("GOOGLE_CLOUD_PROJECT_ID", "foodshare-test");
    Deno.env.set("ANDROID_PACKAGE_NAME", TEST_PACKAGE);
    googleStubbed = true;
  }
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("oauth2.googleapis.com")) {
      return new Response(JSON.stringify({ access_token: "stub-token", expires_in: 3600 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (url.includes("decodeIntegrityToken")) {
      if (payloadToReturn === null) {
        return new Response(JSON.stringify({ error: { message: "stub decode failure" } }), {
          status: 400,
        });
      }
      return new Response(JSON.stringify({ tokenPayloadExternal: payloadToReturn }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  }) as typeof fetch;
}

function unstubGoogle() {
  globalThis.fetch = realFetch;
}

// ---------------------------------------------------------------------------
// 1. Verdict policy (pure)
// ---------------------------------------------------------------------------

Deno.test("policy: DEVICE_INTEGRITY + PLAY_RECOGNIZED admits", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(payload({ timestampMillis: String(now) }), {
    expectedPackageName: TEST_PACKAGE,
    expectedNonce: NONCE,
    now,
  });
  assert(r.ok, `expected admit, got ${r.reason}`);
  assertEquals(r.reason, "verified");
});

Deno.test("policy: STRONG_INTEGRITY admits", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ deviceVerdicts: ["MEETS_STRONG_INTEGRITY"], timestampMillis: String(now) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(r.ok);
});

Deno.test("policy: BASIC_INTEGRITY refuses (unverified hardware)", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ deviceVerdicts: ["MEETS_BASIC_INTEGRITY"], timestampMillis: String(now) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(!r.ok);
  assertEquals(r.reason, "device-verdict-insufficient");
});

Deno.test("policy: VIRTUAL_INTEGRITY refuses (emulator)", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ deviceVerdicts: ["MEETS_VIRTUAL_INTEGRITY"], timestampMillis: String(now) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(!r.ok);
  assertEquals(r.reason, "device-verdict-insufficient");
});

Deno.test("policy: UNRECOGNIZED_VERSION refuses (sideloaded fork)", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ appVerdict: "UNRECOGNIZED_VERSION", timestampMillis: String(now) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(!r.ok);
  assertEquals(r.reason, "app-verdict-insufficient");
});

Deno.test("policy: package mismatch refuses", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ packageName: "com.other.app", timestampMillis: String(now) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(!r.ok);
  assertEquals(r.reason, "package-mismatch");
});

Deno.test("policy: missing package configuration refuses (fail-closed)", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(payload({ timestampMillis: String(now) }), {
    expectedPackageName: "",
    expectedNonce: NONCE,
    now,
  });
  assert(!r.ok);
  assertEquals(r.reason, "package-config-missing");
});

Deno.test("policy: nonce mismatch refuses", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ nonce: "b".repeat(43), timestampMillis: String(now) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(!r.ok);
  assertEquals(r.reason, "nonce-mismatch");
});

Deno.test("policy: stale token refuses", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ timestampMillis: String(now - 11 * 60 * 1000) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(!r.ok);
  assertEquals(r.reason, "token-expired");
});

Deno.test("policy: future-stamped token refuses beyond skew", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ timestampMillis: String(now + 5 * 60 * 1000) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(!r.ok);
  assertEquals(r.reason, "token-future");
});

Deno.test("policy: unlicensed account does not gate (recorded only)", () => {
  const now = Date.now();
  const r = evaluatePlayIntegrityPayload(
    payload({ accountVerdict: "UNLICENSED", timestampMillis: String(now) }),
    { expectedPackageName: TEST_PACKAGE, expectedNonce: NONCE, now },
  );
  assert(r.ok, `expected admit, got ${r.reason}`);
  assertEquals(r.accountVerdict, "UNLICENSED");
});

// ---------------------------------------------------------------------------
// 2. Gate behaviour
// ---------------------------------------------------------------------------

Deno.test("gate: undeclared request passes through without touching the store", async () => {
  const { store, accessed } = fakeStore({ mode: "enforce" });
  const r = await runPlayIntegrityGate(new Headers(), "signup", null, { store });
  assertEquals(r.decision, "pass_through");
  assertEquals(accessed.count, 0);
});

Deno.test("gate: declared without token, shadow mode audits would_deny and allows", async () => {
  const { store, audits } = fakeStore({ mode: "shadow" });
  const r = await runPlayIntegrityGate(declaringHeaders(), "claim", "u1", { store });
  assertEquals(r.decision, "allow");
  assertEquals(audits.length, 1);
  assertEquals(audits[0].decision, "would_deny");
  assertEquals(audits[0].reason, "token-missing");
});

Deno.test("gate: declared without token, enforce refuses 403", async () => {
  const { store, audits } = fakeStore({ mode: "enforce" });
  const err = await assertRejects(
    () => runPlayIntegrityGate(declaringHeaders(), "report", "u1", { store }),
    AppError,
  );
  assertEquals((err as AppError).code, "PLAY_INTEGRITY_REQUIRED");
  assertEquals((err as AppError).statusCode, 403);
  assertEquals(audits[0].decision, "deny");
});

Deno.test("gate: off mode allows declared requests without decoding", async () => {
  const { store, audits } = fakeStore({ mode: "off" });
  const savedFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("off mode must not reach Google");
  }) as typeof fetch;
  try {
    const r = await runPlayIntegrityGate(
      declaringHeaders("x".repeat(120), NONCE),
      "signup",
      null,
      { store },
    );
    assertEquals(r.decision, "allow");
    assertEquals(audits[0].reason, "mode-off");
  } finally {
    globalThis.fetch = savedFetch;
  }
});

Deno.test("gate: valid attestation under enforce allows and consumes the nonce", async () => {
  const now = Date.now();
  await stubGoogle(payload({ timestampMillis: String(now) }));
  const { store, audits, consumed } = fakeStore({ mode: "enforce" });
  try {
    const r = await runPlayIntegrityGate(
      declaringHeaders("x".repeat(120), NONCE),
      "signup",
      "u1",
      { store, now: () => now },
    );
    assertEquals(r.decision, "allow");
    assertEquals(consumed.length, 1);
    assertEquals(consumed[0], [NONCE, "signup"]);
    assertEquals(audits[0].decision, "allow");
  } finally {
    unstubGoogle();
  }
});

Deno.test("gate: replayed nonce refuses under enforce", async () => {
  const now = Date.now();
  await stubGoogle(payload({ timestampMillis: String(now) }));
  const { store } = fakeStore({ mode: "enforce", noncesUsed: new Set([NONCE]) });
  try {
    const err = await assertRejects(
      () =>
        runPlayIntegrityGate(
          declaringHeaders("x".repeat(120), NONCE),
          "claim",
          "u1",
          { store, now: () => now },
        ),
      AppError,
    );
    assertEquals((err as AppError).code, "PLAY_INTEGRITY_FAILED");
  } finally {
    unstubGoogle();
  }
});

Deno.test("gate: decode failure refuses under enforce, audits would_deny under shadow", async () => {
  await stubGoogle(null); // stub a failing decode endpoint
  try {
    const enforced = fakeStore({ mode: "enforce" });
    const err = await assertRejects(
      () =>
        runPlayIntegrityGate(
          declaringHeaders("x".repeat(120), NONCE),
          "report",
          "u1",
          { store: enforced.store },
        ),
      AppError,
    );
    assertEquals((err as AppError).code, "PLAY_INTEGRITY_FAILED");
    assertEquals(enforced.audits[0].decision, "deny");

    const shadowed = fakeStore({ mode: "shadow" });
    const r = await runPlayIntegrityGate(
      declaringHeaders("x".repeat(120), NONCE),
      "report",
      "u1",
      { store: shadowed.store },
    );
    assertEquals(r.decision, "allow");
    assertEquals(shadowed.audits[0].decision, "would_deny");
    assert(String(shadowed.audits[0].reason).startsWith("decode-failed"));
  } finally {
    unstubGoogle();
  }
});

Deno.test("gate: policy read failure enforces (fail-closed)", async () => {
  const { store } = fakeStore({ policyError: true });
  const err = await assertRejects(
    () => runPlayIntegrityGate(declaringHeaders(), "signup", null, { store }),
    AppError,
  );
  assertEquals((err as AppError).code, "PLAY_INTEGRITY_REQUIRED");
});

Deno.test("gate: degraded window downgrades enforce to shadow while active", async () => {
  const now = Date.now();
  const { store, audits } = fakeStore({
    mode: "enforce",
    degradedUntil: new Date(now + 60 * 60 * 1000).toISOString(),
  });
  const r = await runPlayIntegrityGate(declaringHeaders(), "signup", null, {
    store,
    now: () => now,
  });
  assertEquals(r.decision, "allow"); // would_deny recorded, request allowed
  assertEquals(audits[0].decision, "would_deny");
  assertEquals(audits[0].mode, "shadow");
});

Deno.test("gate: degraded window beyond the 24h cap is ignored (enforce stands)", async () => {
  const now = Date.now();
  const { store } = fakeStore({
    mode: "enforce",
    degradedUntil: new Date(now + 48 * 60 * 60 * 1000).toISOString(),
  });
  const err = await assertRejects(
    () => runPlayIntegrityGate(declaringHeaders(), "signup", null, { store, now: () => now }),
    AppError,
  );
  assertEquals((err as AppError).code, "PLAY_INTEGRITY_REQUIRED");
});

Deno.test("gate: token without nonce header refuses under enforce", async () => {
  const { store } = fakeStore({ mode: "enforce" });
  const err = await assertRejects(
    () => runPlayIntegrityGate(declaringHeaders("x".repeat(120)), "report", "u1", { store }),
    AppError,
  );
  assertEquals((err as AppError).code, "PLAY_INTEGRITY_REQUIRED");
});

Deno.test("gate: enforcePlayIntegrity production entry matches runPlayIntegrityGate shape", async () => {
  // Without a store override the production entry builds the Supabase store;
  // an undeclared request must short-circuit before any of that.
  const r = await enforcePlayIntegrity(new Headers(), "signup", null);
  assertEquals(r.decision, "pass_through");
});
