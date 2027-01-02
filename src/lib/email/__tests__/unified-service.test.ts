/**
 * Unit tests for `src/lib/email/unified-service.ts`.
 *
 * All external seams are mocked at the module boundary the SUT actually
 * uses: the four provider classes (dynamic `import()`), `./vault`, and
 * `@/lib/supabase/server` (`createClient` -> `rpc` / `from().insert()`).
 * `isValidEmail` and `toEmailProvider` stay real. No network, env secrets,
 * or production code is touched; dummy keys only.
 *
 * Isolation notes (module globals in the SUT):
 * - `pendingQuotaChecks` is keyed by minute: every test runs under a
 *   distinct `setSystemTime` minute, so health fetches never leak.
 * - `metricsBuffer` is global: non-metrics tests use `enableMetrics: false`
 *   unless metrics are the subject; the metrics describe drains the buffer
 *   (50-send flush) before each test and uses fake timers only there.
 *
 * Known-unreachable branches (not contorted into coverage, per plan):
 * `selectProvider` healthScore < 20 (both health producers hardcode 100),
 * `getProvider` default throw, `selectProvider` fallback priority (all
 * EmailType values are keys of PROVIDER_PRIORITY).
 */
import { afterEach, beforeEach, describe, expect, it, jest, mock, setSystemTime, spyOn } from "bun:test";

import type { EmailSecrets } from "../vault";
import type {
  EmailAddress,
  EmailContent,
  EmailProvider,
  EmailType,
  SendEmailRequest,
  SendEmailResponse,
} from "../types";

// ---------------------------------------------------------------------------
// Provider stubs (registered via mock.module before the SUT import)
// ---------------------------------------------------------------------------

interface ProviderState {
  instances: unknown[];
  sendCalls: SendEmailRequest[];
  sendImpl: (request: SendEmailRequest) => Promise<SendEmailResponse>;
  available: boolean;
}

function makeProviderState(provider: EmailProvider): ProviderState {
  return {
    instances: [],
    sendCalls: [],
    sendImpl: async () => ({
      success: true,
      provider,
      messageId: `msg-${provider}`,
    }),
    available: true,
  };
}

const resendState = makeProviderState("resend");
const brevoState = makeProviderState("brevo");
const mailersendState = makeProviderState("mailersend");
const awsSesState = makeProviderState("aws_ses");

function createStubProvider(provider: EmailProvider, state: ProviderState) {
  return class StubProvider {
    constructor(public config: unknown) {
      state.instances.push(config);
    }
    async sendEmail(request: SendEmailRequest): Promise<SendEmailResponse> {
      state.sendCalls.push(request);
      return state.sendImpl(request);
    }
    async isAvailable(): Promise<boolean> {
      return state.available;
    }
  };
}

const ResendProvider = createStubProvider("resend", resendState);
const BrevoProvider = createStubProvider("brevo", brevoState);
const MailerSendProvider = createStubProvider("mailersend", mailersendState);
const AWSSESProvider = createStubProvider("aws_ses", awsSesState);

// ---------------------------------------------------------------------------
// Supabase stub (mutable rpc / insert handlers, call logs)
// ---------------------------------------------------------------------------

interface RpcCall {
  name: string;
  args?: Record<string, unknown>;
}
interface InsertCall {
  table: string;
  row: Record<string, unknown>;
}
type RpcResult = { data: unknown; error: unknown };

const rpcCalls: RpcCall[] = [];
const insertCalls: InsertCall[] = [];
const rpcState: {
  handler: (name: string, args?: Record<string, unknown>) => Promise<RpcResult>;
} = {
  handler: async () => ({ data: null, error: null }),
};
const insertState: {
  impl: (table: string, row: Record<string, unknown>) => Promise<RpcResult>;
} = {
  impl: async () => ({ data: null, error: null }),
};

const supabaseStub = {
  rpc: async (name: string, args?: Record<string, unknown>): Promise<RpcResult> => {
    rpcCalls.push(args === undefined ? { name } : { name, args });
    return rpcState.handler(name, args);
  },
  from: (table: string) => ({
    insert: async (row: Record<string, unknown>): Promise<RpcResult> => {
      insertCalls.push({ table, row });
      return insertState.impl(table, row);
    },
  }),
};

// ---------------------------------------------------------------------------
// Vault stub
// ---------------------------------------------------------------------------

