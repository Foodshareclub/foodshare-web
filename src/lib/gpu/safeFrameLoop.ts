import type { Frame, FrameLoopHandle, Gpu } from "vgpu";

/**
 * vgpu's `frame(gpu, cb)`, passed in by the caller. Every GPU component imports vgpu
 * lazily (unsupported browsers must not pay its bundle cost), so this module stays
 * type-only against vgpu and receives the function at the call site.
 */
export type OpenFrame = (gpu: Gpu, cb: (frame: Frame) => void) => Frame;

export interface SafeFrameLoopOptions {
  /** Target frame rate; omitted or <= 0 runs every animation frame (vgpu's default). */
  readonly fps?: number;
  /**
   * Receives the single error that ended the loop — typically a Dawn device-lost
   * throw from `encoder.finish()`/`queue.submit()`. The loop has already stopped;
   * run the designed fallback (CSS) here. Must not throw: containment is this
   * module's contract.
   */
  readonly onError: (error: unknown) => void;
}

/**
 * `frameLoop` with the device-lost leak contained (t_2eca2dad).
 *
 * vgpu's FrameRunner swallows only its own `VGPU-DEVICE-*` errors from the implicit
 * submit. A raw Dawn device-lost throw carries no VGPU code — it escapes the race
 * window before the device wrapper observes `gpu.lost` — so it propagates out of the
 * rAF tick as an uncaught pageerror, bypassing the app's fail()/CSS fallback entirely
 * (map.spec.ts:5 asserts zero pageerrors; webgpu.spec.ts:74 asserts zero GPU console
 * errors). This loop owns the tick and puts the callback, finish and submit inside one
 * try/catch: any throw stops the loop permanently — a lost device is never re-created
 * for the document, so retrying could not recover — and is delivered to `onError`
 * exactly once.
 *
 * Otherwise mirrors vgpu's frameLoop: fps throttling, idempotent `stop()`, and a
 * callback that stops the loop does not enqueue one final no-op tick.
 */
export function safeFrameLoop(
  openFrame: OpenFrame,
  gpu: Gpu,
  render: (frame: Frame) => void,
  options: SafeFrameLoopOptions,
): FrameLoopHandle {
  const { fps, onError } = options;
  const minIntervalMs = fps && fps > 0 ? 1000 / fps : 0;
  const request =
    globalThis.requestAnimationFrame ??
    ((fn: (timestamp: number) => void) => setTimeout(() => fn(performance.now()), 16) as unknown as number);
  const cancel = globalThis.cancelAnimationFrame ?? ((id: number) => clearTimeout(id));
  let stopped = false;
  let lastFrameMs: number | undefined;
  let id = 0;

  const tick = (timestamp: number) => {
    if (stopped) return;
    if (lastFrameMs === undefined || minIntervalMs <= 0 || timestamp - lastFrameMs >= minIntervalMs) {
      lastFrameMs = timestamp;
      try {
        // frame(gpu, cb) advances the clock and submits in its finally, so a throw
        // from finish()/submit() lands here instead of escaping the tick.
        openFrame(gpu, render);
      } catch (error) {
        stopped = true;
        try {
          onError(error);
        } catch {
          // A failing fallback response must not become the pageerror this loop
          // exists to contain.
        }
        return;
      }
    }
    // The callback (or onError) may have stopped the loop; do not enqueue one
    // final no-op tick after stop() already canceled the pending id.
    if (!stopped) id = request(tick);
  };
  id = request(tick);

  return {
    stop() {
      stopped = true;
      cancel(id);
    },
  };
}
