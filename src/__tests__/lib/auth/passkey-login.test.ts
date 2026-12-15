/**
 * Passkey (WebAuthn) conditional-UI driver tests.
 *
 * The driver talks to two things that must not be real here: the auth server
 * (GoTrue `/passkeys/*`) and the browser WebAuthn API. Both are stubbed —
 * `mock.module` for the Supabase client, globals for the WebAuthn surface —
 * so the ceremony logic (mediation, dismissal, abort, serialization) is what
 * gets exercised.
 */

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// ============================================================================
// Stubs
// ============================================================================

type FakePasskeyApi = {
  startAuthentication: ReturnType<typeof mock>;
  verifyAuthentication: ReturnType<typeof mock>;
};

let startAuthentication: ReturnType<typeof mock>;
let verifyAuthentication: ReturnType<typeof mock>;
let fakePasskey: FakePasskeyApi;

// Defaults re-installed after every test: mockImplementation leaks across
// tests otherwise, and a leaked "server error" implementation would silently
// change what the next test exercises.
const defaultStart = async () => ({
  data: {
    challenge_id: "challenge-1",
    options: {
      challenge: "AAECAw", // base64url of [0,1,2,3], no padding
      rpId: "foodshare.club",
      userVerification: "preferred",
      timeout: 60000,
    },
    expires_at: 123,
  },
  error: null,
});
const defaultVerify = async () => ({
  data: { session: { access_token: "t" }, user: null },
  error: null,
});

mock.module("@/lib/supabase/client", () => {
  startAuthentication = mock(defaultStart);
  verifyAuthentication = mock(defaultVerify);
  fakePasskey = { startAuthentication, verifyAuthentication };
  return {
    supabase: { auth: { passkey: fakePasskey } },
    createClient: () => ({ auth: { passkey: fakePasskey } }),
    isStorageHealthy: true,
  };
});

const g = globalThis as Record<string, unknown>;

function installWebAuthnStub(): void {
  class FakePublicKeyCredential {}
  g.PublicKeyCredential = FakePublicKeyCredential;
  g.window = g;
  const credentials = {
    get: mock(async () => makeCredential()),
  };
  // bun's global `navigator` is read-only; redefine it per test.
  Object.defineProperty(globalThis, "navigator", {
    value: { credentials },
    writable: true,
    configurable: true,
  });
}

function makeCredential(userHandle: Uint8Array | null = new Uint8Array([9])) {
  return {
    id: "cred-1",
    rawId: new Uint8Array([1, 2, 3]).buffer,
    type: "public-key",
    getId: () => "cred-1",
    response: {
      clientDataJSON: new Uint8Array([10, 11]).buffer,
      authenticatorData: new Uint8Array([12, 13]).buffer,
      signature: new Uint8Array([14, 15]).buffer,
      ...(userHandle ? { userHandle: userHandle.buffer } : {}),
    },
    getClientExtensionResults: () => ({}),
  };
}

beforeEach(() => {
  installWebAuthnStub();
});

afterEach(() => {
  startAuthentication.mockClear();
  verifyAuthentication.mockClear();
  startAuthentication.mockImplementation(defaultStart);
  verifyAuthentication.mockImplementation(defaultVerify);
});

// ============================================================================
// Import after the module stub is registered
// ============================================================================

const {
  browserSupportsWebAuthn,
  deserializeRequestOptions,
  probePasskeyLoginAvailable,
  runPasskeyLogin,
  serializeAssertion,
  supportsConditionalMediation,
} = await import("@/lib/auth/passkey");

// ============================================================================
// Capability detection
// ============================================================================

describe("capability detection", () => {
  test("browserSupportsWebAuthn is false without PublicKeyCredential", () => {
    delete g.PublicKeyCredential;
    delete (g.window as Record<string, unknown>).PublicKeyCredential;
    expect(browserSupportsWebAuthn()).toBe(false);
  });

  test("probe returns false without any network call when WebAuthn is missing", async () => {
    delete g.PublicKeyCredential;
    expect(await probePasskeyLoginAvailable()).toBe(false);
    expect(startAuthentication).not.toHaveBeenCalled();
  });

  test("probe returns false when the server cannot run the ceremony (old GoTrue 404s)", async () => {
    startAuthentication.mockImplementation(async () => ({
      data: null,
      error: { message: "404 page not found" },
    }));
    expect(await probePasskeyLoginAvailable()).toBe(false);
  });

  test("probe returns false when startAuthentication throws", async () => {
    startAuthentication.mockImplementation(async () => {
      throw new Error("network");
    });
    expect(await probePasskeyLoginAvailable()).toBe(false);
  });

  test("probe returns true when the server issues options", async () => {
    expect(await probePasskeyLoginAvailable()).toBe(true);
  });

  test("supportsConditionalMediation is false when the platform lacks the detection function", async () => {
    expect(await supportsConditionalMediation()).toBe(false);
  });

  test("supportsConditionalMediation reads the platform answer", async () => {
    (g.navigator as { credentials: Record<string, unknown> }).credentials.isConditionalMediationAvailable = async () =>
      true;
    expect(await supportsConditionalMediation()).toBe(true);
    delete (g.navigator as { credentials: Record<string, unknown> }).credentials.isConditionalMediationAvailable;
  });
});

// ============================================================================
// Wire conversion
// ============================================================================

