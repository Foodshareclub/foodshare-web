/**
 * Email Provider Tests
 *
 * Tests for _shared/email/email-service.ts
 * Tests provider selection, health checks, and circuit breaker integration.
 */

import {
  assert,
  assertEquals,
  assertExists,
  assertRejects,
  assertStringIncludes,
} from "@std/assert";
import type {
  EmailProvider,
  EmailProviderName,
  EmailType,
  ProviderHealth,
  SendEmailParams,
  SendEmailResult,
} from "../_shared/email/types.ts";
import { cache } from "../_shared/cache.ts";
import { resetSupabaseClient } from "../_shared/supabase.ts";

// =============================================================================
// Mock Email Provider
// =============================================================================

class MockEmailProvider implements EmailProvider {
  readonly name: EmailProviderName;
  private _configured: boolean;
  private _shouldFail: boolean;
  private _failMessage: string;
  private _throwOnSend: boolean;
  private _healthOverride: Partial<ProviderHealth> | undefined;
  sendCount = 0;
  calls: SendEmailParams[] = [];
  healthCalls = 0;

  constructor(
    name: EmailProviderName,
    options: {
      configured?: boolean;
      shouldFail?: boolean;
      failMessage?: string;
      throwOnSend?: boolean;
      health?: Partial<ProviderHealth>;
    } = {},
  ) {
    this.name = name;
    this._configured = options.configured ?? true;
    this._shouldFail = options.shouldFail ?? false;
    this._failMessage = options.failMessage ?? "Provider error";
    this._throwOnSend = options.throwOnSend ?? false;
    this._healthOverride = options.health;
  }

  setShouldFail(value: boolean): void {
    this._shouldFail = value;
  }

  isConfigured(): boolean {
    return this._configured;
  }

  async sendEmail(params: SendEmailParams): Promise<SendEmailResult> {
    this.sendCount++;
    this.calls.push(params);
    if (this._throwOnSend) {
      throw new Error(this._failMessage);
    }
    if (this._shouldFail) {
      return {
        success: false,
        provider: this.name,
        error: this._failMessage,
        latencyMs: 50,
        timestamp: Date.now(),
      };
    }
    return {
      success: true,
      provider: this.name,
      messageId: `msg_${this.name}_${this.sendCount}`,
      latencyMs: 100,
      timestamp: Date.now(),
    };
  }

  async checkHealth(): Promise<ProviderHealth> {
    this.healthCalls++;
    return {
      provider: this.name,
      status: this._configured ? (this._shouldFail ? "error" : "ok") : "unconfigured",
      healthScore: this._shouldFail ? 0 : 100,
      latencyMs: 50,
      message: this._shouldFail ? this._failMessage : "OK",
      configured: this._configured,
      lastChecked: Date.now(),
      ...this._healthOverride,
    };
  }

  getDebugInfo(): Record<string, unknown> {
    return { name: this.name, configured: this._configured };
  }
}

// =============================================================================
// Provider Selection Tests
// =============================================================================

Deno.test("email: first configured provider is used", async () => {
  const providers: MockEmailProvider[] = [
    new MockEmailProvider("resend"),
    new MockEmailProvider("brevo"),
  ];

  // Simulate the service selecting first configured provider
  const priority: EmailProviderName[] = ["resend", "brevo"];
  const selected = priority.find((name) => {
    const p = providers.find((p) => p.name === name);
    return p?.isConfigured();
  });

  assertEquals(selected, "resend");

  const provider = providers.find((p) => p.name === selected)!;
  const result = await provider.sendEmail({
    to: "test@example.com",
    subject: "Test",
    html: "<p>Hello</p>",
  });

  assertEquals(result.success, true);
  assertEquals(result.provider, "resend");
  assertEquals(provider.sendCount, 1);
  assertEquals(providers[1].sendCount, 0); // Brevo not called
});

Deno.test("email: skips unconfigured provider", async () => {
  const providers: MockEmailProvider[] = [
    new MockEmailProvider("resend", { configured: false }),
    new MockEmailProvider("brevo", { configured: true }),
  ];

  const priority: EmailProviderName[] = ["resend", "brevo"];
  const selected = priority.find((name) => {
    const p = providers.find((p) => p.name === name);
    return p?.isConfigured();
  });

  assertEquals(selected, "brevo");

  const provider = providers.find((p) => p.name === selected)!;
  const result = await provider.sendEmail({
    to: "test@example.com",
    subject: "Test",
    html: "<p>Hello</p>",
  });

  assertEquals(result.success, true);
  assertEquals(result.provider, "brevo");
});