const vaultState: { impl: () => Promise<EmailSecrets> } = {
  impl: async () => fullSecrets(),
};

function fullSecrets(): EmailSecrets {
  return {
    resendApiKey: "test-resend",
    brevoApiKey: "test-brevo",
    mailersendApiKey: "test-mailersend",
    awsAccessKeyId: "test-aws-id",
    awsSecretAccessKey: "test-aws-secret",
    awsRegion: "us-east-1",
    motherDuckToken: null,
    facebookAppId: null,
  };
}

// ---------------------------------------------------------------------------
// Mock registration (must precede the SUT import)
// ---------------------------------------------------------------------------

mock.module("../providers/resend", () => ({ ResendProvider }));
mock.module("../providers/brevo", () => ({ BrevoProvider }));
mock.module("../providers/mailersend", () => ({ MailerSendProvider }));
mock.module("../providers/aws-ses", () => ({ AWSSESProvider }));
mock.module("../vault", () => ({
  getEmailSecrets: async () => vaultState.impl(),
}));
mock.module("@/lib/supabase/server", () => ({
  createClient: async () => supabaseStub,
}));

const { UnifiedEmailService, createUnifiedEmailService } = await import("../unified-service");

// ---------------------------------------------------------------------------
// Fixtures / helpers
// ---------------------------------------------------------------------------

type ServiceConfig = ConstructorParameters<typeof UnifiedEmailService>[0];
type ServiceInstance = InstanceType<typeof UnifiedEmailService>;

const DEFAULT_FROM = { email: "default@example.com", name: "Default Sender" };

function allProviders(): ServiceConfig["providers"] {
  return {
    resend: {
      apiKey: "test-resend",
      fromEmail: "resend@example.com",
      fromName: "Resend Sender",
    },
    brevo: {
      apiKey: "test-brevo",
      fromEmail: "brevo@example.com",
      fromName: "Brevo Sender",
    },
    mailersend: {
      apiKey: "test-mailersend",
      fromEmail: "ms@example.com",
      fromName: "MailerSend Sender",
    },
    aws_ses: {
      region: "us-east-1",
      accessKeyId: "test-aws-id",
      secretAccessKey: "test-aws-secret",
      fromEmail: "ses@example.com",
    },
  };
}

function makeConfig(
  partial: Partial<ServiceConfig> & {
    providers?: ServiceConfig["providers"];
  } = {},
): ServiceConfig {
  return {
    providers: allProviders(),
    defaultFrom: DEFAULT_FROM,
    enableMetrics: false,
    ...partial,
  };
}

function makeService(partial?: Partial<ServiceConfig> & { providers?: ServiceConfig["providers"] }): ServiceInstance {
  return new UnifiedEmailService(makeConfig(partial));
}

function makeRequest(
  overrides: {
    content?: Partial<EmailContent>;
    options?: Partial<SendEmailRequest["options"]>;
    emailType?: EmailType;
    skipSuppressionCheck?: boolean;
  } = {},
): SendEmailRequest {
  return {
    content: {
      subject: "Hello",
      html: "<p>Hello</p>",
      text: "Hello",
      ...overrides.content,
    },
    options: {
      to: { email: "user@example.com" },
      from: { email: "sender@example.com", name: "Sender" },
      ...overrides.options,
    },
    emailType: overrides.emailType ?? "auth",
    ...(overrides.skipSuppressionCheck !== undefined ? { skipSuppressionCheck: overrides.skipSuppressionCheck } : {}),
  };
}

function healthRow(provider: EmailProvider, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    provider,
    daily_remaining: 100,
    monthly_remaining: 3000,
    is_available: true,
    ...overrides,
  };
}

function defaultHealthRows(): Record<string, unknown>[] {
  return ["resend", "brevo", "mailersend", "aws_ses"].map((p) => healthRow(p as EmailProvider));
}

async function defaultRpc(name: string): Promise<RpcResult> {
  if (name === "is_email_suppressed") return { data: false, error: null };
  if (name === "get_comprehensive_quota_status") return { data: defaultHealthRows(), error: null };
  return { data: null, error: null };
}

function setHealthRows(rows: Record<string, unknown>[]): void {
  rpcState.handler = async (name) =>
    name === "get_comprehensive_quota_status" ? { data: rows, error: null } : defaultRpc(name);
}

function rpcCount(name: string): number {
  return rpcCalls.filter((c) => c.name === name).length;
}