describe("wire conversion", () => {
  test("deserializeRequestOptions decodes base64url challenge and maps descriptors", () => {
    const options = deserializeRequestOptions({
      challenge: "AAECAw",
      rpId: "foodshare.club",
      userVerification: "required",
      timeout: 30000,
      allowCredentials: [{ id: "Xg", type: "public-key", transports: ["internal"] }],
    });
    expect(Array.from(options.challenge as Uint8Array)).toEqual([0, 1, 2, 3]);
    expect(options.rpId).toBe("foodshare.club");
    expect(options.userVerification).toBe("required");
    expect(options.timeout).toBe(30000);
    expect(options.allowCredentials?.[0]?.id).toBeInstanceOf(Uint8Array);
    expect(Array.from(options.allowCredentials?.[0]?.id as Uint8Array)).toEqual([94]);
  });

  test("serializeAssertion round-trips the assertion and omits an absent userHandle", () => {
    const withHandle = serializeAssertion(makeCredential() as never as PublicKeyCredential);
    expect(withHandle.id).toBe("cred-1");
    expect(withHandle.type).toBe("public-key");
    const response = withHandle.response as Record<string, string>;
    expect(typeof response.clientDataJSON).toBe("string");
    expect(typeof response.authenticatorData).toBe("string");
    expect(typeof response.signature).toBe("string");
    expect(typeof response.userHandle).toBe("string");

    const withoutHandle = serializeAssertion(makeCredential(null) as never as PublicKeyCredential);
    expect((withoutHandle.response as Record<string, unknown>).userHandle).toBeUndefined();
  });
});

// ============================================================================
// Ceremony
// ============================================================================

describe("runPasskeyLogin", () => {
  test("conditional flow: prompts with mediation conditional, verifies, succeeds", async () => {
    const navigatorStub = g.navigator as {
      credentials: { get: ReturnType<typeof mock> };
    };
    const outcome = await runPasskeyLogin({ mediation: "conditional" });
    expect(outcome).toEqual({ success: true });

    const call = navigatorStub.credentials.get.mock.calls[0][0] as {
      publicKey: Record<string, unknown>;
    };
    expect((call as { mediation?: string }).mediation).toBe("conditional");
    expect(Array.from(call.publicKey.challenge as Uint8Array)).toEqual([0, 1, 2, 3]);
    expect(call.publicKey.rpId).toBe("foodshare.club");

    const verifyCall = verifyAuthentication.mock.calls[0][0] as {
      challengeId: string;
      credential: Record<string, unknown>;
    };
    expect(verifyCall.challengeId).toBe("challenge-1");
    expect(verifyCall.credential.id).toBe("cred-1");
  });

  test("button flow: prompts with mediation required", async () => {
    const navigatorStub = g.navigator as {
      credentials: { get: ReturnType<typeof mock> };
    };
    await runPasskeyLogin({ mediation: "required" });
    const call = navigatorStub.credentials.get.mock.calls[0][0] as {
      publicKey: Record<string, unknown>;
    };
    expect((call as { mediation?: string }).mediation).toBe("required");
  });

  test("a dismissed OS prompt is a silent outcome, not a failure", async () => {
    const navigatorStub = g.navigator as {
      credentials: { get: ReturnType<typeof mock> };
    };
    navigatorStub.credentials.get.mockImplementation(async () => {
      throw new DOMException("The operation either timed out or was not allowed.", "NotAllowedError");
    });
    const outcome = await runPasskeyLogin({ mediation: "conditional" });
    expect(outcome).toEqual({ success: false, reason: "dismissed" });
    expect(verifyAuthentication).not.toHaveBeenCalled();
  });

  test("an aborted ceremony reports cancelled", async () => {
    const navigatorStub = g.navigator as {
      credentials: { get: ReturnType<typeof mock> };
    };
    const controller = new AbortController();
    navigatorStub.credentials.get.mockImplementation(async (opts: { signal?: AbortSignal }) => {
      controller.abort();
      if (opts.signal?.aborted) throw new DOMException("aborted", "AbortError");
      return makeCredential();
    });
    const outcome = await runPasskeyLogin({
      mediation: "required",
      signal: controller.signal,
    });
    expect(outcome).toEqual({ success: false, reason: "cancelled" });
  });

  test("server options failure yields server-error without prompting", async () => {
    startAuthentication.mockImplementation(async () => ({
      data: null,
      error: { message: "boom" },
    }));
    const navigatorStub = g.navigator as {
      credentials: { get: ReturnType<typeof mock> };
    };
    const outcome = await runPasskeyLogin({ mediation: "required" });
    expect(outcome).toEqual({ success: false, reason: "server-error" });
    expect(navigatorStub.credentials.get).not.toHaveBeenCalled();
  });

  test("verification failure yields server-error", async () => {
    verifyAuthentication.mockImplementation(async () => ({
      data: null,
      error: { message: "bad signature" },
    }));
    const outcome = await runPasskeyLogin({ mediation: "required" });
    expect(outcome).toEqual({ success: false, reason: "server-error" });
  });

  test("unsupported browser never touches the network", async () => {
    delete g.PublicKeyCredential;
    const outcome = await runPasskeyLogin({ mediation: "conditional" });
    expect(outcome).toEqual({ success: false, reason: "unsupported" });
    expect(startAuthentication).not.toHaveBeenCalled();
  });
});
