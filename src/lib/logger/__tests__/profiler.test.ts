/**
 * Profiler Tests
 * Unit tests for lib/logger/profiler.ts — timing branches (start/end,
 * profile/profileAsync, nesting, mismatch guards), aggregation math,
 * enable/disable gating, memory capture, clear/export, and report printing.
 *
 * The repo test harness preloads happy-dom (bunfig.toml), so `window` exists
 * and the statically-imported module takes the BROWSER branch (%c + CSS
 * styling, console.group/table). The SERVER branch (ANSI output) is covered
 * separately by deleting `window` and cache-bust importing a fresh module
 * instance (IS_BROWSER is resolved at module load).
 */

import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { profiler } from "../profiler";
import { COLORS } from "../styles";

type ProfilerModule = typeof import("../profiler");

function joinedCalls(spy: { mock: { calls: unknown[][] } }): string {
  return spy.mock.calls.map((call: unknown[]) => call.map((a: unknown) => String(a)).join(" ")).join("\n");
}

async function importServerBranch<T>(modulePath: string): Promise<T> {
  const w = (globalThis as { window?: unknown }).window;
  delete (globalThis as { window?: unknown }).window;
  try {
    // Non-literal specifier: fresh module instance with IS_BROWSER=false, and
    // TypeScript does not attempt to resolve the query-string suffix.
    return (await import(`${modulePath}?server-branch=${Date.now()}`)) as T;
  } finally {
    (globalThis as { window?: unknown }).window = w;
  }
}

