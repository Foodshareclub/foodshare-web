/**
 * errorReporting wiring — unit tests (t_1b42e4ff).
 *
 * Pins the branches of `@/lib/errorReporting`: severity mapping into the
 * Sentry capture payload (tags/extra/user), the shouldReport gates (fatal
 * always, dev enableInDev, production sample-rate path), the string-vs-Error
 * message handling, reportBoundaryError's ErrorBoundary context, the
 * withErrorReporting wrapper (pass-through, report-and-rethrow, non-Error
 * coercion), the initializeErrorReporting window listeners, and the user
 * context setter/getter.
 *
 * The legacy debounced queue inside queueError is module-private and its
 * flush is a no-op clear (Sentry owns delivery), so it has no observable
 * surface to pin beyond the capture call itself.
 */

import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";

// bun-types declares process.env.NODE_ENV readonly; the shouldReport gates
// read it at call time, so tests flip it through a cast.
function setNodeEnv(value: string): void {
  (process.env as unknown as Record<string, string | undefined>).NODE_ENV = value;
}

const captureMessageSpy = mock((_message: string, _options?: Record<string, unknown>) => {});
const setUserSpy = mock((_user: { id: string } | null) => {});

mock.module("@sentry/nextjs", () => ({
  captureMessage: captureMessageSpy,
  setUser: setUserSpy,
}));

const consoleSpy = {
  groupCollapsed: mock((_data?: unknown) => {}),
  groupEnd: mock(() => {}),
  log: mock((_data?: unknown) => {}),
};
// Capture the real console methods BEFORE any swap so afterEach restores them.
const originalConsole: Record<string, unknown> = {
  groupCollapsed: console.groupCollapsed,
  groupEnd: console.groupEnd,
  log: console.log,
};

const {
  reportError,
  reportInfo,
  reportWarning,
  reportFatal,
  reportBoundaryError,
  withErrorReporting,
  initializeErrorReporting,
  setErrorReportingUser,
  getErrorReportingUser,
} = await import("@/lib/errorReporting");

// Register the window listeners once for the whole file.
initializeErrorReporting();

function captureCall(index = 0): [string, Record<string, unknown>] {
  const call = captureMessageSpy.mock.calls[index];
  expect(call).toBeDefined();
  return call as unknown as [string, Record<string, unknown>];
}

beforeEach(() => {
  captureMessageSpy.mockClear();
  setUserSpy.mockClear();
  for (const key of Object.keys(consoleSpy) as Array<keyof typeof consoleSpy>) {
    consoleSpy[key].mockClear();
    (console as unknown as Record<string, unknown>)[key] = consoleSpy[key];
  }
  setNodeEnv("test");
});

afterEach(() => {
  for (const key of Object.keys(originalConsole) as Array<keyof typeof originalConsole>) {
    (console as unknown as Record<string, unknown>)[key] = originalConsole[key];
  }
});

describe("reportError — Sentry payload wiring", () => {
  test("maps an Error to captureMessage with level, tags, extra and user", () => {
    reportError(new Error("boom"), {
      userId: "u-1",
      route: "/listings",
      componentName: "ListingCard",
      action: "refresh",
      metadata: { listingId: 42 },
    });

    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
    const [message, options] = captureCall();
    expect(message).toBe("boom");
    expect(options.level).toBe("error");
    expect(options.tags).toEqual({
      component: "ListingCard",
      action: "refresh",
      route: "/listings",
    });
    const extra = options.extra as Record<string, unknown>;
    expect(extra.listingId).toBe(42);
    expect(extra.timestamp).toBeDefined();
    const environment = extra.environment as Record<string, unknown>;
    expect(environment.isServer).toBe(false);
    expect(environment.userAgent).toBe(navigator.userAgent);
    expect(options.user).toEqual({ id: "u-1" });
  });

  test("a string error is reported as its message with no stack-derived fields", () => {
    reportError("plain string failure", { action: "test" });

    const [message, options] = captureCall();
    expect(message).toBe("plain string failure");
    expect(options.level).toBe("error");
    // No userId in context -> no user object on the payload.
    expect(options.user).toBeUndefined();
  });

  test("severity helpers map to info / warning / fatal", () => {
    reportInfo("info one");
    reportWarning("warn one");
    reportFatal(new Error("fatal one"));

    expect(captureMessageSpy).toHaveBeenCalledTimes(3);
    expect(captureCall(0)[1].level).toBe("info");
    expect(captureCall(1)[1].level).toBe("warning");
    expect(captureCall(2)[1].level).toBe("fatal");
    expect(captureCall(2)[0]).toBe("fatal one");
  });

  test("formats the report to the console (logToConsole enabled)", () => {
    reportError(new Error("console check"));
    expect(consoleSpy.groupCollapsed).toHaveBeenCalledTimes(1);
    // Routed through the structured logger: formatLog opens a collapsed
    // group headed by the level emoji + message, context as a second arg.
    expect(String(consoleSpy.groupCollapsed.mock.calls[0]![0])).toContain("console check");
    expect(consoleSpy.groupEnd).toHaveBeenCalledTimes(1);
  });
});