async function flushMicrotasks(rounds = 12): Promise<void> {
  for (let i = 0; i < rounds; i++) await Promise.resolve();
}

type ConsoleSpy = { mock: { calls: unknown[][] }; mockRestore: () => void };
let errorSpy: ConsoleSpy;
let warnSpy: ConsoleSpy;

const BASE_TIME = Date.parse("2031-01-01T00:00:00Z");
let minuteCounter = 0;

beforeEach(() => {
  // Two-minute spacing: tests may advance +60s mid-test (new-minute cases);
  // the gap minute must never collide with the next test's base minute.
  minuteCounter += 2;
  setSystemTime(BASE_TIME + minuteCounter * 60_000);
  for (const state of [resendState, brevoState, mailersendState, awsSesState]) {
    state.instances = [];
    state.sendCalls = [];
    state.available = true;
    state.sendImpl = async () => ({
      success: true,
      provider: "resend",
      messageId: "msg-default",
    });
  }
  resendState.sendImpl = async () => ({
    success: true,
    provider: "resend",
    messageId: "msg-resend",
  });
  brevoState.sendImpl = async () => ({
    success: true,
    provider: "brevo",
    messageId: "msg-brevo",
  });
  mailersendState.sendImpl = async () => ({
    success: true,
    provider: "mailersend",
    messageId: "msg-mailersend",
  });
  awsSesState.sendImpl = async () => ({
    success: true,
    provider: "aws_ses",
    messageId: "msg-aws_ses",
  });
  rpcCalls.length = 0;
  insertCalls.length = 0;
  rpcState.handler = defaultRpc;
  insertState.impl = async () => ({ data: null, error: null });
  vaultState.impl = async () => fullSecrets();
  errorSpy = spyOn(console, "error").mockImplementation(() => {}) as unknown as ConsoleSpy;
  warnSpy = spyOn(console, "warn").mockImplementation(() => {}) as unknown as ConsoleSpy;
});

afterEach(() => {
  errorSpy.mockRestore();
  warnSpy.mockRestore();
});

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

