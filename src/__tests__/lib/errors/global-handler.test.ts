/**
 * Global error handler — unit tests (t_1b42e4ff).
 *
 * Pins the capture branches of `global-handler.ts`: the storage-error path
 * (log + preventDefault + once-only recovery UI, including the dismiss
 * reset) and the non-storage path (log, and production-only reporting plus
 * one-shot auto-recovery), for both the `unhandledrejection` and `error`
 * window events, plus `checkStorageOnStartup`.
 *
 * The four collaborating modules are mocked so the branches are exercised in
 * isolation; the DOM the recovery UI builds is the real happy-dom one.
 */

import { beforeEach, describe, expect, mock, test } from "bun:test";

const loggerSpy = {
  debug: mock((_message: string) => {}),
  error: mock((_message: string, _error?: unknown, _context?: Record<string, unknown>) => {}),
  info: mock((_message: string) => {}),
  success: mock((_message: string) => {}),
  warn: mock((_message: string) => {}),
};

const reportErrorSpy = mock((_error: Error, _level: string, _context?: Record<string, unknown>) => {});

let recoveryResult = false;
const attemptRecoverySpy = mock(async (_error: Error): Promise<boolean> => recoveryResult);

interface FakeStorageError {
  type: string;
  message: string;
  userGuidance: string;
  canRecover: boolean;
}

let storageErrorResult: FakeStorageError | null = null;
const detectStorageErrorSpy = mock((_error: Error | string): FakeStorageError | null => storageErrorResult);
const logStorageErrorSpy = mock((_error: Error | string, _context: string) => {});
const clearSupabaseStorageSpy = mock(async () => true);

mock.module("@/lib/logger", () => ({
  createLogger: () => ({
    debug: loggerSpy.debug,
    error: loggerSpy.error,
    info: loggerSpy.info,
    success: loggerSpy.success,
    warn: loggerSpy.warn,
  }),
}));

mock.module("@/lib/errors/production-reporter", () => ({
  productionErrorReporter: { reportError: reportErrorSpy },
  default: { productionErrorReporter: { reportError: reportErrorSpy } },
}));

mock.module("@/lib/errors/auto-recovery", () => ({
  autoRecovery: { attemptRecovery: attemptRecoverySpy },
  default: { attemptRecovery: attemptRecoverySpy },
}));

mock.module("@/lib/errors/storage-handler", () => ({
  detectStorageError: detectStorageErrorSpy,
  logStorageError: logStorageErrorSpy,
  clearSupabaseStorage: clearSupabaseStorageSpy,
}));

const { initializeGlobalErrorHandlers, checkStorageOnStartup } = await import("@/lib/errors/global-handler");

// Register the window listeners once for the whole file; the branches under
// test are the listener callbacks, not the registration itself.
initializeGlobalErrorHandlers();
expect(loggerSpy.success).toHaveBeenCalledWith("Global error handlers initialized");

const STORAGE_ERROR: FakeStorageError = {
  type: "quota_exceeded",
  message: "Browser storage quota exceeded",
  userGuidance: "Please clear your browser cache and try again.",
  canRecover: true,
};

function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

// bun-types declares process.env.NODE_ENV readonly; the production-gated
// branches read it at dispatch time, so tests flip it through a cast.
function setNodeEnv(value: string): void {
  (process.env as unknown as Record<string, string | undefined>).NODE_ENV = value;
}

function overlayCount(): number {
  return Array.from(document.querySelectorAll("h2")).filter((h) => h.textContent === "Browser Storage Error").length;
}

function dismissIfPresent(): void {
  document.getElementById("dismissBtn")?.click();
}

function fireRejection(reason: unknown): Event {
  const event = new Event("unhandledrejection", { cancelable: true });
  Object.defineProperty(event, "reason", { value: reason });
  window.dispatchEvent(event);
  return event;
}

function fireWindowError(error: unknown, init?: { filename?: string; lineno?: number; colno?: number }): ErrorEvent {
  const event = new ErrorEvent("error", {
    error,
    filename: init?.filename ?? "app.js",
    lineno: init?.lineno ?? 1,
    colno: init?.colno ?? 2,
    cancelable: true,
  });
  window.dispatchEvent(event);
  return event;
}