describe("shouldReport gates", () => {
  test("fatal errors are reported even under production sampling", () => {
    setNodeEnv("production");
    reportFatal(new Error("prod fatal"));
    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
  });

  test("non-fatal errors are reported in production (sampleRate 1.0)", () => {
    setNodeEnv("production");
    reportError(new Error("prod non-fatal"));
    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
  });

  test("non-fatal errors are reported in development (enableInDev)", () => {
    setNodeEnv("test");
    reportError(new Error("dev non-fatal"));
    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
  });
});

describe("reportBoundaryError", () => {
  test("reports fatal with ErrorBoundary context and the component stack", () => {
    const error = new Error("boundary crash");
    reportBoundaryError(error, { componentStack: "at ListingCard" });

    const [message, options] = captureCall();
    expect(message).toBe("boundary crash");
    expect(options.level).toBe("fatal");
    const tags = options.tags as Record<string, unknown>;
    expect(tags.component).toBe("ErrorBoundary");
    const extra = options.extra as Record<string, unknown>;
    expect(extra.componentStack).toBe("at ListingCard");
  });
});

describe("withErrorReporting", () => {
  test("passes the result through and reports nothing on success", async () => {
    const wrapped = withErrorReporting(async (a: number, b: number) => a + b, "add");
    expect(await wrapped(2, 3)).toBe(5);
    expect(captureMessageSpy).not.toHaveBeenCalled();
  });

  test("reports the error with the action name and rethrows the same instance", async () => {
    const boom = new Error("action failed");
    const wrapped = withErrorReporting(async () => {
      throw boom;
    }, "saveListing");

    let caught: unknown;
    try {
      await wrapped();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBe(boom);
    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
    const [message, options] = captureCall();
    expect(message).toBe("action failed");
    expect(options.level).toBe("error");
    const tags = options.tags as Record<string, unknown>;
    expect(tags.action).toBe("saveListing");
    const extra = options.extra as Record<string, unknown>;
    expect(extra.args).toEqual([]);
  });

  test("coerces a non-Error throw into an Error for reporting", async () => {
    const wrapped = withErrorReporting(async () => {
      throw "oops";
    }, "weird");

    await expect(wrapped()).rejects.toBe("oops");
    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
    expect(captureCall()[0]).toBe("oops");
  });
});

describe("initializeErrorReporting — window listeners", () => {
  test("unhandledrejection with an Error reason reports it as a global error", () => {
    const error = new Error("rejected badly");
    const event = new Event("unhandledrejection", { cancelable: true });
    Object.defineProperty(event, "reason", { value: error });
    window.dispatchEvent(event);

    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
    const [message, options] = captureCall();
    expect(message).toBe("rejected badly");
    expect(options.level).toBe("error");
    const tags = options.tags as Record<string, unknown>;
    expect(tags.action).toBe("unhandledrejection");
  });

  test("unhandledrejection with a non-Error reason wraps it in an Error", () => {
    const event = new Event("unhandledrejection", { cancelable: true });
    Object.defineProperty(event, "reason", { value: "just a string" });
    window.dispatchEvent(event);

    expect(captureCall()[0]).toBe("just a string");
  });

  test("window error event reports with filename/lineno/colno metadata", () => {
    const error = new Error("window boom");
    const event = new ErrorEvent("error", {
      error,
      filename: "chunk.js",
      lineno: 12,
      colno: 5,
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(captureMessageSpy).toHaveBeenCalledTimes(1);
    const [message, options] = captureCall();
    expect(message).toBe("window boom");
    const tags = options.tags as Record<string, unknown>;
    expect(tags.action).toBe("globalError");
    const extra = options.extra as Record<string, unknown>;
    expect(extra.filename).toBe("chunk.js");
    expect(extra.lineno).toBe(12);
    expect(extra.colno).toBe(5);
  });

  test("window error event without an error object falls back to the message", () => {
    const event = new ErrorEvent("error", {
      message: "no error object",
      cancelable: true,
    });
    window.dispatchEvent(event);

    expect(captureCall()[0]).toBe("no error object");
  });
});

describe("user context", () => {
  test("setErrorReportingUser syncs the Sentry user and the getter", () => {
    setErrorReportingUser("u-42");
    expect(setUserSpy).toHaveBeenLastCalledWith({ id: "u-42" });
    expect(getErrorReportingUser()).toBe("u-42");

    setErrorReportingUser(undefined);
    expect(setUserSpy).toHaveBeenLastCalledWith(null);
    expect(getErrorReportingUser()).toBeUndefined();
  });
});
