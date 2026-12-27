export const APPLE_SIGN_IN_SDK_URL =
  "https://appleid.cdn-apple.com/appleauth/static/jsapi/appleid/1/en_US/appleid.auth.js";

const DEFAULT_TIMEOUT_MS = 10_000;

let inflightLoad: Promise<void> | null = null;

/**
 * Reset internal single-flight state. Intended for unit tests only.
 */
export function resetAppleSdkLoaderForTests(): void {
  inflightLoad = null;
}

/**
 * Lazily loads the Apple Sign-In JS SDK on demand instead of in the root
 * document `<head>` on every route. Safe to call repeatedly: concurrent
 * callers share one in-flight request, and a failed load clears the cache so
 * the next user gesture can retry.
 */
export function loadAppleSdk(timeoutMs: number = DEFAULT_TIMEOUT_MS): Promise<void> {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return Promise.reject(new Error("Apple Sign-In SDK can only be loaded in a browser"));
  }

  if (window.AppleID?.auth) {
    return Promise.resolve();
  }

  if (inflightLoad) {
    return inflightLoad;
  }

  inflightLoad = new Promise<void>((resolve, reject) => {
    let settled = false;

    const cleanup = (timer: ReturnType<typeof setTimeout>) => {
      clearTimeout(timer);
    };

    const fail = (timer: ReturnType<typeof setTimeout>, error: Error) => {
      if (settled) return;
      settled = true;
      cleanup(timer);
      inflightLoad = null;
      reject(error);
    };

    const succeed = (timer: ReturnType<typeof setTimeout>) => {
      if (settled) return;
      settled = true;
      cleanup(timer);
      if (window.AppleID?.auth) {
        resolve();
      } else {
        inflightLoad = null;
        reject(new Error("Apple Sign-In SDK loaded without exposing window.AppleID.auth"));
      }
    };

    const existing = document.querySelector<HTMLScriptElement>(`script[src="${APPLE_SIGN_IN_SDK_URL}"]`);
    const script = existing ?? document.createElement("script");

    const timer = setTimeout(() => {
      fail(timer, new Error("Timed out loading Apple Sign-In SDK"));
    }, timeoutMs);

    script.addEventListener("load", () => succeed(timer), { once: true });
    script.addEventListener(
      "error",
      () => {
        if (!existing) {
          script.remove();
        }
        fail(timer, new Error("Failed to load Apple Sign-In SDK"));
      },
      { once: true },
    );

    if (!existing) {
      script.src = APPLE_SIGN_IN_SDK_URL;
      script.async = true;
      script.defer = true;
      document.head.appendChild(script);
    }
  });

  return inflightLoad;
}