describe("sendEmail validation", () => {
  it("rejects an invalid string recipient before any rpc or provider call", async () => {
    const result = await makeService().sendEmail(makeRequest({ options: { to: { email: "not-an-email" } } }));
    expect(result).toEqual({
      success: false,
      provider: "brevo",
      error: "Invalid email address format: not-an-email",
    });
    expect(rpcCalls).toHaveLength(0);
    expect(resendState.sendCalls).toHaveLength(0);
  });

  it("uses the first array element for validation (invalid first, valid second)", async () => {
    const result = await makeService().sendEmail(
      makeRequest({
        options: { to: [{ email: "bad" }, { email: "user@example.com" }] },
      }),
    );
    expect(result.success).toBe(false);
    expect(result.error).toBe("Invalid email address format: bad");
    expect(rpcCalls).toHaveLength(0);
  });

  it("rejects an address longer than 254 chars and accepts exactly 254", async () => {
    const tooLong = `${"a".repeat(250)}@b.co`; // 255 chars
    const atLimit = `${"a".repeat(249)}@b.co`; // 254 chars
    expect(tooLong.length).toBe(255);
    expect(atLimit.length).toBe(254);
    const rejected = await makeService().sendEmail(makeRequest({ options: { to: { email: tooLong } } }));
    expect(rejected.success).toBe(false);
    expect(rejected.error).toBe(`Invalid email address format: ${tooLong}`);
    const accepted = await makeService().sendEmail(makeRequest({ options: { to: { email: atLimit } } }));
    expect(accepted.success).toBe(true);
    expect(accepted.provider).toBe("resend");
  });

  it("empty-array to lands in the catch-all without throwing", async () => {
    const result = await makeService().sendEmail(makeRequest({ options: { to: [] } }));
    expect(result.success).toBe(false);
    expect(result.provider).toBe("brevo");
    expect(typeof result.error).toBe("string");
    expect(errorSpy.mock.calls.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Suppression
// ---------------------------------------------------------------------------

describe("sendEmail suppression", () => {
  it("blocks a suppressed address and never touches a provider", async () => {
    rpcState.handler = async (name) =>
      name === "is_email_suppressed" ? { data: true, error: null } : defaultRpc(name);
    const result = await makeService().sendEmail(makeRequest());
    expect(result).toEqual({
      success: false,
      provider: "brevo",
      error: "Email address is on suppression list",
      suppressed: true,
    });
    expect(rpcCalls).toContainEqual({
      name: "is_email_suppressed",
      args: { p_email: "user@example.com" },
    });
    expect(rpcCount("get_comprehensive_quota_status")).toBe(0);
    expect(resendState.sendCalls).toHaveLength(0);
  });

  it("skipSuppressionCheck bypasses the suppression rpc entirely", async () => {
    const result = await makeService().sendEmail(makeRequest({ skipSuppressionCheck: true }));
    expect(result.success).toBe(true);
    expect(rpcCount("is_email_suppressed")).toBe(0);
    expect(resendState.sendCalls).toHaveLength(1);
  });

  it("fails open when the suppression rpc returns an error", async () => {
    rpcState.handler = async (name) =>
      name === "is_email_suppressed" ? { data: null, error: new Error("db down") } : defaultRpc(name);
    const result = await makeService().sendEmail(makeRequest());
    expect(result.success).toBe(true);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("Suppression check failed"))).toBe(true);
  });

  it("fails open when the suppression rpc throws", async () => {
    rpcState.handler = async (name) => {
      if (name === "is_email_suppressed") throw new Error("rpc exploded");
      return defaultRpc(name);
    };
    const result = await makeService().sendEmail(makeRequest());
    expect(result.success).toBe(true);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("Suppression check error"))).toBe(true);
  });

  it("treats truthy non-true suppression data as not suppressed", async () => {
    rpcState.handler = async (name) => (name === "is_email_suppressed" ? { data: 1, error: null } : defaultRpc(name));
    const result = await makeService().sendEmail(makeRequest());
    expect(result.success).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Provider selection via health rows
// ---------------------------------------------------------------------------

describe("sendEmail provider selection", () => {
  it("prefers resend when all providers are healthy", async () => {
    const result = await makeService().sendEmail(makeRequest());
    expect(result).toEqual({
      success: true,
      provider: "resend",
      messageId: "msg-resend",
    });
    expect(resendState.sendCalls).toHaveLength(1);
    expect(brevoState.sendCalls).toHaveLength(0);
  });

  it("falls back to brevo when resend is unavailable", async () => {
    setHealthRows([healthRow("resend", { is_available: false }), healthRow("brevo")]);
    const result = await makeService().sendEmail(makeRequest());
    expect(result.provider).toBe("brevo");
    expect(resendState.sendCalls).toHaveLength(0);
    expect(brevoState.sendCalls).toHaveLength(1);
  });

  it("falls back to brevo when resend daily quota is exhausted", async () => {
    setHealthRows([healthRow("resend", { daily_remaining: 0 }), healthRow("brevo")]);
    const result = await makeService().sendEmail(makeRequest());
    expect(result.provider).toBe("brevo");
  });

  it("falls back to brevo when resend monthly quota is exhausted", async () => {
    setHealthRows([healthRow("resend", { monthly_remaining: 0 }), healthRow("brevo")]);
    const result = await makeService().sendEmail(makeRequest());
    expect(result.provider).toBe("brevo");
  });

  it("skips resend when unconfigured, even with a healthy row", async () => {
    const providers = allProviders();
    delete providers.resend;
    const result = await makeService({ providers }).sendEmail(makeRequest());
    expect(result.provider).toBe("brevo");
  });

  it("skips a provider with no health row", async () => {
    setHealthRows([healthRow("brevo")]);
    const result = await makeService().sendEmail(makeRequest());
    expect(result.provider).toBe("brevo");
  });

  it("falls through to mailersend, then aws_ses, in priority order", async () => {
    setHealthRows([
      healthRow("resend", { is_available: false }),
      healthRow("brevo", { is_available: false }),
      healthRow("mailersend"),
    ]);
    expect((await makeService().sendEmail(makeRequest())).provider).toBe("mailersend");
    // Health is cached per minute: move to a new minute so the new rows apply.
    setSystemTime(BASE_TIME + minuteCounter * 60_000 + 60_000);
    setHealthRows([
      healthRow("resend", { is_available: false }),
      healthRow("brevo", { is_available: false }),
      healthRow("mailersend", { is_available: false }),
      healthRow("aws_ses"),
    ]);
    expect((await makeService().sendEmail(makeRequest())).provider).toBe("aws_ses");
    expect(awsSesState.instances).toHaveLength(1);
  });

  it("queues for retry when every provider is unavailable", async () => {
    setHealthRows(defaultHealthRows().map((r) => ({ ...r, is_available: false })));
    const result = await makeService().sendEmail(makeRequest());
    expect(result).toEqual({
      success: false,
      provider: "brevo",
      error: "Queued for retry: All providers unavailable",
      messageId: "queued",
    });
    expect(insertCalls).toHaveLength(1);
  });

  it("queues for retry when no provider is configured", async () => {
    const result = await makeService({ providers: {} }).sendEmail(makeRequest());
    expect(result.success).toBe(false);
    expect(result.messageId).toBe("queued");
    expect(insertCalls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Health coalescing
// ---------------------------------------------------------------------------

describe("health coalescing", () => {
  it("two concurrent sends share exactly one quota fetch", async () => {
    const svc = makeService();
    const [first, second] = await Promise.all([svc.sendEmail(makeRequest()), svc.sendEmail(makeRequest())]);
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(rpcCount("get_comprehensive_quota_status")).toBe(1);
  });

  it("sequential sends in the same minute reuse the cached health fetch", async () => {
    const svc = makeService();
    await svc.sendEmail(makeRequest());
    await svc.sendEmail(makeRequest());
    expect(rpcCount("get_comprehensive_quota_status")).toBe(1);
  });

  it("a new minute re-queries health", async () => {
    const svc = makeService();
    await svc.sendEmail(makeRequest());
    setSystemTime(BASE_TIME + minuteCounter * 60_000 + 60_000);
    await svc.sendEmail(makeRequest());
    expect(rpcCount("get_comprehensive_quota_status")).toBe(2);
  });
});

// ---------------------------------------------------------------------------
// Lazy provider instantiation + request enrichment
// ---------------------------------------------------------------------------

describe("lazy provider + enrichment", () => {
  it("constructs the selected provider once across two sends", async () => {
    const svc = makeService();
    await svc.sendEmail(makeRequest());
    await svc.sendEmail(makeRequest());
    expect(resendState.instances).toHaveLength(1);
    expect(resendState.sendCalls).toHaveLength(2);
    expect(resendState.instances[0]).toMatchObject({
      apiKey: "test-resend",
      fromEmail: "resend@example.com",
    });
  });

  it("applies defaultFrom when the request has no from", async () => {
    const request = makeRequest();
    delete (request.options as { from?: EmailAddress }).from;
    await makeService().sendEmail(request);
    expect(resendState.sendCalls[0]?.options.from).toEqual(DEFAULT_FROM);
  });

  it("preserves an explicit from and drops skipSuppressionCheck from the forwarded request", async () => {
    const result = await makeService().sendEmail(
      makeRequest({
        skipSuppressionCheck: true,
        options: { from: { email: "explicit@example.com", name: "Explicit" } },
      }),
    );
    expect(result.success).toBe(true);
    const forwarded = resendState.sendCalls[0];
    expect(forwarded?.options.from).toEqual({
      email: "explicit@example.com",
      name: "Explicit",
    });
    expect("skipSuppressionCheck" in (forwarded as object)).toBe(false);
    expect(forwarded?.content.subject).toBe("Hello");
    expect(forwarded?.emailType).toBe("auth");
  });
});

// ---------------------------------------------------------------------------
// Health fetch (observed through getHealthStatus)
// ---------------------------------------------------------------------------

describe("health fetch mapping", () => {
  it("maps explicit row values, pinning healthScore 100 and avgLatencyMs 500", async () => {
    setHealthRows([
      {
        provider: "resend",
        daily_remaining: 42,
        monthly_remaining: 1000,
        is_available: false,
      },
    ]);
    const status = await makeService().getHealthStatus();
    expect(status.providers).toEqual([
      {
        provider: "resend",
        healthScore: 100,
        quotaRemaining: 42,
        monthlyQuotaRemaining: 1000,
        avgLatencyMs: 500,
        isAvailable: false,
      },
    ]);
  });

  it("defaults missing row fields via ??, preserving an explicit 0", async () => {
    setHealthRows([{ provider: "brevo" }, healthRow("resend", { daily_remaining: 0, monthly_remaining: 0 })]);
    const status = await makeService().getHealthStatus();
    const brevo = status.providers.find((p: { provider: EmailProvider }) => p.provider === "brevo");
    const resend = status.providers.find((p: { provider: EmailProvider }) => p.provider === "resend");
    expect(brevo).toMatchObject({
      quotaRemaining: 300,
      monthlyQuotaRemaining: 9000,
      isAvailable: true,
    });
    expect(resend).toMatchObject({
      quotaRemaining: 0,
      monthlyQuotaRemaining: 0,
    });
  });

  it("coerces an unknown provider string to resend", async () => {
    setHealthRows([
      {
        provider: "postmark",
        daily_remaining: 7,
        monthly_remaining: 70,
        is_available: true,
      },
    ]);
    const status = await makeService().getHealthStatus();
    expect(status.providers).toHaveLength(1);
    expect(status.providers[0]).toMatchObject({
      provider: "resend",
      quotaRemaining: 7,
      monthlyQuotaRemaining: 70,
    });
  });

  it("empty data returns defaults with isAvailable from configuration", async () => {
    setHealthRows([]);
    const status = await makeService().getHealthStatus();
    expect(status.providers).toHaveLength(4);
    expect(status.providers.find((p: { provider: EmailProvider }) => p.provider === "resend")).toMatchObject({
      healthScore: 100,
      quotaRemaining: 100,
      monthlyQuotaRemaining: 3000,
      isAvailable: true,
    });
    const providers = allProviders();
    delete providers.resend;
    // New minute: the previous getHealthStatus cached its fetch for this minute.
    setSystemTime(BASE_TIME + minuteCounter * 60_000 + 60_000);
    const partial = await makeService({ providers }).getHealthStatus();
    expect(partial.providers.find((p: { provider: EmailProvider }) => p.provider === "resend")?.isAvailable).toBe(
      false,
    );
    expect(partial.providers.find((p: { provider: EmailProvider }) => p.provider === "brevo")?.isAvailable).toBe(true);
  });

  it("null data returns defaults", async () => {
    rpcState.handler = async (name) =>
      name === "get_comprehensive_quota_status" ? { data: null, error: null } : defaultRpc(name);
    const status = await makeService().getHealthStatus();
    expect(status.providers).toHaveLength(4);
  });

  it("rpc error falls back to defaults with a warning", async () => {
    rpcState.handler = async (name) =>
      name === "get_comprehensive_quota_status" ? { data: null, error: new Error("quota db down") } : defaultRpc(name);
    const status = await makeService().getHealthStatus();
    expect(status.providers).toHaveLength(4);
    expect(status.providers[0]?.healthScore).toBe(100);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("Health fetch failed"))).toBe(true);
  });

  it("rpc throw falls back to defaults with a warning", async () => {
    rpcState.handler = async (name) => {
      if (name === "get_comprehensive_quota_status") throw new Error("quota exploded");
      return defaultRpc(name);
    };
    const status = await makeService().getHealthStatus();
    expect(status.providers).toHaveLength(4);
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("Health fetch failed"))).toBe(true);
  });
});

describe("getHealthStatus shape", () => {
  it("returns four providers, buffer size, and a parseable timestamp", async () => {
    // metricsBuffer is module-global: drain residue left by metrics tests
    // when --randomize runs them first (flush fires at 50 entries).
    const drain = makeService({ enableMetrics: true });
    for (let i = 0; i < 60; i++) {
      await drain.sendEmail(makeRequest());
      if ((await drain.getHealthStatus()).metricsBufferSize === 0) break;
    }
    const status = await makeService().getHealthStatus();
    expect(status.providers).toHaveLength(4);
    expect(status.metricsBufferSize).toBe(0);
    expect(Number.isNaN(Date.parse(status.timestamp))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Retry queue
// ---------------------------------------------------------------------------

describe("queueForRetry", () => {
  function forceQueue(): ServiceInstance {
    setHealthRows([]);
    return makeService({ providers: {} });
  }

  it("inserts the exact queue payload and reports queued", async () => {
    const result = await forceQueue().sendEmail(makeRequest());
    expect(result).toEqual({
      success: false,
      provider: "brevo",
      error: "Queued for retry: All providers unavailable",
      messageId: "queued",
    });
    expect(insertCalls).toEqual([
      {
        table: "email_queue",
        row: {
          recipient_email: "user@example.com",
          email_type: "auth",
          template_name: "auth-notification",
          template_data: {
            subject: "Hello",
            html: "<p>Hello</p>",
            text: "Hello",
          },
          status: "pending",
          max_attempts: 5,
        },
      },
    ]);
  });

  it("queues under the first address when to is an array", async () => {
    await forceQueue().sendEmail(
      makeRequest({
        options: {
          to: [{ email: "first@example.com" }, { email: "second@example.com" }],
        },
      }),
    );
    expect(insertCalls[0]?.row.recipient_email).toBe("first@example.com");
  });

  it("reports Failed to queue when the insert rejects", async () => {
    insertState.impl = async () => {
      throw new Error("insert boom");
    };
    const result = await forceQueue().sendEmail(makeRequest());
    expect(result).toEqual({
      success: false,
      provider: "brevo",
      error: "Failed to queue: insert boom",
    });
  });

  it("pins the quirk: an insert result error (no throw) still reports queued", async () => {
    insertState.impl = async () => ({
      data: null,
      error: new Error("ignored"),
    });
    const result = await forceQueue().sendEmail(makeRequest());
    expect(result.success).toBe(false);
    expect(result.messageId).toBe("queued");
    expect(result.error).toBe("Queued for retry: All providers unavailable");
  });
});

// ---------------------------------------------------------------------------
// Catch-all error propagation
// ---------------------------------------------------------------------------

describe("sendEmail catch-all", () => {
  it("propagates a provider Error message and logs it", async () => {
    resendState.sendImpl = async () => {
      throw new Error("boom");
    };
    const result = await makeService().sendEmail(makeRequest());
    expect(result).toEqual({
      success: false,
      provider: "brevo",
      error: "boom",
    });
    expect(errorSpy.mock.calls.length).toBeGreaterThan(0);
  });

  it("maps a non-Error throw to Unknown error", async () => {
    resendState.sendImpl = async () => {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      throw "string failure";
    };
    const result = await makeService().sendEmail(makeRequest());
    expect(result).toEqual({
      success: false,
      provider: "brevo",
      error: "Unknown error",
    });
  });

  it("pins the quirk: error paths report provider brevo even when only resend is configured", async () => {
    resendState.sendImpl = async () => {
      throw new Error("boom");
    };
    const providers = allProviders();
    delete providers.brevo;
    delete providers.mailersend;
    delete providers.aws_ses;
    const result = await makeService({ providers }).sendEmail(makeRequest());
    expect(result.provider).toBe("brevo");
    expect(result.error).toBe("boom");
  });
});

// ---------------------------------------------------------------------------
// Metrics (fake timers confined to this describe)
// ---------------------------------------------------------------------------

describe("metrics", () => {
  beforeEach(async () => {
    jest.useFakeTimers();
    // Drain any module-global metricsBuffer left by earlier tests: send
    // until the public buffer size reads 0 (the >=50 push flushes it).
    // Fixed-size batches preserve a leftover residue, so loop on the
    // observable size instead.
    const drain = makeService({ enableMetrics: true });
    for (let i = 0; i < 60; i++) {
      await drain.sendEmail(makeRequest());
      if ((await drain.getHealthStatus()).metricsBufferSize === 0) break;
    }
    await flushMicrotasks();
    rpcCalls.length = 0;
    insertCalls.length = 0;
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("buffers one metric after a successful send when metrics are enabled", async () => {
    const svc = makeService({ enableMetrics: true });
    await svc.sendEmail(makeRequest());
    const status = await svc.getHealthStatus();
    expect(status.metricsBufferSize).toBe(1);
  });

  it("records nothing when enableMetrics is false", async () => {
    const svc = makeService({ enableMetrics: false });
    await svc.sendEmail(makeRequest());
    expect((await svc.getHealthStatus()).metricsBufferSize).toBe(0);
  });

  it("flushes immediately at 50 entries with a well-shaped batch", async () => {
    const svc = makeService({ enableMetrics: true });
    for (let i = 0; i < 50; i++) await svc.sendEmail(makeRequest());
    await flushMicrotasks();
    const batches = rpcCalls.filter((c) => c.name === "batch_record_email_metrics");
    expect(batches).toHaveLength(1);
    const payload = JSON.parse(String(batches[0]?.args?.p_metrics)) as Array<Record<string, unknown>>;
    expect(payload).toHaveLength(50);
    expect(payload[0]).toMatchObject({ provider: "resend", success: true });
    expect(typeof payload[0]?.latencyMs).toBe("number");
    expect(typeof payload[0]?.timestamp).toBe("number");
    expect((await svc.getHealthStatus()).metricsBufferSize).toBe(0);
  });

  it("flushes on the 10s timer and does not flush twice", async () => {
    const svc = makeService({ enableMetrics: true });
    await svc.sendEmail(makeRequest());
    jest.advanceTimersByTime(10_000);
    await flushMicrotasks();
    expect(rpcCount("batch_record_email_metrics")).toBe(1);
    expect((await svc.getHealthStatus()).metricsBufferSize).toBe(0);
    jest.advanceTimersByTime(10_000);
    await flushMicrotasks();
    expect(rpcCount("batch_record_email_metrics")).toBe(1);
  });

  it("drops the batch with a warning when the flush rpc throws", async () => {
    rpcState.handler = async (name) => {
      if (name === "batch_record_email_metrics") throw new Error("metrics db down");
      return defaultRpc(name);
    };
    const svc = makeService({ enableMetrics: true });
    await svc.sendEmail(makeRequest());
    jest.advanceTimersByTime(10_000);
    await flushMicrotasks();
    expect(warnSpy.mock.calls.some((c) => String(c[0]).includes("Metrics flush failed"))).toBe(true);
    expect((await svc.getHealthStatus()).metricsBufferSize).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Factory: createUnifiedEmailService
// ---------------------------------------------------------------------------

describe("createUnifiedEmailService", () => {
  const savedWindow = (globalThis as Record<string, unknown>).window;
  const savedFrom = process.env.EMAIL_FROM;
  const savedFromName = process.env.EMAIL_FROM_NAME;

  beforeEach(() => {
    delete (globalThis as Record<string, unknown>).window;
    delete process.env.EMAIL_FROM;
    delete process.env.EMAIL_FROM_NAME;
  });

  afterEach(() => {
    if (savedWindow !== undefined) (globalThis as Record<string, unknown>).window = savedWindow;
    else delete (globalThis as Record<string, unknown>).window;
    if (savedFrom === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = savedFrom;
    if (savedFromName === undefined) delete process.env.EMAIL_FROM_NAME;
    else process.env.EMAIL_FROM_NAME = savedFromName;
  });

  it("rejects when window is present", async () => {
    (globalThis as Record<string, unknown>).window = {};
    await expect(createUnifiedEmailService()).rejects.toThrow("UnifiedEmailService must only be used server-side");
  });

  it("builds a working service from full secrets, selecting resend", async () => {
    const svc = await createUnifiedEmailService();
    const result = await svc.sendEmail(makeRequest());
    expect(result).toEqual({
      success: true,
      provider: "resend",
      messageId: "msg-resend",
    });
    expect(resendState.instances[0]).toMatchObject({ apiKey: "test-resend" });
  });

  it("requires both AWS keys: access key alone leaves aws_ses unconfigured", async () => {
    vaultState.impl = async () => ({
      ...fullSecrets(),
      resendApiKey: null,
      brevoApiKey: null,
      mailersendApiKey: null,
      awsSecretAccessKey: null,
    });
    const svc = await createUnifiedEmailService();
    const result = await svc.sendEmail(makeRequest());
    expect(result.messageId).toBe("queued");
    expect(insertCalls).toHaveLength(1);
  });

  it("uses EMAIL_FROM / EMAIL_FROM_NAME env for the default from", async () => {
    process.env.EMAIL_FROM = "env@example.com";
    process.env.EMAIL_FROM_NAME = "Env Sender";
    const svc = await createUnifiedEmailService();
    const request = makeRequest();
    delete (request.options as { from?: EmailAddress }).from;
    await svc.sendEmail(request);
    expect(resendState.sendCalls[0]?.options.from).toEqual({
      email: "env@example.com",
      name: "Env Sender",
    });
  });

  it("falls back to contact@foodshare.club / FoodShare when env is unset", async () => {
    const svc = await createUnifiedEmailService();
    const request = makeRequest();
    delete (request.options as { from?: EmailAddress }).from;
    await svc.sendEmail(request);
    expect(resendState.sendCalls[0]?.options.from).toEqual({
      email: "contact@foodshare.club",
      name: "FoodShare",
    });
  });

  it("propagates a getEmailSecrets rejection", async () => {
    vaultState.impl = async () => {
      throw new Error("vault down");
    };
    await expect(createUnifiedEmailService()).rejects.toThrow("vault down");
  });
});