// =============================================================================
// Failover Tests
// =============================================================================

Deno.test("email: first provider succeeds - no failover needed", async () => {
  const providers: MockEmailProvider[] = [
    new MockEmailProvider("resend"),
    new MockEmailProvider("brevo"),
  ];

  const result = await providers[0].sendEmail({
    to: "test@example.com",
    subject: "Test",
    html: "<p>Hello</p>",
  });

  assertEquals(result.success, true);
  assertEquals(result.provider, "resend");
  assertEquals(providers[0].sendCount, 1);
  assertEquals(providers[1].sendCount, 0);
});

Deno.test("email: first provider fails, second succeeds (failover logic)", async () => {
  const providers: MockEmailProvider[] = [
    new MockEmailProvider("resend", {
      shouldFail: true,
      failMessage: "API key expired",
    }),
    new MockEmailProvider("brevo"),
    new MockEmailProvider("mailersend"),
  ];

  // Simulate failover: try each in priority order until one succeeds
  const params: SendEmailParams = {
    to: "test@example.com",
    subject: "Test",
    html: "<p>Hello</p>",
  };

  let finalResult: SendEmailResult | null = null;
  for (const provider of providers) {
    if (!provider.isConfigured()) continue;
    const result = await provider.sendEmail(params);
    if (result.success) {
      finalResult = result;
      break;
    }
  }

  assertExists(finalResult);
  assertEquals(finalResult!.success, true);
  assertEquals(finalResult!.provider, "brevo");
  assertEquals(providers[0].sendCount, 1); // Resend tried but failed
  assertEquals(providers[1].sendCount, 1); // Brevo succeeded
  assertEquals(providers[2].sendCount, 0); // MailerSend not needed
});

Deno.test("email: all providers fail - returns last error", async () => {
  const providers: MockEmailProvider[] = [
    new MockEmailProvider("resend", {
      shouldFail: true,
      failMessage: "Resend down",
    }),
    new MockEmailProvider("brevo", {
      shouldFail: true,
      failMessage: "Brevo down",
    }),
    new MockEmailProvider("mailersend", {
      shouldFail: true,
      failMessage: "MailerSend down",
    }),
  ];

  const params: SendEmailParams = {
    to: "test@example.com",
    subject: "Test",
    html: "<p>Hello</p>",
  };

  const errors: string[] = [];
  let finalResult: SendEmailResult | null = null;
  for (const provider of providers) {
    if (!provider.isConfigured()) continue;
    const result = await provider.sendEmail(params);
    if (result.success) {
      finalResult = result;
      break;
    }
    errors.push(result.error || "Unknown error");
  }

  assertEquals(finalResult, null);
  assertEquals(errors.length, 3);
  assertEquals(errors[0], "Resend down");
  assertEquals(errors[1], "Brevo down");
  assertEquals(errors[2], "MailerSend down");
});

// =============================================================================
// Health Check Tests
// =============================================================================

Deno.test("email: provider health check - healthy provider", async () => {
  const provider = new MockEmailProvider("resend");
  const health = await provider.checkHealth();

  assertEquals(health.status, "ok");
  assertEquals(health.healthScore, 100);
  assertEquals(health.configured, true);
});

Deno.test("email: provider health check - failing provider", async () => {
  const provider = new MockEmailProvider("brevo", { shouldFail: true });
  const health = await provider.checkHealth();

  assertEquals(health.status, "error");
  assertEquals(health.healthScore, 0);
});

Deno.test("email: provider health check - unconfigured provider", async () => {
  const provider = new MockEmailProvider("aws_ses", { configured: false });
  const health = await provider.checkHealth();

  assertEquals(health.status, "unconfigured");
  assertEquals(health.configured, false);
});

// =============================================================================
// Circuit Breaker Integration Logic
// =============================================================================

Deno.test("email: circuit breaker opens after threshold failures", () => {
  // Simplified circuit breaker logic test
  const threshold = 5;
  let failures = 0;
  let state: "closed" | "open" = "closed";

  function recordFailure() {
    failures++;
    if (failures >= threshold) {
      state = "open";
    }
  }

  function isAvailable(): boolean {
    return state !== "open";
  }

  // First 4 failures - still closed
  for (let i = 0; i < 4; i++) {
    recordFailure();
    assertEquals(isAvailable(), true);
  }

  // 5th failure - opens circuit
  recordFailure();
  assertEquals(isAvailable(), false);
  assertEquals(state, "open");
});

