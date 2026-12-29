/**
 * Console Interceptor Tests
 * Unit tests for lib/logger/interceptor.ts — filter/transform logic:
 * method routing, Error formatting, buffering (cap, copy, clear, export),
 * start/stop lifecycle, and idempotence guards.
 *
 * The repo test harness preloads happy-dom (bunfig.toml), so `window` exists
 * and the statically-imported module takes the BROWSER branch (%c + CSS
 * styling). The SERVER branch (ANSI output) is covered separately by deleting
 * `window` and cache-bust importing a fresh module instance (IS_BROWSER is
 * resolved at module load).
 *
 * The wrappers resolve `originalConsole.<method>` at call time and
 * `interceptor.original` IS that captured object, so tests swap in recorders
 * and must restore the real methods before stop() — otherwise stop() would
 * re-assign the recorder onto the global console.
 */

import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { ANSI, COLORS } from "../styles";
import { interceptor } from "../interceptor";

type ConsoleMethod = (...args: unknown[]) => void;
type InterceptorModule = typeof import("../interceptor");

const REAL_ORIGINAL: Record<string, ConsoleMethod> = {
  log: interceptor.original.log as ConsoleMethod,
  info: interceptor.original.info as ConsoleMethod,
  warn: interceptor.original.warn as ConsoleMethod,
  error: interceptor.original.error as ConsoleMethod,
  debug: interceptor.original.debug as ConsoleMethod,
};

interface Recorder {
  calls: unknown[][];
  fn: ConsoleMethod;
}

function makeRecorder(): Recorder {
  const calls: unknown[][] = [];
  const fn = (...args: unknown[]) => {
    calls.push(args);
  };
  return { calls, fn };
}

function stripPercentC(value: string): string {
  return value.startsWith("%c") ? value.slice(2) : value;
}

const TIME_RE = /^\d{2}:\d{2}:\d{2}\.\d{3}$/;

