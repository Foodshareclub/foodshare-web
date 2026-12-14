/**
 * Shared Utility Functions
 *
 * Common patterns used across edge functions
 */

/**
 * Check if running in development/local/test environment
 */
export function isDevelopment(): boolean {
  const env = Deno.env.get("DENO_ENV") || Deno.env.get("ENVIRONMENT") || "";
  return env === "development" || env === "local" || env === "test";
}

/**
 * Constant-time string comparison to prevent timing attacks
 */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  const encoder = new TextEncoder();
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  let result = 0;
  for (let i = 0; i < aBytes.length; i++) {
    result |= aBytes[i] ^ bBytes[i];
  }
  return result === 0;
}

/**
 * Retry with exponential backoff and jitter
 */
export async function retryWithJitter<T>(
  fn: () => Promise<T>,
  maxRetries: number = 3,
  baseDelay: number = 1000,
): Promise<T> {
  for (let i = 0; i < maxRetries; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i === maxRetries - 1) throw error;

      const delay = baseDelay * Math.pow(2, i);
      const jitter = Math.random() * delay * 0.3;

      await new Promise((resolve) => setTimeout(resolve, delay + jitter));
    }
  }

  throw new Error("Max retries exceeded");
}

/**
 * Process items in parallel with concurrency limit
 */
export async function processInParallel<T, R>(
  items: T[],
  processor: (item: T) => Promise<R>,
  concurrency: number = 10,
): Promise<R[]> {
  const results: R[] = [];

  for (let i = 0; i < items.length; i += concurrency) {
    const batch = items.slice(i, i + concurrency);
    const batchResults = await Promise.allSettled(
      batch.map((item) => processor(item)),
    );

    results.push(
      ...(batchResults
        .map((r) => (r.status === "fulfilled" ? r.value : null))
        .filter(Boolean) as R[]),
    );
  }

  return results;
}

/**
 * Request deduplication
 */
const pendingRequests = new Map<string, Promise<any>>();

export async function deduplicate<T>(
  key: string,
  fn: () => Promise<T>,
): Promise<T> {
  if (pendingRequests.has(key)) {
    return await pendingRequests.get(key);
  }

  const promise = fn().finally(() => pendingRequests.delete(key));
  pendingRequests.set(key, promise);

  return await promise;
}

/**
 * Timeout wrapper
 */
export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  errorMessage: string = "Operation timed out",
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(errorMessage)), timeoutMs)),
  ]);
}

/**
 * Generate request ID
 */
export function generateRequestId(): string {
  return `req_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
}

/**
 * Generate an SEO-friendly slug from text.
 * Lowercases, trims, replaces non-alphanumeric chars with '-',
 * limits to 60 chars, defaults to "item".
 * Used across all platforms for consistent URL slugs.
 */
export function slugify(text: string): string {
  const s = text.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(
    0,
    60,
  );
  return s || "item";
}

/**
 * Escape a value for HTML text and quoted-attribute contexts.
 *
 * Email templates interpolate notification titles and bodies, which can carry
 * user content. Escaping at the render point keeps that content text, so a
 * title such as `<script>…</script>` cannot become live markup in a mail client
 * or in an HTML-capable webmail preview.
 */
export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Make a value safe for a mail header (for example, a subject).
 *
 * CR/LF and other control characters are removed so a template variable cannot
 * start a new header. Whitespace is collapsed and the result is capped at the
 * RFC 5322 line limit.
 */
export function sanitizeHeaderValue(
  value: unknown,
  maxLength: number = 998,
): string {
  const withoutControls = Array.from(String(value ?? ""))
    .map((char) => {
      const code = char.charCodeAt(0);
      return code < 0x20 || code === 0x7f ? " " : char;
    })
    .join("");

  return withoutControls
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}
