"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Clock, Frame, FrameLoopHandle, Gpu, Surface } from "vgpu";
import { acquireGPU, releaseGPU } from "./GPUDevicePool";
import { safeFrameLoop } from "./safeFrameLoop";

export interface WebGPUState {
  supported: boolean;
  loading: boolean;
  error: Error | null;
}

function detectWebGPUSupport(): boolean {
  if (typeof navigator === "undefined") return false;
  return "gpu" in navigator && Boolean(navigator.gpu);
}

/**
 * Detects WebGPU browser support after hydration.
 * Returns a stable reference across re-renders.
 */
export function useWebGPU(): WebGPUState {
  // A cached client capability must not change the first hydration render.
  const [state, setState] = useState<WebGPUState>({ supported: false, loading: true, error: null });

  useEffect(() => {
    let cancelled = false;

    async function check() {
      try {
        const supported = detectWebGPUSupport();
        if (cancelled) return;
        setState({ supported, loading: false, error: null });
      } catch (err) {
        if (cancelled) return;
        setState({
          supported: false,
          loading: false,
          error: err instanceof Error ? err : new Error(String(err)),
        });
      }
    }

    check();
    return () => {
      cancelled = true;
    };
  }, []);

  return state;
}

/**
 * Initialize vgpu lazily — only when the component actually needs GPU.
 * Uses the shared device pool so multiple components share one GPUDevice.
 * Returns a ref-stable init function and cleanup.
 */
export function useGPUInit() {
  const gpuRef = useRef<{
    gpu: Gpu;
    canvasSurface: Surface;
    time: Clock;
    frame: typeof import("vgpu").frame;
  } | null>(null);
  const loopRef = useRef<FrameLoopHandle | null>(null);
  const hasAcquired = useRef(false);

  const initGPU = useCallback(async (canvas: HTMLCanvasElement) => {
    if (gpuRef.current) return gpuRef.current;

    const { surface, clock, frame } = await import("vgpu");

    const { gpu } = await acquireGPU();
    hasAcquired.current = true;

    const canvasSurface = surface(gpu, canvas, { dpr: [1, 2] });
    const time = clock(gpu);

    gpuRef.current = { gpu, canvasSurface, time, frame };
    return gpuRef.current;
  }, []);

  const startLoop = useCallback(
    (callback: (frame: Frame, ctx: { time: number; texel: readonly [number, number] }) => void) => {
      if (!gpuRef.current) return;
      const { gpu, canvasSurface, time, frame } = gpuRef.current;

      // Device-lost containment (t_2eca2dad): the callback reads surface getters that
      // assert a live device, so a lost device can throw here; safeFrameLoop stops the
      // loop and reports instead of leaking an uncaught error.
      loopRef.current = safeFrameLoop(
        frame,
        gpu,
        (current) => {
          callback(current, {
            time: time.time,
            texel: canvasSurface.texelSize,
          });
        },
        {
          onError: (error) => {
            if (process.env.NODE_ENV === "development") {
              console.warn("[GPU] useGPUInit: stopping the loop", error);
            }
          },
        },
      );
    },
    [],
  );

  const cleanup = useCallback(() => {
    loopRef.current?.stop();
    gpuRef.current = null;
    loopRef.current = null;
    if (hasAcquired.current) {
      try {
        releaseGPU();
      } catch {
        // Device-lost containment: releasing a lost device must not throw.
      }
      hasAcquired.current = false;
    }
  }, []);

  return { initGPU, startLoop, cleanup };
}