// =============================================================================
// EmailService.sendEmail — real service, injected providers (2026-11-24 regression)
// =============================================================================

import { DEFAULT_EMAIL_CONFIG } from "../_shared/email/types.ts";
import {
  EmailService,
  getEmailService,
  resetEmailService,
} from "../_shared/email/email-service.ts";
import * as emailServiceModule from "../_shared/email/email-service.ts";

const PARAMS: SendEmailParams = { to: "user@example.com", subject: "Confirm", html: "<p>x</p>" };

function service(
  providers: MockEmailProvider[],
  config: Record<string, unknown> = {},
): EmailService {
  const set: Partial<Record<EmailProviderName, MockEmailProvider>> = {};
  for (const p of providers) set[p.name] = p;
  return new EmailService(config, set);
}

Deno.test("EmailService: a dead first provider fails over to the next configured one", async () => {
  const resend = new MockEmailProvider("resend", { shouldFail: true, failMessage: "HTTP 401" });
  const ses = new MockEmailProvider("aws_ses");
  const svc = service([resend, ses], {
    providerPriority: { ...DEFAULT_EMAIL_CONFIG.providerPriority, auth: ["resend", "aws_ses"] },
  });
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.success, true);
  assertEquals(result.provider, "aws_ses");
  assertEquals(resend.sendCount, 1);
  assertEquals(ses.sendCount, 1);
});

Deno.test("EmailService: stops at the first success", async () => {
  const ses = new MockEmailProvider("aws_ses");
  const resend = new MockEmailProvider("resend");
  const svc = service([ses, resend]);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.provider, "aws_ses");
  assertEquals(resend.sendCount, 0);
});

Deno.test("EmailService: skips unconfigured providers", async () => {
  const ses = new MockEmailProvider("aws_ses", { configured: false });
  const resend = new MockEmailProvider("resend");
  const svc = service([ses, resend]);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.provider, "resend");
  assertEquals(ses.sendCount, 0);
});

Deno.test("EmailService: all providers fail -> failure listing every attempt", async () => {
  const svc = service([
    new MockEmailProvider("aws_ses", { shouldFail: true, failMessage: "throttled" }),
    new MockEmailProvider("resend", { shouldFail: true, failMessage: "HTTP 401" }),
  ]);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.success, false);
  assertEquals(result.error, "All providers failed (aws_ses: throttled; resend: HTTP 401)");
});

Deno.test("EmailService: nothing configured -> 'No email provider configured'", async () => {
  const svc = service([new MockEmailProvider("aws_ses", { configured: false })]);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.success, false);
  assertEquals(result.error, "No email provider configured");
});

Deno.test("EmailService: an open circuit is skipped while another provider is available", async () => {
  const resend = new MockEmailProvider("resend", { shouldFail: true });
  const ses = new MockEmailProvider("aws_ses");
  const svc = service([resend, ses], {
    circuitBreakerThreshold: 2,
    providerPriority: { ...DEFAULT_EMAIL_CONFIG.providerPriority, auth: ["resend", "aws_ses"] },
  });
  await svc.sendEmail(PARAMS, "auth");
  await svc.sendEmail(PARAMS, "auth"); // resend circuit now open
  await svc.sendEmail(PARAMS, "auth");
  assertEquals(resend.sendCount, 2, "open circuit must not be retried");
  assertEquals(ses.sendCount, 3);
});

Deno.test("EmailService: every circuit open -> still tries rather than refusing", async () => {
  const ses = new MockEmailProvider("aws_ses", { shouldFail: true });
  const svc = service([ses], { circuitBreakerThreshold: 1 });
  await svc.sendEmail(PARAMS, "auth");
  await svc.sendEmail(PARAMS, "auth");
  assertEquals(ses.sendCount, 2);
});

Deno.test("EmailService: SES is first for every email type by default", () => {
  for (const [type, order] of Object.entries(DEFAULT_EMAIL_CONFIG.providerPriority)) {
    assertEquals(order[0], "aws_ses", `${type} must try SES first`);
    assertEquals(new Set(order).size, 4, `${type} keeps all four providers as failover`);
  }
});

// =============================================================================
// EmailService: extended coverage (plan t_a2d3b4cf, comment 8997)
// =============================================================================