// happy-dom's Storage is a proxy that caches native methods on the instance
// after first use, so prototype/instance patching of setItem is unreliable
// once any test has touched localStorage. Swap the global for a fake whose
// setItem behaves as specified, then restore the original descriptor.
async function withFakeStorage(
  setItemImpl: (key: string, value: string) => void,
  run: () => Promise<void>,
): Promise<void> {
  const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      setItem: setItemImpl,
      removeItem: () => {},
      getItem: () => null,
      clear: () => {},
    },
    configurable: true,
    writable: true,
  });
  try {
    await run();
  } finally {
    if (desc) Object.defineProperty(globalThis, "localStorage", desc);
  }
}

beforeEach(() => {
  dismissIfPresent();
  for (const spy of [
    loggerSpy.error,
    loggerSpy.success,
    reportErrorSpy,
    attemptRecoverySpy,
    detectStorageErrorSpy,
    logStorageErrorSpy,
    clearSupabaseStorageSpy,
  ]) {
    spy.mockClear();
  }
  storageErrorResult = null;
  recoveryResult = false;
});

describe("unhandledrejection — storage errors", () => {
  test("logs, prevents default, and shows the recovery UI once", () => {
    storageErrorResult = STORAGE_ERROR;
    const error = new Error("QuotaExceededError");

    const event = fireRejection(error);

    expect(event.defaultPrevented).toBe(true);
    expect(loggerSpy.error).toHaveBeenCalledWith("Unhandled Promise Rejection - Storage Error", error, {
      type: "storage",
      errorType: "quota_exceeded",
    });
    expect(logStorageErrorSpy).toHaveBeenCalledWith(error, "Global Promise Rejection");
    expect(reportErrorSpy).not.toHaveBeenCalled();
    expect(overlayCount()).toBe(1);

    // Second storage rejection must not stack a second overlay.
    fireRejection(new Error("QuotaExceededError again"));
    expect(overlayCount()).toBe(1);
  });

  test("dismiss removes the overlay and re-arms the once-only flag", () => {
    storageErrorResult = STORAGE_ERROR;
    fireRejection(new Error("QuotaExceededError"));
    expect(overlayCount()).toBe(1);

    dismissIfPresent();
    expect(overlayCount()).toBe(0);

    fireRejection(new Error("QuotaExceededError again"));
    expect(overlayCount()).toBe(1);
  });

  test("never reports storage errors to the production reporter, even in production", () => {
    storageErrorResult = STORAGE_ERROR;
    const prevEnv = process.env.NODE_ENV;
    setNodeEnv("production");
    try {
      fireRejection(new Error("QuotaExceededError"));
      expect(reportErrorSpy).not.toHaveBeenCalled();
      expect(attemptRecoverySpy).not.toHaveBeenCalled();
    } finally {
      setNodeEnv(prevEnv ?? "test");
    }
  });
});

describe("unhandledrejection — non-storage errors", () => {
  test("logs outside production without reporting", () => {
    // storageErrorResult is null (beforeEach reset) -> detectStorageError returns null.
    const error = new Error("plain failure");

    const event = fireRejection(error);

    expect(event.defaultPrevented).toBe(false);
    expect(loggerSpy.error).toHaveBeenCalledWith("Unhandled Promise Rejection", error, {
      type: "promise_rejection",
    });
    expect(reportErrorSpy).not.toHaveBeenCalled();
    expect(overlayCount()).toBe(0);
  });

  test("reports and attempts recovery once in production, re-arming when recovery fails", async () => {
    // storageErrorResult is null (beforeEach reset) -> detectStorageError returns null.
    recoveryResult = false;
    const prevEnv = process.env.NODE_ENV;
    setNodeEnv("production");
    try {
      const error = new Error("prod failure");
      fireRejection(error);

      expect(reportErrorSpy).toHaveBeenCalledWith(error, "error", { type: "promise_rejection" });
      expect(attemptRecoverySpy).toHaveBeenCalledTimes(1);

      // Recovery failed -> the one-shot flag re-arms for the next rejection.
      await tick();
      fireRejection(new Error("prod failure 2"));
      expect(attemptRecoverySpy).toHaveBeenCalledTimes(2);

      // Recovery succeeds -> the flag stays armed and the next rejection skips it.
      recoveryResult = true;
      await tick();
      fireRejection(new Error("prod failure 3"));
      await tick();
      expect(attemptRecoverySpy).toHaveBeenCalledTimes(3);
      fireRejection(new Error("prod failure 4"));
      expect(attemptRecoverySpy).toHaveBeenCalledTimes(3);
    } finally {
      setNodeEnv(prevEnv ?? "test");
    }
  });
});

