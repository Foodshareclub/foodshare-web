"use client";

import { useGPUContext } from "@/lib/gpu";
import { acquireGPU, releaseGPU } from "@/lib/gpu/GPUDevicePool";
import { safeFrameLoop } from "@/lib/gpu/safeFrameLoop";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FrameLoopHandle, draw, surface } from "vgpu";

interface ConfettiGPUResources {
  gpu: unknown;
  canvasSurface: ReturnType<typeof surface>;
  confetti: ReturnType<typeof draw>;
}

interface GPUConfettiProps {
  /** Trigger a confetti burst */
  active?: boolean;
  /** Number of particles (default: 5000) */
  particles?: number;
  /** Duration in seconds (default: 3) */
  duration?: number;
  className?: string;
}

/**
 * GPU-accelerated confetti particle system.
 * Renders 5000+ particles at 60fps using instanced vertex shaders.
 * Falls back to canvas-confetti on unsupported browsers.
 *
 * Uses shared GPU device pool. Pre-warms pipeline on first burst.
 */
export function GPUConfetti({ active = false, particles = 5000, duration = 3, className = "" }: GPUConfettiProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { supported } = useGPUContext();
  const loopRef = useRef<FrameLoopHandle | null>(null);
  const gpuRef = useRef<ConfettiGPUResources | null>(null);
  const hasAcquired = useRef(false);
  const [burstTime, setBurstTime] = useState(-10);

  // Trigger burst — deferred to the next frame so the effect body stays
  // free of synchronous setState (the loop reads burstTime when it starts)
  useEffect(() => {
    if (!active) return;
    const raf = requestAnimationFrame(() => {
      setBurstTime(performance.now() / 1000);
    });
    return () => cancelAnimationFrame(raf);
  }, [active]);

  useEffect(() => {
    if (!supported || !canvasRef.current) return;
    if (burstTime < 0) return;

    let cancelled = false;

    // Device-lost containment: the burst is transient — stop the loop, warn in dev,
    // and nothing escapes as an uncaught error (t_2eca2dad).
    const reportFailure = (error: unknown) => {
      if (process.env.NODE_ENV === "development") {
        console.warn("[GPU] GPUConfetti: stopping the burst", error);
      }
    };

    async function start() {
      const { draw, surface, frame, clock } = await import("vgpu");
      const shader = (await import("./GPUConfetti.wgsl")).default;

      const { gpu } = await acquireGPU();
      hasAcquired.current = true;

      if (cancelled) {
        releaseGPU();
        return;
      }

      const canvasSurface = surface(gpu, canvasRef.current!, { dpr: [1, 2], autoResize: true });

      const confetti = draw(gpu, {
        shader,
        label: "GPUConfetti",
        vertices: 3,
        instances: particles,
        set: {
          params: {
            time: 0,
            burstTime,
            resolution: canvasSurface.size,
          },
        },
      });

      // Pre-warm pipeline
      try {
        await confetti.compile(canvasSurface);
      } catch {
        // best-effort
      }

      const time = clock(gpu);
      gpuRef.current = { gpu, canvasSurface, confetti };

      const stopTime = burstTime + duration;

      loopRef.current = safeFrameLoop(
        frame,
        gpu,
        (current) => {
          const now = time.time;
          if (now > stopTime) {
            loopRef.current?.stop();
            return;
          }
          confetti.set({
            params: { time: now, burstTime, resolution: canvasSurface.size },
          });
          current.pass(canvasSurface, confetti);
        },
        { onError: reportFailure },
      );
    }

    void start().catch(reportFailure);

    return () => {
      cancelled = true;
      loopRef.current?.stop();
      loopRef.current = null;
      gpuRef.current = null;
      if (hasAcquired.current) {
        try {
          releaseGPU();
        } catch {
          // Device-lost containment: releasing a lost device must not throw.
        }
        hasAcquired.current = false;
      }
    };
  }, [supported, burstTime, particles, duration]);

  // Fallback: canvas-confetti
  if (!supported) {
    return null; // Caller should use canvas-confetti directly
  }

  return (
    <canvas
      ref={canvasRef}
      className={`absolute inset-0 w-full h-full pointer-events-none ${className}`}
      style={{ zIndex: 50 }}
    />
  );
}

/**
 * Hook that returns a trigger function for GPU confetti.
 * Falls back to canvas-confetti automatically.
 */
export function useConfetti() {
  const { supported } = useGPUContext();
  const [active, setActive] = useState(false);

  const trigger = useCallback(async () => {
    if (supported) {
      setActive(true);
      setTimeout(() => setActive(false), 100);
    } else {
      // Fallback to canvas-confetti
      const confetti = (await import("canvas-confetti")).default;
      confetti({
        particleCount: 100,
        spread: 70,
        origin: { y: 0.6 },
        colors: ["#FF2D55", "#00A699", "#FFD700"],
      });
    }
  }, [supported]);

  return { trigger, active };
}