function ensureNoSupabaseEnv(): void {
  Deno.env.delete("SUPABASE_URL");
  Deno.env.delete("SUPABASE_SERVICE_ROLE_KEY");
  resetSupabaseClient();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

Deno.test("EmailService.sendEmail: applies default from/fromName when omitted", async () => {
  const resend = new MockEmailProvider("resend");
  const svc = service([resend]);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.success, true);
  assertEquals(resend.calls.length, 1);
  assertEquals(resend.calls[0].from, DEFAULT_EMAIL_CONFIG.defaultFromEmail);
  assertEquals(resend.calls[0].fromName, DEFAULT_EMAIL_CONFIG.defaultFromName);
});

Deno.test("EmailService.sendEmail: explicit from/fromName override defaults", async () => {
  const resend = new MockEmailProvider("resend");
  const svc = service([resend]);
  await svc.sendEmail({ ...PARAMS, from: "me@example.com", fromName: "Me" }, "auth");
  assertEquals(resend.calls[0].from, "me@example.com");
  assertEquals(resend.calls[0].fromName, "Me");
});

Deno.test("EmailService.sendEmail: single-provider failure returns last error verbatim", async () => {
  const svc = service([
    new MockEmailProvider("resend", { shouldFail: true, failMessage: "only failure" }),
  ]);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.success, false);
  assertEquals(result.error, "only failure");
});

Deno.test("EmailService.sendEmail: unknown emailType falls back to notification priority", async () => {
  const ses = new MockEmailProvider("aws_ses", { configured: false });
  const resend = new MockEmailProvider("resend");
  const svc = service([ses, resend]);
  const result = await svc.sendEmail(PARAMS, "bogus" as EmailType);
  assertEquals(result.success, true);
  assertEquals(result.provider, "resend");
  assertEquals(ses.sendCount, 0);
});

Deno.test("EmailService.sendEmail: circuitBreakerEnabled:false retries an open circuit", async () => {
  const resend = new MockEmailProvider("resend", { shouldFail: true });
  const svc = service([resend], { circuitBreakerEnabled: false, circuitBreakerThreshold: 1 });
  await svc.sendEmail(PARAMS, "auth");
  await svc.sendEmail(PARAMS, "auth");
  assertEquals(resend.sendCount, 2);
});

Deno.test("EmailService.sendEmail: half-open circuit retries after reset window", async () => {
  const resend = new MockEmailProvider("resend", { shouldFail: true });
  const svc = service([resend], { circuitBreakerThreshold: 1, circuitBreakerResetMs: 5 });
  await svc.sendEmail(PARAMS, "auth");
  assertEquals(resend.sendCount, 1);
  await sleep(10);
  await svc.sendEmail(PARAMS, "auth");
  assertEquals(resend.sendCount, 2);
});

Deno.test("EmailService.sendEmail: success resets recorded failures", async () => {
  const resend = new MockEmailProvider("resend", { shouldFail: true });
  const svc = service([resend], { circuitBreakerThreshold: 3 });
  await svc.sendEmail(PARAMS, "auth");
  resend.setShouldFail(false);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.success, true);
  const status = await svc.getStatus();
  assertEquals(status.circuits.resend.failures, 0);
  assertEquals(status.circuits.resend.state, "closed");
});

Deno.test("EmailService.sendEmail: throwing provider propagates and records no circuit failure", async () => {
  const resend = new MockEmailProvider("resend", { throwOnSend: true, failMessage: "boom" });
  const ses = new MockEmailProvider("aws_ses");
  const svc = service([resend, ses], {
    providerPriority: { ...DEFAULT_EMAIL_CONFIG.providerPriority, auth: ["resend", "aws_ses"] },
  });
  await assertRejects(() => svc.sendEmail(PARAMS, "auth"), Error, "boom");
  assertEquals(resend.sendCount, 1);
  assertEquals(ses.sendCount, 0);
  const status = await svc.getStatus();
  assertEquals(status.circuits.resend, undefined);
});

Deno.test("EmailService.sendEmail: empty to/subject pass through unvalidated", async () => {
  const resend = new MockEmailProvider("resend");
  const svc = service([resend]);
  const result = await svc.sendEmail({ to: "", subject: "", html: "<p>x</p>" }, "auth");
  assertEquals(result.success, true);
  assertEquals(resend.calls[0].to, "");
  assertEquals(resend.calls[0].subject, "");
});

Deno.test("EmailService.sendEmailWithProvider: unknown name returns not-found", async () => {
  const svc = service([new MockEmailProvider("resend")]);
  const result = await svc.sendEmailWithProvider(PARAMS, "brevo");
  assertEquals(result.success, false);
  assertEquals(result.error, "Provider brevo not found");
  assertEquals(result.latencyMs, 0);
});