describe("Profiler (browser branch)", () => {
  beforeEach(() => {
    profiler.clear();
    profiler.setEnabled(true);
  });

  describe("timing branches", () => {
    it("profile() returns the fn result and records one call", () => {
      const result = profiler.profile("measured", () => 42);
      expect(result).toBe(42);

      const entry = profiler.getReport().entries.find((e) => e.name === "measured");
      expect(entry).toBeDefined();
      expect(entry?.calls).toBe(1);
      expect(entry?.duration).toBeGreaterThanOrEqual(0);
      expect(entry?.avgDuration).toBe(entry?.duration);
      expect(entry?.minDuration).toBe(entry?.duration);
      expect(entry?.maxDuration).toBe(entry?.duration);
    });

    it("end() returns null and warns on a mismatched name", () => {
      const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
      profiler.start("alpha");
      const result = profiler.end("beta");
      expect(result).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
      const warned = joinedCalls(warnSpy);
      expect(warned).toContain("Mismatched end()");
      expect(warned).toContain("beta");
      warnSpy.mockRestore();
    });

    it("end() on an empty stack returns null and warns", () => {
      const warnSpy = spyOn(console, "warn").mockImplementation(() => {});
      const result = profiler.end("never-started");
      expect(result).toBeNull();
      expect(warnSpy).toHaveBeenCalled();
      warnSpy.mockRestore();
    });

    it("profile() rethrows and leaves the stack balanced", () => {
      expect(() =>
        profiler.profile("boom", () => {
          throw new Error("sync failure");
        }),
      ).toThrow("sync failure");

      // Stack balanced: a fresh section still profiles cleanly afterwards.
      expect(profiler.profile("after-boom", () => "ok")).toBe("ok");
      expect(profiler.getReport().entries.some((e) => e.name === "after-boom")).toBe(true);
    });

    it("profileAsync() resolves with the fn result", async () => {
      const value = await profiler.profileAsync("async-ok", async () => {
        await Promise.resolve();
        return 7;
      });
      expect(value).toBe(7);
      expect(profiler.getReport().entries.find((e) => e.name === "async-ok")?.calls).toBe(1);
    });

    it("profileAsync() rejects and ends the section on failure", async () => {
      await expect(
        profiler.profileAsync("async-boom", async () => {
          throw new Error("async failure");
        }),
      ).rejects.toThrow("async failure");

      // Section was ended despite the throw: a later profile works.
      expect(profiler.profile("clean", () => 1)).toBe(1);
    });

    it("captures performance.memory when available", () => {
      const perf = performance as Performance & { memory?: { usedJSHeapSize: number } };
      const hadMemory = "memory" in perf;
      Object.defineProperty(perf, "memory", {
        value: { usedJSHeapSize: 4096 },
        configurable: true,
        writable: true,
      });
      try {
        profiler.profile("mem", () => 1);
        const exported = JSON.parse(profiler.export()) as {
          timeline: Array<{ name: string; memory?: number }>;
        };
        expect(exported.timeline[0].name).toBe("mem");
        expect(exported.timeline[0].memory).toBe(4096);
      } finally {
        if (!hadMemory) delete perf.memory;
      }
    });
  });

  describe("nesting", () => {
    it("links children to parents and counts only roots toward totalDuration", () => {
      profiler.start("root");
      profiler.start("child-a");
      profiler.end("child-a");
      profiler.start("child-b");
      profiler.end("child-b");
      profiler.end("root");

      const report = profiler.getReport();
      const root = report.timeline.find((e) => e.name === "root");
      expect(root).toBeDefined();
      expect(root?.children.map((c) => c.name)).toEqual(["child-a", "child-b"]);

      const rootEntry = report.entries.find((e) => e.name === "root");
      const childEntry = report.entries.find((e) => e.name === "child-a");
      // Child work happens inside the root: root duration >= child duration.
      expect(rootEntry?.duration).toBeGreaterThanOrEqual(childEntry?.duration ?? Infinity);
      expect(report.totalDuration).toBeGreaterThanOrEqual(rootEntry?.duration ?? -1);
    });

    it("timeline nests recursively for deep sections", () => {
      profiler.start("l1");
      profiler.start("l2");
      profiler.start("l3");
      profiler.end("l3");
      profiler.end("l2");
      profiler.end("l1");

      const report = profiler.getReport();
      const l1 = report.timeline.find((e) => e.name === "l1");
      const l2 = l1?.children.find((e) => e.name === "l2");
      expect(l1).toBeDefined();
      expect(l2?.children.map((c) => c.name)).toEqual(["l3"]);
    });
  });

  describe("aggregation", () => {
    it("aggregates repeated names: calls, sum, avg, min, max", () => {
      profiler.profile("repeat", () => undefined);
      profiler.profile("repeat", () => undefined);
      profiler.profile("repeat", () => undefined);

      const entry = profiler.getReport().entries.find((e) => e.name === "repeat");
      expect(entry?.calls).toBe(3);
      expect(entry?.avgDuration).toBeCloseTo((entry?.duration ?? 0) / 3, 10);
      expect(entry?.minDuration).toBeLessThanOrEqual(entry?.avgDuration ?? Infinity);
      expect(entry?.maxDuration).toBeGreaterThanOrEqual(entry?.avgDuration ?? -Infinity);
      expect(entry?.duration).toBeGreaterThanOrEqual(entry?.maxDuration ?? -Infinity);
    });

    it("sorts report entries by duration descending", () => {
      profiler.profile("short", () => undefined);
      profiler.profile("long", () => {
        let sum = 0;
        for (let i = 0; i < 200_000; i++) sum += i;
        return sum;
      });

      const entries = profiler.getReport().entries;
      expect(entries.length).toBe(2);
      expect(entries[0].duration).toBeGreaterThanOrEqual(entries[1].duration);
    });

    it("reports 100% for a single root and guards against divide-by-zero", () => {
      profiler.profile("only", () => undefined);
      expect(profiler.getReport().entries[0].percentage).toBe(100);

      profiler.clear();
      // No completed entries -> totalDuration 0 -> percentage guarded to 0.
      profiler.start("unfinished");
      const empty = profiler.getReport();
      expect(empty.totalDuration).toBe(0);
      const ghost = empty.entries.find((e) => e.name === "unfinished");
      expect(ghost?.calls).toBe(0);
      expect(ghost?.duration).toBe(0);
      expect(ghost?.percentage).toBe(0);
    });
  });

  describe("enable/disable gating", () => {
    it("setEnabled(false) makes start/end no-ops and empties the report", () => {
      profiler.setEnabled(false);
      profiler.start("hidden");
      expect(profiler.end("hidden")).toBeNull();

      const report = profiler.getReport();
      expect(report.entries).toHaveLength(0);
      expect(report.timeline).toHaveLength(0);
      expect(report.totalDuration).toBe(0);

      profiler.setEnabled(true);
      expect(profiler.profile("visible", () => 1)).toBe(1);
      expect(profiler.getReport().entries).toHaveLength(1);
    });
  });

  describe("clear and export", () => {
    it("clear() resets all state", () => {
      profiler.profile("kept", () => undefined);
      expect(profiler.getReport().entries).toHaveLength(1);

      profiler.clear();
      const report = profiler.getReport();
      expect(report.entries).toHaveLength(0);
      expect(report.timeline).toHaveLength(0);
      expect(report.totalDuration).toBe(0);
    });

    it("export() returns parseable JSON matching the report shape", () => {
      profiler.profile("exported", () => undefined);
      const parsed = JSON.parse(profiler.export()) as {
        totalDuration: number;
        entries: Array<{ name: string }>;
        timeline: unknown[];
      };
      expect(parsed.totalDuration).toBeGreaterThanOrEqual(0);
      expect(parsed.entries.map((e) => e.name)).toContain("exported");
      expect(Array.isArray(parsed.timeline)).toBe(true);
    });

    it("export() serializes nested profiles, dropping parent back-references", () => {
      // ProfileEntry.parent/children back-references make the timeline cyclic;
      // export() drops the parent back-references so the children tree
      // round-trips (t_a610510e).
      profiler.start("root");
      profiler.start("child");
      profiler.end("child");
      profiler.end("root");
      const parsed = JSON.parse(profiler.export()) as {
        timeline: Array<{ name: string; parent?: unknown; children: Array<{ name: string; parent?: unknown }> }>;
      };
      expect(parsed.timeline).toHaveLength(1);
      expect(parsed.timeline[0].name).toBe("root");
      expect(parsed.timeline[0].children).toHaveLength(1);
      expect(parsed.timeline[0].children[0].name).toBe("child");
      expect(parsed.timeline[0].children[0].parent).toBeUndefined();
      expect(parsed.timeline[0].parent).toBeUndefined();
    });
  });

  describe("printReport / printTimeline (browser branch)", () => {
    it("printReport groups output, prints total, tables rows, and draws the flame graph", () => {
      profiler.profile("alpha", () => undefined);
      profiler.profile("beta", () => undefined);

      const groupSpy = spyOn(console, "group").mockImplementation(() => {});
      const logSpy = spyOn(console, "info").mockImplementation(() => {});
      const tableSpy = spyOn(console, "table").mockImplementation(() => {});
      const groupEndSpy = spyOn(console, "groupEnd").mockImplementation(() => {});
      // Capture BEFORE mockRestore: bun's mockRestore clears mock.calls.
      let groupOut = "";
      let output = "";
      let tableArg: Array<Record<string, unknown>> = [];
      let groupEndCalls = 0;
      try {
        profiler.printReport();
        groupOut = joinedCalls(groupSpy);
        output = joinedCalls(logSpy);
        tableArg = tableSpy.mock.calls[0][0] as Array<Record<string, unknown>>;
        groupEndCalls = groupEndSpy.mock.calls.length;
      } finally {
        groupSpy.mockRestore();
        logSpy.mockRestore();
        tableSpy.mockRestore();
        groupEndSpy.mockRestore();
      }

      expect(groupOut).toContain("Performance Profile");
      expect(groupOut).toContain(COLORS.purple);
      expect(output).toContain("Total Duration:");
      expect(output).toContain("Flame Graph");
      expect(output).toContain(COLORS.orange);
      expect(output).toContain("alpha");
      expect(output).toContain("beta");
      expect(output).toContain("ms");
      expect(output).toContain("█"); // flame graph bars

      expect(Array.isArray(tableArg)).toBe(true);
      expect(tableArg.map((row) => row.Name)).toContain("alpha");
      expect(tableArg.map((row) => row.Name)).toContain("beta");
      expect(groupEndCalls).toBe(1);
    });

    it("printReport handles an empty report", () => {
      const groupSpy = spyOn(console, "group").mockImplementation(() => {});
      const logSpy = spyOn(console, "info").mockImplementation(() => {});
      const tableSpy = spyOn(console, "table").mockImplementation(() => {});
      const groupEndSpy = spyOn(console, "groupEnd").mockImplementation(() => {});
      let groupOut = "";
      let logOut = "";
      let tableArg: unknown[] = [];
      try {
        profiler.printReport();
        groupOut = joinedCalls(groupSpy);
        logOut = joinedCalls(logSpy);
        tableArg = tableSpy.mock.calls[0][0] as unknown[];
      } finally {
        groupSpy.mockRestore();
        logSpy.mockRestore();
        tableSpy.mockRestore();
        groupEndSpy.mockRestore();
      }

      expect(groupOut).toContain("Performance Profile");
      expect(logOut).toContain("Total Duration: 0.00ms");
      expect(tableArg).toHaveLength(0);
    });

    it("printTimeline prints tree glyphs and section names inside a group", () => {
      profiler.start("outer");
      profiler.start("inner");
      profiler.end("inner");
      profiler.end("outer");

      const groupSpy = spyOn(console, "group").mockImplementation(() => {});
      const logSpy = spyOn(console, "info").mockImplementation(() => {});
      const groupEndSpy = spyOn(console, "groupEnd").mockImplementation(() => {});
      let groupOut = "";
      let output = "";
      let groupEndCalls = 0;
      try {
        profiler.printTimeline();
        groupOut = joinedCalls(groupSpy);
        output = joinedCalls(logSpy);
        groupEndCalls = groupEndSpy.mock.calls.length;
      } finally {
        groupSpy.mockRestore();
        logSpy.mockRestore();
        groupEndSpy.mockRestore();
      }

      expect(groupOut).toContain("Profile Timeline");
      expect(output).toContain("outer");
      expect(output).toContain("inner");
      expect(output).toContain("└─");
      expect(output).toContain(COLORS.purple);
      expect(groupEndCalls).toBe(1);
    });
  });
});

