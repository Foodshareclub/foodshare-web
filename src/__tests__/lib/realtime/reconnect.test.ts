/**
 * Reconnect backoff curve (t_9fa2d559).
 */

import { describe, expect, it } from "bun:test";
import { computeBackoffDelay } from "@/lib/realtime/reconnect";

describe("computeBackoffDelay", () => {
  it("doubles from the base up to the ceiling (deterministic)", () => {
    expect(computeBackoffDelay(0, 1000, 30000, false)).toBe(1000);
    expect(computeBackoffDelay(1, 1000, 30000, false)).toBe(2000);
    expect(computeBackoffDelay(2, 1000, 30000, false)).toBe(4000);
    expect(computeBackoffDelay(3, 1000, 30000, false)).toBe(8000);
  });

  it("caps at the ceiling", () => {
    expect(computeBackoffDelay(10, 1000, 30000, false)).toBe(30000);
    expect(computeBackoffDelay(50, 1000, 30000, false)).toBe(30000);
  });

  it("treats negative attempts as the first slot", () => {
    expect(computeBackoffDelay(-3, 1000, 30000, false)).toBe(1000);
  });

  it("jitter stays within [half, full] of the exponential slot", () => {
    for (let i = 0; i < 50; i++) {
      const d = computeBackoffDelay(2, 1000, 30000, true); // slot = 4000
      expect(d).toBeGreaterThanOrEqual(2000);
      expect(d).toBeLessThanOrEqual(4000);
    }
  });
});