Deno.test("EmailService.sendEmailWithProvider: unconfigured returns not-configured", async () => {
  const brevo = new MockEmailProvider("brevo", { configured: false });
  const svc = service([brevo]);
  const result = await svc.sendEmailWithProvider(PARAMS, "brevo");
  assertEquals(result.success, false);
  assertEquals(result.error, "Provider brevo not configured");
  assertEquals(result.latencyMs, 0);
  assertEquals(brevo.sendCount, 0);
});

Deno.test("EmailService.sendEmailWithProvider: success passes through with defaults and records success", async () => {
  ensureNoSupabaseEnv();
  const resend = new MockEmailProvider("resend");
  const svc = service([resend]);
  const result = await svc.sendEmailWithProvider(PARAMS, "resend");
  assertEquals(result.success, true);
  assertEquals(result.provider, "resend");
  assertEquals(result.messageId, "msg_resend_1");
  assertEquals(resend.calls[0].from, DEFAULT_EMAIL_CONFIG.defaultFromEmail);
  assertEquals(resend.calls[0].fromName, DEFAULT_EMAIL_CONFIG.defaultFromName);
  const status = await svc.getStatus();
  assertEquals(status.circuits.resend.state, "closed");
  assertEquals(status.circuits.resend.failures, 0);
});

Deno.test("EmailService.sendEmailWithProvider: failure opens circuit so sendEmail skips it", async () => {
  const resend = new MockEmailProvider("resend", { shouldFail: true, failMessage: "down" });
  const ses = new MockEmailProvider("aws_ses");
  const svc = service([resend, ses], {
    circuitBreakerThreshold: 1,
    providerPriority: { ...DEFAULT_EMAIL_CONFIG.providerPriority, auth: ["resend", "aws_ses"] },
  });
  const direct = await svc.sendEmailWithProvider(PARAMS, "resend");
  assertEquals(direct.success, false);
  const result = await svc.sendEmail(PARAMS, "auth");
  assertEquals(result.provider, "aws_ses");
  assertEquals(resend.sendCount, 1);
});

Deno.test("EmailService.checkAllHealth: caches within TTL and forceRefresh re-invokes", async () => {
  const resend = new MockEmailProvider("resend");
  const ses = new MockEmailProvider("aws_ses");
  const svc = service([resend, ses]);
  const first = await svc.checkAllHealth();
  assertEquals(first.length, 2);
  assertEquals(resend.healthCalls, 1);
  assertEquals(ses.healthCalls, 1);
  await svc.checkAllHealth();
  assertEquals(resend.healthCalls, 1);
  assertEquals(ses.healthCalls, 1);
  await svc.checkAllHealth(true);
  assertEquals(resend.healthCalls, 2);
  assertEquals(ses.healthCalls, 2);
});

Deno.test("EmailService.checkAllHealth: empty provider set returns []", async () => {
  const svc = service([]);
  assertEquals(await svc.checkAllHealth(), []);
});

Deno.test("EmailService.getBestProvider: adjacent priorities tie-break by healthScore", async () => {
  const ses = new MockEmailProvider("aws_ses", { health: { healthScore: 50 } });
  const resend = new MockEmailProvider("resend", { health: { healthScore: 99 } });
  const svc = service([ses, resend], {
    providerPriority: {
      ...DEFAULT_EMAIL_CONFIG.providerPriority,
      notification: ["aws_ses", "resend", "brevo", "mailersend"],
    },
  });
  assertEquals(await svc.getBestProvider("notification"), "resend");
});

Deno.test("EmailService.getBestProvider: adjacent pair is decided by score, not first priority", async () => {
  const svc = service([
    new MockEmailProvider("aws_ses", { health: { healthScore: 50 } }),
    new MockEmailProvider("brevo", { health: { healthScore: 60 } }),
    new MockEmailProvider("mailersend", { health: { healthScore: 99 } }),
    new MockEmailProvider("resend", { health: { healthScore: 70 } }),
  ], {
    providerPriority: {
      ...DEFAULT_EMAIL_CONFIG.providerPriority,
      notification: ["aws_ses", "brevo", "mailersend", "resend"],
    },
  });
  // Pairwise-adjacent comparator: brevo (idx 1, score 60) beats aws_ses
  // (idx 0, score 50) on the adjacent score rule, so brevo wins overall
  // even though aws_ses is first in priority. Pinned actual behaviour.
  assertEquals(await svc.getBestProvider("notification"), "brevo");
});

