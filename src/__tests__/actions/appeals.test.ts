/**
 * Contract tests for the appeals action envelope (src/app/actions/appeals.ts).
 *
 * The appeals form is public by design (T&S playbook P1): the action validates
 * input, attaches a best-effort session hint, and forwards to the edge
 * (api-v1-appeals) — which is the real enforcement point. These tests pin the
 * envelope contract the caller sees:
 *
 *  - schema: valid input -> { success: true, data }; malformed input ->
 *    VALIDATION_ERROR envelope naming the field, with the edge never touched.
 *  - auth: an absent or broken session never blocks the appeal (appellant_user_id
 *    stays undefined); a verified session rides along as a moderator hint only.
 *  - error paths: edge failures surface the edge's user-facing message in the
 *    failure envelope; the honeypot field is rejected and never forwarded.
 */
import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { ActionResult } from "@/lib/errors";

type EdgeBody = Record<string, unknown>;

interface CapturedCall {
  endpoint: string;
  options: { method?: string; skipAuth?: boolean; body?: EdgeBody };
}

const state = {
  calls: [] as CapturedCall[],
  session: { user: null as { id: string } | null } as { user: { id: string } | null } | null,
  sessionThrows: false,
  edgeResult: { success: true as boolean, data: { id: "appeal-1" } } as {
    success: boolean;
    data?: { id: string };
    error?: { code: string; message: string };
  },
};

const apiCallMock = mock(async (endpoint: string, options: Record<string, unknown>) => {
  state.calls.push({
    endpoint,
    options: {
      method: options.method as string,
      skipAuth: options.skipAuth as boolean,
      body: options.body as EdgeBody,
    },
  });
  if (state.edgeResult.success) {
    return { success: true, data: state.edgeResult.data };
  }
  return { success: false, error: state.edgeResult.error };
});

const createClientMock = mock(async () => {
  if (state.sessionThrows) {
    throw new Error("session plumbing unavailable");
  }
  return {
    auth: {
      getUser: async () => ({ data: { user: state.session?.user ?? null }, error: null }),
    },
  };
});

mock.module("@/lib/api/client", () => ({ apiCall: apiCallMock }));
mock.module("@/lib/supabase/server", () => ({ createClient: createClientMock }));

const { submitAppeal } = await import("@/app/actions/appeals");

const validAppeal = {
  action_type: "account_closure" as const,
  message: "My account was closed in error, please review the decision.",
};

beforeEach(() => {
  state.calls = [];
  state.session = null;
  state.sessionThrows = false;
  state.edgeResult = { success: true, data: { id: "appeal-1" } };
  apiCallMock.mockClear();
  createClientMock.mockClear();
});

function lastBody(): EdgeBody {
  expect(state.calls).toHaveLength(1);
  return state.calls[0].options.body ?? {};
}

