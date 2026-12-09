import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { Frame, Gpu } from "vgpu";
import { safeFrameLoop } from "@/lib/gpu/safeFrameLoop";

/**
 * Regression cover for the device-lost leak (t_2eca2dad): a Dawn device-lost throw
 * from encoder.finish()/queue.submit() used to escape vgpu's frame loop as an
 * uncaught pageerror, bypassing the app's fail()/CSS fallback. safeFrameLoop owns the
 * rAF tick and must deliver every throw to onError exactly once, then stop.
 *
 * These tests are pure logic: rAF is pumped manually and openFrame is injected, so no
 * WebGPU environment (and no vgpu runtime) is needed.
 */

const FRAME = {} as Frame;
const GPU = {} as Gpu;

let queued: ((timestamp: number) => void)[] = [];
let now = 0;
const originalRaf = globalThis.requestAnimationFrame;
const originalCaf = globalThis.cancelAnimationFrame;

function pump(timestamp: number) {
  now = timestamp;
  const batch = queued;
  queued = [];
  for (const fn of batch) fn(timestamp);
}

function makeOpenFrame(impl?: (callNumber: number) => void) {
  const calls: number[] = [];
  const fn = (gpu: Gpu, cb: (frame: Frame) => void): Frame => {
    calls.push(now);
    impl?.(calls.length);
    cb(FRAME);
    return FRAME;
  };
  return { fn, calls };
}

beforeEach(() => {
  queued = [];
  now = 0;
  globalThis.requestAnimationFrame = ((fn: (timestamp: number) => void) => {
    queued.push(fn);
    return queued.length;
  }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
});

afterEach(() => {
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.cancelAnimationFrame = originalCaf;
});

describe("safeFrameLoop", () => {
  test("runs the render callback once per pumped tick and passes the frame through", () => {
    const { fn, calls } = makeOpenFrame();
    const seen: Frame[] = [];
    safeFrameLoop(fn, GPU, (frame) => seen.push(frame), { onError: () => {} });

    pump(0);
    pump(33);
    expect(calls.length).toBe(2);
    expect(seen).toEqual([FRAME, FRAME]);
  });

  test("a device-lost throw from the frame path is delivered to onError once and stops the loop", () => {
    const lost = new DOMException("The GPU device was lost (destroyed): Device was destroyed.", "GPUOperationError");
    const { fn, calls } = makeOpenFrame((callNumber) => {
      if (callNumber !== 2) return;
      // Simulate vgpu's Frame.submit() rethrowing a raw Dawn error (no VGPU code)
      // on the second frame, which used to escape the rAF tick as an uncaught
      // pageerror.
      throw lost;
    });
    const errors: unknown[] = [];
    safeFrameLoop(fn, GPU, () => {}, {
      onError: (error) => errors.push(error),
    });

    pump(0); // first frame OK
    pump(33); // frame path throws -> onError
    pump(66); // loop must be dead: no further openFrame calls
    pump(99);

    expect(calls.length).toBe(2);
    expect(errors).toEqual([lost]);
  });

  test("a throwing onError does not propagate out of the tick", () => {
    const lost = new DOMException("lost", "GPUOperationError");
    const { fn } = makeOpenFrame(() => {
      throw lost;
    });
    safeFrameLoop(fn, GPU, () => {}, {
      onError: () => {
        throw new Error("fallback response failed");
      },
    });

    // If containment broke, the throw would surface here instead of being contained.
    expect(() => pump(0)).not.toThrow();
    expect(queued.length).toBe(0); // loop stopped
  });

  test("an fps-throttled loop skips ticks closer than the interval", () => {
    const { fn, calls } = makeOpenFrame();
    safeFrameLoop(fn, GPU, () => {}, { fps: 10, onError: () => {} });

    pump(0); // 0 >= 0 -> runs
    pump(50); // 50 - 0 < 100ms -> skipped
    pump(100); // 100 - 0 >= 100ms -> runs
    expect(calls).toEqual([0, 100]);
  });

  test("a callback that stops the loop enqueues no final no-op tick", () => {
    const { fn, calls } = makeOpenFrame();
    let handle: ReturnType<typeof safeFrameLoop> | undefined;
    handle = safeFrameLoop(fn, GPU, () => handle?.stop(), {
      onError: () => {},
    });

    pump(0); // render stops the loop
    expect(queued.length).toBe(0);
    pump(33);
    expect(calls.length).toBe(1);
  });

  test("stop() is idempotent and prevents future ticks", () => {
    const { fn, calls } = makeOpenFrame();
    const handle = safeFrameLoop(fn, GPU, () => {}, { onError: () => {} });

    handle.stop();
    handle.stop();
    pump(0);
    pump(33);
    expect(calls.length).toBe(0);
    expect(queued.length).toBe(0);
  });
});