Deno.test("EmailService.getBestProvider: excludes error and unconfigured, null when all excluded", async () => {
  const bad = service([
    new MockEmailProvider("aws_ses", { health: { status: "error", healthScore: 0 } }),
    new MockEmailProvider("resend"),
  ]);
  assertEquals(await bad.getBestProvider("notification"), "resend");
  const unconfigured = service([
    new MockEmailProvider("aws_ses", { configured: false, health: { configured: false } }),
    new MockEmailProvider("resend"),
  ]);
  assertEquals(await unconfigured.getBestProvider("notification"), "resend");
  const none = service([
    new MockEmailProvider("aws_ses", { health: { status: "error", healthScore: 0 } }),
    new MockEmailProvider("resend", { health: { status: "error", healthScore: 0 } }),
  ]);
  assertEquals(await none.getBestProvider("notification"), null);
});

Deno.test("EmailService.getBestProvider: unknown emailType uses hardcoded fallback priority", async () => {
  const svc = service([
    new MockEmailProvider("aws_ses", { health: { healthScore: 100 } }),
    new MockEmailProvider("resend", { health: { healthScore: 50 } }),
  ]);
  // Fallback list is [resend, brevo, mailersend, aws_ses]: resend wins on
  // non-adjacent priority despite aws_ses having the higher score.
  assertEquals(await svc.getBestProvider("bogus" as EmailType), "resend");
});

Deno.test("EmailService.getStatus: merged config and open circuit after threshold failure", async () => {
  const resend = new MockEmailProvider("resend", { shouldFail: true });
  const svc = service([resend], { defaultFromName: "Custom", circuitBreakerThreshold: 1 });
  await svc.sendEmail(PARAMS, "auth");
  const status = await svc.getStatus();
  assertEquals(status.config.defaultFromName, "Custom");
  assertEquals(status.config.defaultFromEmail, DEFAULT_EMAIL_CONFIG.defaultFromEmail);
  assertEquals(status.config.circuitBreakerThreshold, 1);
  assertEquals(status.circuits.resend.state, "open");
  assertEquals(status.circuits.resend.failures, 1);
  assertEquals(status.providers.length, 1);
});

Deno.test("EmailService.getDebugInfo: keys are injected names with provider debug data", () => {
  const resend = new MockEmailProvider("resend");
  const ses = new MockEmailProvider("aws_ses", { configured: false });
  const svc = service([resend, ses]);
  const info = svc.getDebugInfo();
  assertEquals(Object.keys(info).sort(), ["aws_ses", "resend"]);
  assertEquals(info.resend, { name: "resend", configured: true });
  assertEquals(info.aws_ses, { name: "aws_ses", configured: false });
});

Deno.test("EmailService.getProvider: returns injected fake, undefined when absent", () => {
  const resend = new MockEmailProvider("resend");
  const svc = service([resend]);
  assertEquals(svc.getProvider("resend"), resend);
  assertEquals(svc.getProvider("brevo"), undefined);
});

Deno.test("EmailService.getConfiguredProviders: only configured, in insertion order", () => {
  const svc = service([
    new MockEmailProvider("aws_ses", { configured: false }),
    new MockEmailProvider("resend"),
    new MockEmailProvider("brevo", { configured: false }),
    new MockEmailProvider("mailersend"),
  ]);
  assertEquals(svc.getConfiguredProviders().map((p) => p.name), ["resend", "mailersend"]);
});

Deno.test("EmailService.singleton: getEmailService returns one instance until reset", async () => {
  try {
    resetEmailService();
    const first = getEmailService({ defaultFromName: "First" });
    const second = getEmailService({ defaultFromName: "Second" });
    assertEquals(second, first);
    assertEquals((await first.getStatus()).config.defaultFromName, "First");
    resetEmailService();
    const third = getEmailService();
    assert(third !== first);
  } finally {
    resetEmailService();
  }
});

Deno.test("EmailService re-exports: provider classes and factories are functions", () => {
  for (
    const name of [
      "ResendProvider",
      "BrevoProvider",
      "AWSSESProvider",
      "MailerSendProvider",
      "createResendProvider",
      "createBrevoProvider",
      "createAWSSESProvider",
      "createMailerSendProvider",
    ] as const
  ) {
    assertEquals(typeof emailServiceModule[name], "function", name);
  }
});

