"use client";

import { useGPUContext } from "@/lib/gpu";
import { acquireGPU, releaseGPU } from "@/lib/gpu/GPUDevicePool";
import { safeFrameLoop } from "@/lib/gpu/safeFrameLoop";
import { useCallback, useEffect, useRef } from "react";
import type { FrameLoopHandle } from "vgpu";

interface ThemeTransitionProps {
  active: boolean;
  originX: number;
  originY: number;
  isDark: boolean;
  onComplete?: () => void;
}

/**
 * GPU-accelerated radial wipe theme transition.
 * Replaces DOM clip-path animation with a fullscreen fragment shader.
 *
 * Uses shared GPU device pool. Short-lived — only active during transition.
 */
export function ThemeTransition({ active, originX, originY, isDark, onComplete }: ThemeTransitionProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { supported } = useGPUContext();
  const loopRef = useRef<FrameLoopHandle | null>(null);
  const hasAcquired = useRef(false);

  useEffect(() => {
    if (!supported || !active || !canvasRef.current) return;

    let cancelled = false;

    // Device-lost containment: stop the loop, warn in dev, and close the transition
    // so the fullscreen wipe canvas never stays frozen mid-animation.
    const reportFailure = (error: unknown) => {
      if (process.env.NODE_ENV === "development") {
        console.warn("[GPU] ThemeTransition: stopping the transition", error);
      }
      onComplete?.();
    };

    async function start() {
      const { effect, surface, frame } = await import("vgpu");
      const shader = (await import("./ThemeTransition.wgsl")).default;

      const { gpu } = await acquireGPU();
      hasAcquired.current = true;

      if (cancelled) {
        releaseGPU();
        return;
      }

      const canvasSurface = surface(gpu, canvasRef.current!, { dpr: 1, autoResize: false });
      const maxRadius =
        Math.hypot(Math.max(originX, window.innerWidth - originX), Math.max(originY, window.innerHeight - originY)) *
        1.5;

      const transition = effect(gpu, shader, {
        label: "ThemeTransition",
        set: {
          params: {
            progress: 0,
            originX,
            originY,
            maxRadius,
            isDark: isDark ? 1.0 : 0.0,
            resolution: canvasSurface.size,
          },
        },
      });

      // Pre-warm
      try {
        await transition.compile(canvasSurface);
      } catch {
        // best-effort
      }

      const duration = 500; // ms
      const startTime = performance.now();

      loopRef.current = safeFrameLoop(
        frame,
        gpu,
        (current) => {
          const elapsed = performance.now() - startTime;
          const progress = Math.min(elapsed / duration, 1.0);

          if (progress >= 1.0) {
            loopRef.current?.stop();
            onComplete?.();
            return;
          }

          // Ease out cubic
          const eased = 1 - (1 - progress) ** 3;

          transition.set({
            params: {
              progress: eased,
              originX,
              originY,
              maxRadius,
              isDark: isDark ? 1.0 : 0.0,
              resolution: canvasSurface.size,
            },
          });
          current.pass(canvasSurface, transition);
        },
        { onError: reportFailure },
      );
    }

    void start().catch(reportFailure);

    return () => {
      cancelled = true;
      loopRef.current?.stop();
      loopRef.current = null;
      if (hasAcquired.current) {
        try {
          releaseGPU();
        } catch {
          // Device-lost containment: releasing a lost device must not throw.
        }
        hasAcquired.current = false;
      }
    };
  }, [supported, active, originX, originY, isDark, onComplete]);

  if (!supported || !active) return null;

  return (
    <canvas ref={canvasRef} className="fixed inset-0 w-screen h-screen pointer-events-none" style={{ zIndex: 99999 }} />
  );
}

/**
 * Hook to trigger GPU theme transition.
 * Falls back to DOM clip-path if WebGPU unavailable.
 */
export function useThemeTransition() {
  const { supported } = useGPUContext();

  const trigger = useCallback(
    (isDark: boolean, x: number, y: number) => {
      if (supported) {
        // GPU path handled by ThemeTransition component
        return { isDark, x, y, useGPU: true };
      }

      // Fallback: DOM clip-path (existing implementation)
      return { isDark, x, y, useGPU: false };
    },
    [supported],
  );

  return { trigger, gpuSupported: supported };
}
