/**
 * SMS provider tests (test-provider configuration).
 *
 * The Twilio HTTP call is stubbed via an injected fetch, so these
 * tests never touch the network and never use real credentials.
 * Fake values only: `ACtest…`, `test-auth-token`, `+15550000006`.
 */

import { describe, expect, it } from "bun:test";

import {
  SmsProviderError,
  TwilioSmsProvider,
  createSmsSendRateLimiter,
  isSmsConfigured,
  resolveSmsConfig,
  sendMfaVerificationSms,
  type SmsFetch,
} from "@/lib/security/sms-provider";
import { buildMfaSmsBody, isValidE164Phone, maskPhone } from "@/lib/security/sms-phone";

const CONFIG = {
  accountSid: "ACtest123",
  authToken: "test-auth-token",
  phoneNumber: "+15550000006",
};

type CapturedCall = { url: string; init: Parameters<SmsFetch>[1] };

function stubFetch(response: { ok: boolean; status: number; body?: unknown }) {
  const calls: CapturedCall[] = [];
  const fetchImpl: SmsFetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: response.ok,
      status: response.status,
      json: async () => response.body ?? { sid: "SMtest123" },
    };
  };
  return { calls, fetchImpl };
}

describe("sms-phone helpers", () => {
  it("accepts E.164 and rejects local/invalid numbers", () => {
    expect(isValidE164Phone("+15551234567")).toBe(true);
    expect(isValidE164Phone("+44 20 7946 0958")).toBe(false);
    expect(isValidE164Phone("5551234567")).toBe(false);
    expect(isValidE164Phone("+012345678")).toBe(false);
    expect(isValidE164Phone("")).toBe(false);
    expect(isValidE164Phone(undefined)).toBe(false);
  });

  it("masks phone numbers for logs", () => {
    expect(maskPhone("+15551234567")).toBe("+1***4567");
    expect(maskPhone("not-a-phone")).toBe("***");
  });

  it("builds the fixed template body and rejects non-numeric codes", () => {
    expect(buildMfaSmsBody("123456")).toBe("Your FoodShare verification code is: 123456. It expires in 5 minutes.");
    expect(() => buildMfaSmsBody("12x456")).toThrow();
    expect(() => buildMfaSmsBody("123")).toThrow();
  });
});

describe("resolveSmsConfig", () => {
  it("returns null when any credential is missing", () => {
    expect(resolveSmsConfig({})).toBeNull();
    expect(resolveSmsConfig({ TWILIO_ACCOUNT_SID: "ACtest123" })).toBeNull();
    expect(isSmsConfigured({})).toBe(false);
  });

  it("returns null for placeholders and malformed values", () => {
    expect(
      resolveSmsConfig({
        TWILIO_ACCOUNT_SID: "your-twilio-account-sid",
        TWILIO_AUTH_TOKEN: "test-auth-token",
        TWILIO_PHONE_NUMBER: "+15550000006",
      }),
    ).toBeNull();
    expect(
      resolveSmsConfig({
        TWILIO_ACCOUNT_SID: "XXtest123",
        TWILIO_AUTH_TOKEN: "test-auth-token",
        TWILIO_PHONE_NUMBER: "+15550000006",
      }),
    ).toBeNull();
    expect(
      resolveSmsConfig({
        TWILIO_ACCOUNT_SID: "ACtest123",
        TWILIO_AUTH_TOKEN: "test-auth-token",
        TWILIO_PHONE_NUMBER: "5550006",
      }),
    ).toBeNull();
  });

  it("resolves a complete test configuration", () => {
    const config = resolveSmsConfig({
      TWILIO_ACCOUNT_SID: "ACtest123",
      TWILIO_AUTH_TOKEN: "test-auth-token",
      TWILIO_PHONE_NUMBER: "+15550000006",
    });
    expect(config?.accountSid).toBe("ACtest123");
    expect(config?.phoneNumber).toBe("+15550000006");
  });
});