Deno.test("EmailService.initializeProviders: no injected map builds unconfigured real providers", () => {
  // Run under env -u for provider secrets so isConfigured() is false.
  const svc = new EmailService();
  assertExists(svc.getProvider("resend"));
  assertExists(svc.getProvider("aws_ses"));
  assertEquals(svc.getConfiguredProviders(), []);
});

Deno.test("EmailService.isDbTemplatesEnabled: true when USE_DB_TEMPLATES unset", () => {
  const svc = service([new MockEmailProvider("resend")]);
  assertEquals(svc.isDbTemplatesEnabled(), true);
});

Deno.test("EmailService.getTemplateCacheStats: size reflects seeded cache", () => {
  cache.clear();
  try {
    cache.set("email_template:probe", { slug: "probe" }, 5 * 60 * 1000);
    const stats = service([new MockEmailProvider("resend")]).getTemplateCacheStats();
    assertEquals(stats.size, 1);
    assertEquals(typeof stats.hitRate, "string");
  } finally {
    cache.clear();
  }
});

function seedTemplate(slug: string, overrides: Record<string, unknown> = {}): void {
  cache.set(`email_template:${slug}`, {
    id: "tpl-1",
    slug,
    name: slug,
    category: "test",
    subject: "Hi {{ name }} ({{ user.name }}) {{ .name }} {{ missing }} {{ count }}",
    html_content: "<p>{{ greeting }} {{ extra }}</p>",
    text_content: "Text {{ name }}",
    variables: [
      { name: "name", type: "string", required: true },
      { name: "greeting", type: "string", required: false, default: "Hello" },
      { name: "count", type: "number", required: false, default: 0 },
    ],
    metadata: {},
    version: 3,
    ...overrides,
  }, 5 * 60 * 1000);
}

Deno.test("EmailService.sendTemplateEmail: cache-hit renders nested, defaults, extras, metadata", async () => {
  cache.clear();
  try {
    seedTemplate("greeting-test");
    const resend = new MockEmailProvider("resend");
    const svc = service([resend]);
    const result = await svc.sendTemplateEmail({
      to: "ada@example.com",
      slug: "greeting-test",
      variables: { name: "Ada", user: { name: "Nested Ada" }, count: 42, extra: "E!" },
    });
    assertEquals(result.success, true);
    assertEquals(resend.calls.length, 1);
    // The first {{...}} pass consumes {{ .name }} via getNestedValue(".name")
    // (leading empty segment -> undefined), so Go-style dot access renders
    // empty here; missing also renders empty. Pinned actual behaviour.
    assertEquals(resend.calls[0].subject, "Hi Ada (Nested Ada)   42");
    assertStringIncludes(resend.calls[0].html, "Hello");
    assertStringIncludes(resend.calls[0].html, "E!");
    assertEquals(resend.calls[0].text, "Text Ada");
    assertEquals(resend.calls[0].metadata?.template_slug, "greeting-test");
    assertEquals(resend.calls[0].metadata?.template_version, "3");
  } finally {
    cache.clear();
  }
});

Deno.test("EmailService.sendTemplateEmail: input beats schema default for greeting", async () => {
  cache.clear();
  try {
    seedTemplate("greeting-test");
    const resend = new MockEmailProvider("resend");
    const svc = service([resend]);
    await svc.sendTemplateEmail({
      to: "ada@example.com",
      slug: "greeting-test",
      variables: { name: "Ada", greeting: "Hey", count: 1, extra: "X" },
    });
    assertStringIncludes(resend.calls[0].html, "Hey");
    assert(!resend.calls[0].html.includes("Hello"));
  } finally {
    cache.clear();
  }
});

Deno.test("EmailService.sendTemplateEmail: null text_content sends undefined text", async () => {
  cache.clear();
  try {
    seedTemplate("no-text", { text_content: null });
    const resend = new MockEmailProvider("resend");
    const svc = service([resend]);
    const result = await svc.sendTemplateEmail({
      to: "ada@example.com",
      slug: "no-text",
      variables: { name: "Ada" },
    });
    assertEquals(result.success, true);
    assertEquals(resend.calls[0].text, undefined);
  } finally {
    cache.clear();
  }
});

async function fallbackCase(
  slug: string,
  variables: Record<string, unknown>,
): Promise<
  { result: Awaited<ReturnType<EmailService["sendTemplateEmail"]>>; resend: MockEmailProvider }
> {
  ensureNoSupabaseEnv();
  cache.clear();
  const resend = new MockEmailProvider("resend");
  const svc = service([resend]);
  const result = await svc.sendTemplateEmail({ to: "ada@example.com", slug, variables });
  return { result, resend };
}