describe("submitAppeal — schema (input validation)", () => {
  it("returns the success envelope with the edge payload on valid input", async () => {
    const result = await submitAppeal(validAppeal);
    expect(result).toEqual({ success: true, data: { id: "appeal-1" } });
    expect(Object.keys(result)).toEqual(["success", "data"]);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0].endpoint).toBe("api-v1-appeals");
    expect(state.calls[0].options.method).toBe("POST");
  });

  it("rejects an unknown action_type with a VALIDATION_ERROR naming the field", async () => {
    const result = await submitAppeal({ ...validAppeal, action_type: "not_a_type" as never });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(result.error.message).toBe("Validation failed");
      expect(result.error.details).toMatchObject({ action_type: ["Invalid appeal type"] });
    }
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it("rejects a message shorter than 10 characters", async () => {
    const result = await submitAppeal({ ...validAppeal, message: "short" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(result.error.details).toMatchObject({
        message: ["Tell us a little more (at least 10 characters)"],
      });
    }
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it("rejects a message longer than 2000 characters", async () => {
    const result = await submitAppeal({ ...validAppeal, message: "x".repeat(2001) });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(Object.keys(result.error.details as object)).toContain("message");
    }
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it("rejects a malformed contact_email", async () => {
    const result = await submitAppeal({ ...validAppeal, contact_email: "not-an-email" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(result.error.details).toMatchObject({ contact_email: ["Enter a valid email address"] });
    }
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it("rejects an oversized reference_id", async () => {
    const result = await submitAppeal({ ...validAppeal, reference_id: "r".repeat(201) });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(Object.keys(result.error.details as object)).toContain("reference_id");
    }
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it("keeps every malformed input away from the edge", async () => {
    const malformed: unknown[] = [
      {},
      { action_type: "suspension" },
      { action_type: "suspension", message: "short" },
      { action_type: "suspension", message: "x".repeat(2001) },
      { action_type: "suspension", message: validAppeal.message, contact_email: "nope" },
      { action_type: "suspension", message: validAppeal.message, reference_id: "r".repeat(201) },
      { action_type: "suspension", message: validAppeal.message, website: "http://spam.example" },
    ];
    for (const input of malformed) {
      const result: ActionResult<{ id: string }> = await submitAppeal(input as never);
      expect(result.success).toBe(false);
      if (!result.success) expect(result.error.code).toBe("VALIDATION_ERROR");
    }
    expect(apiCallMock).not.toHaveBeenCalled();
  });
});

describe("submitAppeal — auth (public form, best-effort session)", () => {
  it("submits anonymously when there is no session", async () => {
    state.session = null;
    const result = await submitAppeal(validAppeal);
    expect(result.success).toBe(true);
    expect(lastBody().appellant_user_id).toBeUndefined();
  });

  it("submits anonymously when session lookup fails (broken session plumbing)", async () => {
    state.sessionThrows = true;
    const result = await submitAppeal(validAppeal);
    expect(result.success).toBe(true);
    expect(lastBody().appellant_user_id).toBeUndefined();
    expect(apiCallMock).toHaveBeenCalledTimes(1);
  });

  it("attaches a verified session id as a moderator hint when a session exists", async () => {
    state.session = { user: { id: "user-42" } };
    const result = await submitAppeal(validAppeal);
    expect(result.success).toBe(true);
    expect(lastBody().appellant_user_id).toBe("user-42");
  });

  it("calls the public edge endpoint without client auth", async () => {
    await submitAppeal(validAppeal);
    expect(state.calls[0].endpoint).toBe("api-v1-appeals");
    expect(state.calls[0].options.skipAuth).toBe(true);
  });
});

describe("submitAppeal — honeypot", () => {
  it("rejects a filled honeypot field before the edge sees it", async () => {
    const result = await submitAppeal({ ...validAppeal, website: "http://bot.example" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.code).toBe("VALIDATION_ERROR");
      expect(result.error.details).toMatchObject({ website: ["Invalid appeal submission"] });
    }
    expect(apiCallMock).not.toHaveBeenCalled();
  });

  it("never forwards the honeypot field in the edge body", async () => {
    await submitAppeal({ ...validAppeal, website: "" });
    expect("website" in lastBody()).toBe(false);
    expect(Object.keys(lastBody()).sort()).toEqual(
      ["action_type", "appellant_user_id", "contact_email", "message", "reference_id"].sort(),
    );
  });
});

describe("submitAppeal — error paths (edge failure)", () => {
  it("surfaces the edge's user-facing message in the failure envelope", async () => {
    state.edgeResult = {
      success: false,
      error: { code: "RATE_LIMITED", message: "Too many appeals. Please try again later." },
    };
    const result = await submitAppeal(validAppeal);
    expect(result.success).toBe(false);
    if (!result.success) {
      // withErrorHandling preserves Error messages so the caller sees the real
      // edge reason (validation, rate limit) rather than a generic one.
      expect(result.error.message).toBe("Too many appeals. Please try again later.");
      expect(result.error.code).toBe("INTERNAL_ERROR");
      expect(Object.keys(result)).toEqual(["success", "error"]);
      // The factory materializes `details` as an explicit (undefined) key; the
      // contract is that code and message are present and the message survives.
      expect(Object.keys(result.error)).toEqual(expect.arrayContaining(["code", "message"]));
    }
  });

  it("returns the failure envelope shape on edge failure, never a throw", async () => {
    state.edgeResult = {
      success: false,
      error: { code: "VALIDATION_ERROR", message: "Appeal reference not found" },
    };
    const result = await submitAppeal(validAppeal);
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(typeof result.error.message).toBe("string");
      expect(typeof result.error.code).toBe("string");
    }
  });
});
