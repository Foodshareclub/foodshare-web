import { afterEach, describe, expect, it } from "bun:test";
import {
  AUTH_PROBE_PATH,
  DATABASE_PROBE_PATH,
  STORAGE_PROBE_PATH,
  isTemplateValue,
  probe,
} from "@/lib/health/estate-probe";

/**
 * The estate probe primitives that /api/health reads through.
 *
 * The route-level tests pin the aggregation; these pin the probe itself:
 * what counts as up, what a timeout looks like, what rides on the caller's
 * signal, and which configured values are the templates' examples rather
 * than configuration.
 */

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

function stubFetch(answer: (url: string, init?: RequestInit) => Response | Promise<Response>) {
  const stub = {
    asked: [] as { url: string; init?: RequestInit }[],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      stub.asked.push({ url: href, init });
      return answer(href, init);
    }) as unknown as typeof fetch,
  };
  return stub;
}

/** A fetch that only settles when the abort signal fires (or after `delayMs`). */
function hangingFetch(delayMs = 2000) {
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => resolve(new Response("", { status: 200 })), delayMs);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(init.signal?.reason ?? new Error("aborted"));
      });
    });
  }) as unknown as typeof fetch;
}

describe("probe path constants", () => {
  it("probes the product view's row, not a column named 1", () => {
    expect(DATABASE_PROBE_PATH).toBe("/rest/v1/posts_with_location?select=id&limit=1");
  });

  it("probes auth and storage behind their services", () => {
    expect(AUTH_PROBE_PATH).toBe("/auth/v1/health");
    expect(STORAGE_PROBE_PATH).toBe("/storage/v1/status");
  });
});

describe("probe state mapping", () => {
  it("a 2xx answer is up, with the elapsed time measured", async () => {
    globalThis.fetch = stubFetch(() => new Response("", { status: 204 })).fetch;
    const result = await probe("https://api.example/rest/v1/x");
    expect(result.state).toBe("up");
    expect(typeof result.ms).toBe("number");
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  it("measures the elapsed time of an answer that takes a while", async () => {
    globalThis.fetch = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return new Response("", { status: 200 });
    }) as unknown as typeof fetch;
    const result = await probe("https://api.example/x");
    expect(result.state).toBe("up");
    expect(result.ms).toBeGreaterThanOrEqual(10);
  });

  it("a non-2xx answer is down", async () => {
    globalThis.fetch = stubFetch(() => new Response("nope", { status: 500 })).fetch;
    expect((await probe("https://api.example/x")).state).toBe("down");
  });

  it("a fetch that throws is down, not an exception", async () => {
    globalThis.fetch = stubFetch(() => {
      throw new Error("ECONNREFUSED");
    }).fetch;
    const result = await probe("https://api.example/x");
    expect(result.state).toBe("down");
    expect(result.ms).toBeGreaterThanOrEqual(0);
  });

  it("a rejection that is not an Error is still down", async () => {
    globalThis.fetch = (() => Promise.reject("boom")) as unknown as typeof fetch;
    expect((await probe("https://api.example/x")).state).toBe("down");
  });
});

describe("probe timeout", () => {
  it("a service that does not answer within the timeout is down", async () => {
    // The stub only settles when the abort signal fires, so a probe whose
    // timeout did not work would hang until the 2s resolve below.
    globalThis.fetch = hangingFetch(2000);
    const started = Date.now();
    const result = await probe("https://api.example/slow", {}, 50);
    expect(result.state).toBe("down");
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it("an already-aborted caller signal makes the probe answer down immediately", async () => {
    const controller = new AbortController();
    controller.abort();
    let sawAbortedSignal = false;
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      sawAbortedSignal = init?.signal?.aborted === true;
      throw init?.signal?.reason ?? new Error("aborted");
    }) as unknown as typeof fetch;

    const result = await probe("https://api.example/x", { signal: controller.signal }, 5000);
    expect(sawAbortedSignal).toBe(true);
    expect(result.state).toBe("down");
  });

  it("a caller signal aborted mid-flight stops the probe", async () => {
    const controller = new AbortController();
    globalThis.fetch = hangingFetch(5000);
    setTimeout(() => controller.abort(), 30);
    const result = await probe("https://api.example/x", { signal: controller.signal }, 5000);
    expect(result.state).toBe("down");
  });
});

describe("probe request shape", () => {
  it("forces no-store and passes the caller's headers through", async () => {
    const stub = stubFetch(() => new Response("", { status: 200 }));
    globalThis.fetch = stub.fetch;
    await probe("https://api.example/x", {
      headers: { apikey: "k", Authorization: "***" },
      cache: "force-cache",
    });
    const sent = stub.asked[0];
    expect(sent?.url).toBe("https://api.example/x");
    // A health probe must never be served from cache, whatever the caller asked for.
    expect(sent?.init?.cache).toBe("no-store");
    expect((sent?.init?.headers as Record<string, string> | undefined)?.apikey).toBe("k");
  });

  it("always gives fetch an abort signal, even without a caller signal", async () => {
    const stub = stubFetch(() => new Response("", { status: 200 }));
    globalThis.fetch = stub.fetch;
    await probe("https://api.example/x");
    expect(stub.asked[0]?.init?.signal).toBeInstanceOf(AbortSignal);
    expect(stub.asked[0]?.init?.signal?.aborted).toBe(false);
  });
});

describe("isTemplateValue", () => {
  it("missing and blank values are not template values", () => {
    expect(isTemplateValue(null)).toBe(false);
    expect(isTemplateValue(undefined)).toBe(false);
    expect(isTemplateValue("")).toBe(false);
    expect(isTemplateValue("   ")).toBe(false);
  });

  it("example hostnames from the templates are template values", () => {
    expect(isTemplateValue("https://your-instance.upstash.io")).toBe(true);
    expect(isTemplateValue("https://your-upstash.example.com")).toBe(true);
    expect(isTemplateValue("YOUR-PROJECT.supabase.co")).toBe(true);
    expect(isTemplateValue("  your-service.example.com  ")).toBe(true);
  });

  it("real configuration is not a template value", () => {
    expect(isTemplateValue("https://api.foodshare.club")).toBe(false);
    expect(isTemplateValue("prod-anon-key-9f2")).toBe(false);
    expect(isTemplateValue("your")).toBe(false);
    expect(isTemplateValue("yourx-instance")).toBe(false);
  });
});