function assertFallbackRender(
  slug: string,
  result: { success: boolean },
  resend: MockEmailProvider,
): void {
  assertEquals(result.success, true);
  assertEquals(resend.calls.length, 1);
  assert(resend.calls[0].subject.length > 0);
  assert(resend.calls[0].html.length > 0);
  assertEquals(resend.calls[0].metadata?.template_slug, slug);
  assertEquals(resend.calls[0].metadata?.template_source, "fallback");
}

Deno.test("EmailService.sendTemplateEmail fallback: welcome defaults name to there", async () => {
  const { result, resend } = await fallbackCase("welcome", {});
  assertFallbackRender("welcome", result, resend);
  assertStringIncludes(resend.calls[0].html, "There");
});

Deno.test("EmailService.sendTemplateEmail fallback: email-verification includes verifyUrl", async () => {
  const { result, resend } = await fallbackCase("email-verification", {
    name: "Ada",
    verifyUrl: "https://example.com/verify?token=abc",
  });
  assertFallbackRender("email-verification", result, resend);
  assertStringIncludes(resend.calls[0].html, "https://example.com/verify?token=abc");
});

Deno.test("EmailService.sendTemplateEmail fallback: password-reset defaults expiresIn to 1 hour", async () => {
  const { result, resend } = await fallbackCase("password-reset", {
    name: "Ada",
    resetUrl: "https://example.com/reset?token=xyz",
  });
  assertFallbackRender("password-reset", result, resend);
  assertStringIncludes(resend.calls[0].html, "1 hour");
});

Deno.test("EmailService.sendTemplateEmail fallback: chat-notification renders", async () => {
  const { result, resend } = await fallbackCase("chat-notification", {
    recipientName: "Ada",
    senderName: "Bob",
    messagePreview: "hi there",
    chatUrl: "https://example.com/chat/1",
  });
  assertFallbackRender("chat-notification", result, resend);
  assertStringIncludes(resend.calls[0].html, "Bob");
});

Deno.test("EmailService.sendTemplateEmail fallback: new-listing-nearby renders", async () => {
  const { result, resend } = await fallbackCase("new-listing-nearby", {
    recipientName: "Ada",
    listingTitle: "Apples",
    listingUrl: "https://example.com/listing/1",
  });
  assertFallbackRender("new-listing-nearby", result, resend);
  assertStringIncludes(resend.calls[0].html, "Apples");
});

Deno.test("EmailService.sendTemplateEmail fallback: feedback-alert renders", async () => {
  const { result, resend } = await fallbackCase("feedback-alert", {
    feedbackId: "fb-1",
    feedbackType: "bug",
    subject: "Broken thing",
    message: "It broke",
  });
  assertFallbackRender("feedback-alert", result, resend);
});

Deno.test("EmailService.sendTemplateEmail fallback: unknown slug errors without calling provider", async () => {
  const { result, resend } = await fallbackCase("no-such-slug", {});
  assertEquals(result.success, false);
  assertEquals(result.error, "No fallback template available for slug: no-such-slug");
  assertEquals(result.provider, "resend");
  assertEquals(result.latencyMs, 0);
  assertEquals(resend.sendCount, 0);
});

Deno.test("EmailService.sendTemplateEmail: USE_DB_TEMPLATES=false reimport falls back without Supabase", async () => {
  ensureNoSupabaseEnv();
  cache.clear();
  const prev = Deno.env.get("USE_DB_TEMPLATES");
  Deno.env.set("USE_DB_TEMPLATES", "false");
  try {
    // Non-literal specifier: TS cannot resolve a query-suffixed module,
    // and a literal import would fail the typecheck-baseline gate.
    const specifier: string = "../_shared/email/email-service.ts?flag=0";
    const mod = await import(specifier);
    const resend = new MockEmailProvider("resend");
    const svc = new mod.EmailService({}, { resend });
    assertEquals(svc.isDbTemplatesEnabled(), false);
    const result = await svc.sendTemplateEmail({
      to: "ada@example.com",
      slug: "welcome",
      variables: { name: "Ada" },
    });
    assertEquals(result.success, true);
    assertEquals(resend.calls[0].metadata?.template_source, "fallback");
  } finally {
    if (prev === undefined) Deno.env.delete("USE_DB_TEMPLATES");
    else Deno.env.set("USE_DB_TEMPLATES", prev);
    cache.clear();
  }
});