describe("TwilioSmsProvider.send", () => {
  it("posts form-encoded To/From/Body with Basic auth to the Messages API", async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 201 });
    const provider = new TwilioSmsProvider(CONFIG, fetchImpl);
    const result = await provider.send("+15551234567", buildMfaSmsBody("123456"));

    expect(result).toEqual({ provider: "twilio", providerMessageSid: "SMtest123" });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://api.twilio.com/2010-04-01/Accounts/ACtest123/Messages.json");
    expect(calls[0].init.method).toBe("POST");
    const params = new URLSearchParams(calls[0].init.body);
    expect(params.get("To")).toBe("+15551234567");
    expect(params.get("From")).toBe("+15550000006");
    expect(params.get("Body")).toContain("123456");
    const expectedAuth = `Basic ${Buffer.from("ACtest123:test-auth-token").toString("base64")}`;
    expect(calls[0].init.headers.Authorization).toBe(expectedAuth);
  });

  it("rejects an invalid phone before any fetch", async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 201 });
    const provider = new TwilioSmsProvider(CONFIG, fetchImpl);
    await expect(provider.send("5551234567", buildMfaSmsBody("123456"))).rejects.toBeInstanceOf(SmsProviderError);
    expect(calls).toHaveLength(0);
  });

  it("fails closed on non-2xx without echoing the provider body", async () => {
    const { fetchImpl } = stubFetch({ ok: false, status: 401, body: { message: "secret-echo-123456" } });
    const provider = new TwilioSmsProvider(CONFIG, fetchImpl);
    const error = await provider.send("+15551234567", buildMfaSmsBody("123456")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SmsProviderError);
    expect((error as SmsProviderError).code).toBe("provider_error");
    expect((error as Error).message).not.toContain("secret-echo-123456");
    expect((error as Error).message).not.toContain("123456");
  });

  it("fails closed on timeout", async () => {
    const hangingFetch: SmsFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => {
          const error = new Error("aborted");
          error.name = "AbortError";
          reject(error);
        });
      });
    const provider = new TwilioSmsProvider({ ...CONFIG, timeoutMs: 10 }, hangingFetch);
    const error = await provider.send("+15551234567", buildMfaSmsBody("123456")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SmsProviderError);
    expect((error as SmsProviderError).code).toBe("timeout");
  });
});

describe("sendMfaVerificationSms", () => {
  it("sends an enrollment/verification code against the test provider", async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 201 });
    const result = await sendMfaVerificationSms({
      to: "+15551234567",
      code: "654321",
      config: CONFIG,
      fetchImpl,
      rateLimiter: createSmsSendRateLimiter(),
    });
    expect(result.provider).toBe("twilio");
    expect(calls).toHaveLength(1);
    expect(new URLSearchParams(calls[0].init.body).get("Body")).toContain("654321");
  });

  it("fails closed when unconfigured — no fetch, no fallback", async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 201 });
    const error = await sendMfaVerificationSms({
      to: "+15551234567",
      code: "654321",
      config: null,
      fetchImpl,
      rateLimiter: createSmsSendRateLimiter(),
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SmsProviderError);
    expect((error as SmsProviderError).code).toBe("unconfigured");
    expect(calls).toHaveLength(0);
  });

  it("rate-limits sends per destination number", async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 201 });
    const rateLimiter = createSmsSendRateLimiter({ limit: 2, windowMs: 60_000 });
    const send = () =>
      sendMfaVerificationSms({
        to: "+15551234567",
        code: "111111",
        config: CONFIG,
        fetchImpl,
        rateLimiter,
      });
    await send();
    await send();
    const error = await send().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(SmsProviderError);
    expect((error as SmsProviderError).code).toBe("rate_limited");
    expect(calls).toHaveLength(2);
  });

  it("rejects an invalid phone before consuming a rate-limit slot or fetching", async () => {
    const { calls, fetchImpl } = stubFetch({ ok: true, status: 201 });
    const error = await sendMfaVerificationSms({
      to: "5551234567",
      code: "111111",
      config: CONFIG,
      fetchImpl,
      rateLimiter: createSmsSendRateLimiter(),
    }).catch((e: unknown) => e);
    expect((error as SmsProviderError).code).toBe("invalid_phone");
    expect(calls).toHaveLength(0);
  });
});
