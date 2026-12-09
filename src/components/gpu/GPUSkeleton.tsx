"use client";

import { useGPUContext } from "@/lib/gpu";
import { safeFrameLoop } from "@/lib/gpu/safeFrameLoop";
import { initGPURender } from "@/lib/gpu/useGPURender";
import { useEffect, useRef } from "react";
import type { FrameLoopHandle } from "vgpu";

// Pool of stable placeholder ids; `count` only ever needs a small subset of these.
const GPU_SKELETON_LIST_KEYS = Array.from({ length: 24 }, (_, i) => `gpu-skeleton-${i}`);

interface GPUSkeletonProps {
  className?: string;
  width?: string | number;
  height?: string | number;
  rounded?: string;
}

/**
 * GPU-accelerated loading skeleton with animated shimmer.
 * Falls back to CSS pulse animation on unsupported browsers.
 *
 * Uses shared GPU device pool. Pre-warms pipeline.
 */
export function GPUSkeleton({
  className = "",
  width = "100%",
  height = "20px",
  rounded = "rounded-xl",
}: GPUSkeletonProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { supported } = useGPUContext();
  const loopRef = useRef<FrameLoopHandle | null>(null);
  const renderRef = useRef<Awaited<ReturnType<typeof initGPURender>> | null>(null);

  useEffect(() => {
    if (!supported || !canvasRef.current) return;

    let cancelled = false;

    // Same containment as HeroParticles: a lost device stops the loop, the CSS
    // pulse skeleton stays mounted, and nothing escapes as an uncaught error.
    const reportFailure = (error: unknown) => {
      if (process.env.NODE_ENV === "development") {
        console.warn("[GPU] GPUSkeleton: stopping the loop", error);
      }
    };

    async function start() {
      const { effect, frame, clock } = await import("vgpu");
      const shader = (await import("./GPUSkeleton.wgsl")).default;

      const render = await initGPURender({ canvasRef, enabled: true });
      if (cancelled) {
        render.dispose();
        return;
      }

      renderRef.current = render;

      const skeleton = effect(render.gpu, shader, {
        label: "GPUSkeleton",
        set: { params: { time: 0, resolution: render.surface.size, borderRadius: 12 } },
      });

      await render.warmUp(skeleton);

      const unsubResize = render.surface.onResize(() => {
        try {
          skeleton.set({ params: { resolution: render.surface.size } });
        } catch (error) {
          reportFailure(error);
        }
      });
      render.onCleanup(unsubResize);

      const time = clock(render.gpu);

      loopRef.current = safeFrameLoop(
        frame,
        render.gpu,
        (current) => {
          skeleton.set({
            params: { time: time.time, resolution: render.surface.size, borderRadius: 12 },
          });
          current.pass(render.surface, skeleton);
        },
        { onError: reportFailure },
      );
    }

    void start().catch(reportFailure);

    return () => {
      cancelled = true;
      loopRef.current?.stop();
      loopRef.current = null;
      try {
        renderRef.current?.dispose();
      } catch {
        // Device-lost containment: teardown of a lost device must not throw.
      }
      renderRef.current = null;
    };
  }, [supported]);

  // CSS fallback
  if (!supported) {
    return <div className={`animate-pulse bg-muted ${rounded} ${className}`} style={{ width, height }} />;
  }

  return (
    <div className={`relative overflow-hidden ${rounded} ${className}`} style={{ width, height }}>
      <canvas ref={canvasRef} className="absolute inset-0 w-full h-full" />
    </div>
  );
}

/**
 * Compound skeleton for common layouts.
 */
export function GPUSkeletonCard({ className = "" }: { className?: string }) {
  return (
    <div className={`space-y-3 ${className}`}>
      <GPUSkeleton height="200px" rounded="rounded-2xl" />
      <GPUSkeleton width="60%" height="16px" />
      <GPUSkeleton width="40%" height="12px" />
    </div>
  );
}

export function GPUSkeletonList({ count = 5, className = "" }: { count?: number; className?: string }) {
  return (
    <div className={`space-y-4 ${className}`}>
      {Array.from({ length: count }).map((_, i) => (
        <div key={GPU_SKELETON_LIST_KEYS[i]} className="flex items-center gap-3">
          <GPUSkeleton width="48px" height="48px" rounded="rounded-full" />
          <div className="flex-1 space-y-2">
            <GPUSkeleton width="70%" height="14px" />
            <GPUSkeleton width="40%" height="10px" />
          </div>
        </div>
      ))}
    </div>
  );
}