describe("Profiler (server branch)", () => {
  let serverProfiler: ProfilerModule["profiler"];

  beforeEach(async () => {
    const mod = await importServerBranch<ProfilerModule>("../profiler");
    serverProfiler = mod.profiler;
    serverProfiler.clear();
    serverProfiler.setEnabled(true);
  });

  afterEach(() => {
    serverProfiler.clear();
  });

  it("printReport uses ANSI styling outside the browser", () => {
    serverProfiler.profile("srv", () => undefined);

    const logSpy = spyOn(console, "info").mockImplementation(() => {});
    let output = "";
    try {
      serverProfiler.printReport();
      output = joinedCalls(logSpy);
    } finally {
      logSpy.mockRestore();
    }

    expect(output).toContain("Performance Profile");
    expect(output).toContain("\x1b[35m"); // ANSI.magenta
    expect(output).toContain("Total Duration:");
    expect(output).toContain("srv");
    expect(output).toContain("█");
  });

  it("printTimeline uses ANSI glyphs and colors outside the browser", () => {
    serverProfiler.start("srv-outer");
    serverProfiler.start("srv-inner");
    serverProfiler.end("srv-inner");
    serverProfiler.end("srv-outer");

    const logSpy = spyOn(console, "info").mockImplementation(() => {});
    let output = "";
    try {
      serverProfiler.printTimeline();
      output = joinedCalls(logSpy);
    } finally {
      logSpy.mockRestore();
    }

    expect(output).toContain("Profile Timeline");
    expect(output).toContain("srv-outer");
    expect(output).toContain("srv-inner");
    expect(output).toContain("└─");
    expect(output).toContain("\x1b[35m"); // ANSI.magenta for names
  });
});