describe("Interceptor (browser branch)", () => {
  let recorders: Record<string, Recorder>;

  beforeEach(() => {
    interceptor.stop();
    interceptor.clearBuffer();
    recorders = {
      log: makeRecorder(),
      info: makeRecorder(),
      warn: makeRecorder(),
      error: makeRecorder(),
      debug: makeRecorder(),
    };
    interceptor.original.log = recorders.log.fn;
    interceptor.original.info = recorders.info.fn;
    interceptor.original.warn = recorders.warn.fn;
    interceptor.original.error = recorders.error.fn;
    interceptor.original.debug = recorders.debug.fn;
  });

  afterEach(() => {
    // Restore the captured methods BEFORE stop(): stop() re-assigns
    // originalConsole.<m> onto console.<m>, so the real functions must be
    // back in place first. The explicit console restore is a safety net for
    // the inactive-stop path (stop() no-ops when not intercepting).
    interceptor.original.log = REAL_ORIGINAL.log;
    interceptor.original.info = REAL_ORIGINAL.info;
    interceptor.original.warn = REAL_ORIGINAL.warn;
    interceptor.original.error = REAL_ORIGINAL.error;
    interceptor.original.debug = REAL_ORIGINAL.debug;
    interceptor.stop();
    interceptor.clearBuffer();
    console.log = REAL_ORIGINAL.log;
    console.info = REAL_ORIGINAL.info;
    console.warn = REAL_ORIGINAL.warn;
    console.error = REAL_ORIGINAL.error;
    console.debug = REAL_ORIGINAL.debug;
  });

  describe("lifecycle", () => {
    it("start() activates interception and replaces console methods", () => {
      expect(interceptor.isActive()).toBe(false);
      const realLog = console.log;
      interceptor.start();
      try {
        expect(interceptor.isActive()).toBe(true);
        expect(console.log).not.toBe(realLog);
      } finally {
        interceptor.stop();
      }
      expect(interceptor.isActive()).toBe(false);
      // stop() restores the captured original methods onto console
      // (the recorder is still installed here — restoration is structural).
      expect(console.log).toBe(interceptor.original.log);
    });

    it("start() is idempotent — a double start does not double-wrap", () => {
      interceptor.start();
      interceptor.start();
      console.log("once");
      interceptor.stop();
      expect(interceptor.getBuffer()).toHaveLength(1);
    });

    it("stop() while inactive is a safe no-op", () => {
      expect(() => interceptor.stop()).not.toThrow();
      expect(interceptor.isActive()).toBe(false);
    });

    it("original exposes the captured console methods", () => {
      expect(typeof interceptor.original.log).toBe("function");
      expect(typeof interceptor.original.warn).toBe("function");
      expect(typeof interceptor.original.error).toBe("function");
      expect(typeof interceptor.original.debug).toBe("function");
    });
  });

  describe("routing and formatting", () => {
    it("console.log routes to the original log with a %c timestamp prefix", () => {
      interceptor.start();
      console.log("hello", 42);
      interceptor.stop();

      expect(recorders.log.calls).toHaveLength(1);
      const [prefix, style, ...rest] = recorders.log.calls[0] as [string, string, ...unknown[]];
      expect(stripPercentC(prefix)).toMatch(TIME_RE);
      expect(style).toContain(COLORS.muted);
      expect(rest).toEqual(["hello", 42]);
    });

    it("console.warn routes to the original warn with the warning marker", () => {
      interceptor.start();
      console.warn("careful");
      interceptor.stop();

      expect(recorders.warn.calls).toHaveLength(1);
      const [prefix, style] = recorders.warn.calls[0] as [string, string];
      expect(stripPercentC(prefix)).toContain("⚠️");
      expect(style).toContain(COLORS.warn);
    });

    it("console.error routes to the original error with the error marker", () => {
      interceptor.start();
      console.error("broken");
      interceptor.stop();

      expect(recorders.error.calls).toHaveLength(1);
      const [prefix, style] = recorders.error.calls[0] as [string, string];
      expect(stripPercentC(prefix)).toContain("❌");
      expect(style).toContain(COLORS.error);
    });

    it("console.info routes through the original log with the info marker", () => {
      interceptor.start();
      console.info("noted");
      interceptor.stop();

      expect(recorders.info.calls).toHaveLength(0); // info routes through log
      expect(recorders.log.calls).toHaveLength(1);
      const [prefix, style] = recorders.log.calls[0] as [string, string];
      expect(stripPercentC(prefix)).toContain("ℹ️");
      expect(style).toContain(COLORS.info);
    });

    it("console.debug is intercepted in dev (NODE_ENV=test) and routes through log", () => {
      interceptor.start();
      console.debug("trace me");
      interceptor.stop();

      expect(recorders.debug.calls).toHaveLength(0); // debug routes through log
      expect(recorders.log.calls).toHaveLength(1);
      const [prefix, style, message] = recorders.log.calls[0] as [string, string, string];
      expect(stripPercentC(prefix)).toContain("🔍");
      expect(style).toContain(COLORS.debug);
      expect(message).toBe("trace me");
    });

    it("formats Error arguments as 'Name: message'", () => {
      interceptor.start();
      console.log(new TypeError("bad type"));
      interceptor.stop();

      const args = recorders.log.calls[0] as unknown[];
      // [prefix, style, ...formattedArgs]
      expect(args[2]).toBe("TypeError: bad type");
    });

    it("passes non-Error arguments through unchanged", () => {
      const obj = { a: 1 };
      interceptor.start();
      console.log(obj, null, undefined, "text", 7);
      interceptor.stop();

      const rest = (recorders.log.calls[0] as unknown[]).slice(2); // skip prefix+style
      expect(rest[0]).toBe(obj);
      expect(rest[1]).toBeNull();
      expect(rest[2]).toBeUndefined();
      expect(rest[3]).toBe("text");
      expect(rest[4]).toBe(7);
    });

    it("buffers every intercepted call with level, args and timestamp", () => {
      interceptor.start();
      console.log("a");
      console.warn("b");
      console.error("c");
      interceptor.stop();

      const buffer = interceptor.getBuffer();
      expect(buffer.map((entry) => entry.level)).toEqual(["log", "warn", "error"]);
      expect(buffer[0].args).toEqual(["a"]);
      expect(buffer[0].timestamp).toBeInstanceOf(Date);
    });
  });

  describe("buffer management", () => {
    it("caps the buffer at MAX_BUFFER (500), dropping the oldest", () => {
      interceptor.start();
      for (let i = 0; i < 501; i++) console.log(`msg-${i}`);
      interceptor.stop();

      const buffer = interceptor.getBuffer();
      expect(buffer).toHaveLength(500);
      expect(buffer[0].args[0]).toBe("msg-1");
      expect(buffer[buffer.length - 1].args[0]).toBe("msg-500");
    });

    it("getBuffer returns a copy — mutating it does not affect the buffer", () => {
      interceptor.start();
      console.log("kept");
      interceptor.stop();

      const copy = interceptor.getBuffer();
      copy.push({ level: "fake", args: [], timestamp: new Date() });
      expect(interceptor.getBuffer()).toHaveLength(1);
    });

    it("clearBuffer empties the buffer", () => {
      interceptor.start();
      console.log("x");
      interceptor.stop();
      expect(interceptor.getBuffer()).toHaveLength(1);

      interceptor.clearBuffer();
      expect(interceptor.getBuffer()).toHaveLength(0);
    });

    it("exportBuffer emits JSON with ISO timestamps and serialized args", () => {
      interceptor.start();
      console.log({ key: "value" }, "plain");
      interceptor.stop();

      const parsed = JSON.parse(interceptor.exportBuffer()) as Array<{
        level: string;
        timestamp: string;
        args: unknown[];
      }>;
      expect(parsed).toHaveLength(1);
      expect(parsed[0].level).toBe("log");
      expect(new Date(parsed[0].timestamp).toISOString()).toBe(parsed[0].timestamp);
      expect(parsed[0].args).toEqual([{ key: "value" }, "plain"]);
    });

    it("exportBuffer falls back to String() for non-serializable args", () => {
      const circular: Record<string, unknown> = { name: "loop" };
      circular.self = circular;

      interceptor.start();
      console.log(circular);
      interceptor.stop();

      const parsed = JSON.parse(interceptor.exportBuffer()) as Array<{ args: unknown[] }>;
      expect(parsed[0].args[0]).toBe("[object Object]");
    });
  });
});