describe("window error event", () => {
  test("storage errors take the storage branch with location metadata", () => {
    storageErrorResult = STORAGE_ERROR;
    const error = new Error("Leveldb write failure");

    const event = fireWindowError(error, { filename: "supabase.js", lineno: 42, colno: 7 });

    expect(event.defaultPrevented).toBe(true);
    expect(loggerSpy.error).toHaveBeenCalledWith("Global Error - Storage Error", error, {
      type: "storage",
      errorType: "quota_exceeded",
      filename: "supabase.js",
      lineno: 42,
      colno: 7,
    });
    expect(logStorageErrorSpy).toHaveBeenCalledWith(error, "Global Error");
    expect(overlayCount()).toBe(1);
  });

  test("non-storage errors log with location metadata outside production", () => {
    const error = new Error("runtime boom");

    const event = fireWindowError(error, { filename: "chunk.js", lineno: 9, colno: 3 });

    expect(loggerSpy.error).toHaveBeenCalledWith("Global Error", error, {
      type: "runtime_error",
      filename: "chunk.js",
      lineno: 9,
      colno: 3,
    });
    expect(reportErrorSpy).not.toHaveBeenCalled();
  });

  test("non-storage errors report with location metadata in production", () => {
    const error = new Error("prod runtime boom");
    const prevEnv = process.env.NODE_ENV;
    setNodeEnv("production");
    try {
      fireWindowError(error, { filename: "chunk.js", lineno: 9, colno: 3 });
      expect(reportErrorSpy).toHaveBeenCalledWith(error, "error", {
        type: "runtime_error",
        filename: "chunk.js",
        lineno: 9,
        colno: 3,
      });
    } finally {
      setNodeEnv(prevEnv ?? "test");
    }
  });

  test("events without an error object are ignored", () => {
    const event = new ErrorEvent("error", { cancelable: true });
    window.dispatchEvent(event);
    expect(loggerSpy.error).not.toHaveBeenCalled();
    expect(reportErrorSpy).not.toHaveBeenCalled();
  });
});

describe("checkStorageOnStartup", () => {
  test("returns true when localStorage is available (no IndexedDB in this DOM)", async () => {
    const ok = await checkStorageOnStartup();
    expect(ok).toBe(true);
    expect(loggerSpy.success).toHaveBeenCalledWith("Storage availability check passed");
  });

  test("returns false and shows the recovery UI when storage throws a known error", async () => {
    storageErrorResult = STORAGE_ERROR;
    await withFakeStorage(
      () => {
        throw new Error("QuotaExceededError: exceeded the quota");
      },
      async () => {
        const ok = await checkStorageOnStartup();
        expect(ok).toBe(false);
        const failureCall = loggerSpy.error.mock.calls.find((call) => call[0] === "Storage availability check failed");
        expect(failureCall).toBeDefined();
        expect(failureCall?.[1]).toBeInstanceOf(Error);
        expect(failureCall?.[2]).toEqual({ action: "startup_check" });
        expect(overlayCount()).toBe(1);
      },
    );
    dismissIfPresent();
  });

  test("returns false without the UI when the thrown error is not a storage error", async () => {
    await withFakeStorage(
      () => {
        throw new Error("something else entirely");
      },
      async () => {
        const ok = await checkStorageOnStartup();
        expect(ok).toBe(false);
        expect(overlayCount()).toBe(0);
      },
    );
  });
});
