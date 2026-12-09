"use client";

import { useGPUContext } from "@/lib/gpu";
import { safeFrameLoop } from "@/lib/gpu/safeFrameLoop";
import { initGPURender } from "@/lib/gpu/useGPURender";
import { useSmoothScrollGPU } from "@/lib/gpu/useScrollGPU";
import { useEffect, useRef } from "react";
import type { FrameLoopHandle } from "vgpu";

interface HeroParticlesProps {
  className?: string;
  count?: number;
  opacity?: number;
}

/**
 * GPU hero particles — 200+ floating particles with scroll parallax.
 * Replaces Framer Motion particle arrays.
 *
 * Uses shared GPU device pool. Scroll is already via ref (good).
 */
export function HeroParticles({ className = "", count = 200, opacity = 1 }: HeroParticlesProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const { supported } = useGPUContext();
  const scroll = useSmoothScrollGPU(0.05);
  const loopRef = useRef<FrameLoopHandle | null>(null);
  const renderRef = useRef<Awaited<ReturnType<typeof initGPURender>> | null>(null);
  const scrollRef = useRef(0);

  // Keep scroll ref in sync without re-triggering effect
  useEffect(() => {
    scrollRef.current = scroll;
  }, [scroll]);

  useEffect(() => {
    if (!supported || !canvasRef.current) return;

    let cancelled = false;

    // A decorative canvas has no CSS variant here: on any frame or init failure the
    // loop stops and the canvas stays blank. The warn is the dev-only signal; nothing
    // may escape as an uncaught error (device-lost lands here under GPU contention —
    // t_2eca2dad).
    const reportFailure = (error: unknown) => {
      if (process.env.NODE_ENV === "development") {
        console.warn("[GPU] HeroParticles: stopping the loop", error);
      }
    };

    async function start() {
      const { draw, frame, clock } = await import("vgpu");
      const shader = (await import("./HeroParticles.wgsl")).default;

      const render = await initGPURender({ canvasRef, enabled: true });
      if (cancelled) {
        render.dispose();
        return;
      }

      renderRef.current = render;

      const particles = draw(render.gpu, {
        shader,
        label: "HeroParticles",
        vertices: 3,
        instances: count,
        set: {
          params: {
            time: 0,
            scroll: 0,
            resolution: render.surface.size,
            particleCount: count,
          },
        },
      });

      await render.warmUp(particles);

      const unsubResize = render.surface.onResize(() => {
        try {
          particles.set({ params: { resolution: render.surface.size } });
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
          particles.set({
            params: {
              time: time.time,
              scroll: scrollRef.current,
              resolution: render.surface.size,
              particleCount: count,
            },
          });
          current.pass(render.surface, particles);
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
  }, [supported, count]);

  if (!supported) return null;

  return (
    <canvas
      ref={canvasRef}
      className={`absolute inset-0 w-full h-full pointer-events-none ${className}`}
      style={{ opacity, zIndex: 1 }}
    />
  );
}