describe("Interceptor (server branch)", () => {
  let mod: InterceptorModule;
  let recorders: Record<string, Recorder>;

  beforeEach(async () => {
    const w = (globalThis as { window?: unknown }).window;
    delete (globalThis as { window?: unknown }).window;
    try {
      // Non-literal specifier: fresh module instance with IS_BROWSER=false.
      mod = (await import(`../interceptor?server-branch=${Date.now()}`)) as InterceptorModule;
    } finally {
      (globalThis as { window?: unknown }).window = w;
    }
    mod.interceptor.stop();
    mod.interceptor.clearBuffer();
    recorders = {
      log: makeRecorder(),
      info: makeRecorder(),
      warn: makeRecorder(),
      error: makeRecorder(),
      debug: makeRecorder(),
    };
    mod.interceptor.original.log = recorders.log.fn;
    mod.interceptor.original.info = recorders.info.fn;
    mod.interceptor.original.warn = recorders.warn.fn;
    mod.interceptor.original.error = recorders.error.fn;
    mod.interceptor.original.debug = recorders.debug.fn;
  });

  afterEach(() => {
    // Restore real methods onto the instance before stop() (see above).
    mod.interceptor.original.log = REAL_ORIGINAL.log;
    mod.interceptor.original.info = REAL_ORIGINAL.info;
    mod.interceptor.original.warn = REAL_ORIGINAL.warn;
    mod.interceptor.original.error = REAL_ORIGINAL.error;
    mod.interceptor.original.debug = REAL_ORIGINAL.debug;
    mod.interceptor.stop();
    mod.interceptor.clearBuffer();
    console.log = REAL_ORIGINAL.log;
    console.info = REAL_ORIGINAL.info;
    console.warn = REAL_ORIGINAL.warn;
    console.error = REAL_ORIGINAL.error;
    console.debug = REAL_ORIGINAL.debug;
  });

  it("start() intercepts via the server branch (ANSI styling)", () => {
    mod.interceptor.start();
    expect(mod.interceptor.isActive()).toBe(true);
    mod.interceptor.stop();
    expect(mod.interceptor.isActive()).toBe(false);
  });

  it("console.log routes with an ANSI-gray timestamp prefix", () => {
    mod.interceptor.start();
    console.log("hello");
    mod.interceptor.stop();

    expect(recorders.log.calls).toHaveLength(1);
    const [prefix] = recorders.log.calls[0] as [string];
    expect(prefix.startsWith(`${ANSI.gray}`)).toBe(true);
    expect(prefix.endsWith(ANSI.reset)).toBe(true);
    expect(stripPercentC(prefix.slice(ANSI.gray.length, -ANSI.reset.length))).toMatch(TIME_RE);
  });

  it("console.warn/error route to warn/error with ANSI markers", () => {
    mod.interceptor.start();
    console.warn("careful");
    console.error("broken");
    mod.interceptor.stop();

    const [warnPrefix] = recorders.warn.calls[0] as [string];
    expect(warnPrefix).toContain(ANSI.yellow);
    expect(warnPrefix).toContain("⚠️");
    const [errorPrefix] = recorders.error.calls[0] as [string];
    expect(errorPrefix).toContain(ANSI.red);
    expect(errorPrefix).toContain("❌");
  });

  it("console.info routes through log with ANSI blue; debug through log with gray", () => {
    mod.interceptor.start();
    console.info("noted");
    console.debug("traced");
    mod.interceptor.stop();

    expect(recorders.info.calls).toHaveLength(0);
    expect(recorders.log.calls).toHaveLength(2);
    const [infoPrefix] = recorders.log.calls[0] as [string];
    expect(infoPrefix).toContain(ANSI.blue);
    expect(infoPrefix).toContain("ℹ️");
    const [debugPrefix] = recorders.log.calls[1] as [string];
    expect(debugPrefix).toContain(ANSI.gray);
    expect(debugPrefix).toContain("🔍");
  });

  it("buffers and exports identically to the browser branch", () => {
    mod.interceptor.start();
    console.log(new Error("srv"));
    mod.interceptor.stop();

    const buffer = mod.interceptor.getBuffer();
    expect(buffer).toHaveLength(1);
    expect(buffer[0].level).toBe("log");
    // Buffer stores raw args; formatting happens at the original-console call.
    expect(buffer[0].args[0]).toBeInstanceOf(Error);

    const parsed = JSON.parse(mod.interceptor.exportBuffer()) as Array<{ args: unknown[] }>;
    // Error's own props are non-enumerable -> JSON round-trip yields {}
    // (the String() fallback only fires when stringify throws, e.g. cycles).
    expect(parsed[0].args[0]).toEqual({});
  });
});
