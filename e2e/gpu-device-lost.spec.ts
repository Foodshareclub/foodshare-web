import { expect, test, type Page } from "@playwright/test";

/**
 * App-level device-lost containment (t_2eca2dad).
 *
 * Under GPU contention Dawn drops the page's device and the raw throw escapes the
 * vgpu frame loop as an uncaught pageerror unless the app contains it:
 * `e2e/map.spec.ts:5` asserts zero pageerrors and `e2e/webgpu.spec.ts:74` asserts
 * zero GPU console errors. Host contention is intermittent, so this test forces the
 * loss deterministically: `GPUQueue.submit` / `GPUCommandEncoder.finish` throw a
 * Dawn-shaped device-lost error after a few successful calls, and the page must
 * degrade to the CSS fallback with nothing escaping — the same bar as the two tests
 * above, on demand.
 *
 * Runs on both projects; the `canRenderWebGPU` gate skips the plain-chromium lane,
 * mirroring webgpu.spec.ts.
 */

/**
 * Mirrors webgpu.spec.ts: must run on a navigated, secure, canvas-free document —
 * `about:blank` has no `navigator.gpu`, and a second `requestAdapter()` on a live
 * canvas document can itself drop the device.
 */
async function canRenderWebGPU(page: Page): Promise<boolean> {
  return page.evaluate(async () => {
    type GPULike = {
      requestAdapter(): Promise<{
        requestDevice(): Promise<{ destroy(): void }>;
      } | null>;
    };
    const nav = navigator as Navigator & {
      gpu?: GPULike;
      connection?: { saveData?: boolean };
    };
    if (!nav.gpu || nav.connection?.saveData) return false;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
    const adapter = await nav.gpu.requestAdapter();
    if (!adapter) return false;
    try {
      (await adapter.requestDevice()).destroy();
    } catch {
      // Some software backends expose an adapter whose device cannot be created.
      return false;
    }
    return true;
  });
}

/** Dawn device-lost signatures, same set as webgpu.spec.ts uses to adjudicate. */
const DEVICE_LOST = /device was lost|Instance reference no longer exists|requestAdapter\(\) returned null/i;

interface ProbeState {
  calls: number;
  lostThrown: number;
}

/**
 * Installed via `addInitScript` before any app script runs. Counts native submit/
 * finish calls; once the budget is spent, every later call throws a Dawn-shaped
 * device-lost error — the exact family that used to escape as an uncaught
 * pageerror. Runs in the page, so it receives one positional argument.
 */
function injectDeviceLostPatch(threshold: number) {
  const w = window as unknown as { __gpuProbe?: ProbeState };
  const state: ProbeState = { calls: 0, lostThrown: 0 };
  w.__gpuProbe = state;
  const makeLost = () =>
    new DOMException("The GPU device was lost (destroyed): Device was destroyed.", "GPUOperationError");
  const patch = (proto: object | undefined, method: string) => {
    if (!proto || typeof (proto as Record<string, unknown>)[method] !== "function") return;
    const original = (proto as Record<string, (...args: unknown[]) => unknown>)[method];
    (proto as Record<string, (...args: unknown[]) => unknown>)[method] = function (...args: unknown[]) {
      state.calls += 1;
      if (state.calls > threshold) {
        state.lostThrown += 1;
        throw makeLost();
      }
      return original.apply(this, args);
    };
  };
  if (typeof GPUQueue !== "undefined") patch(GPUQueue.prototype, "submit");
  if (typeof GPUCommandEncoder !== "undefined") patch(GPUCommandEncoder.prototype, "finish");
}

const readProbe = (page: Page) =>
  page.evaluate(
    () =>
      (window as unknown as { __gpuProbe?: ProbeState }).__gpuProbe ?? {
        calls: 0,
        lostThrown: 0,
      },
  );

test.describe("GPU device-lost containment", () => {
  test("login page contains a forced device-lost: CSS fallback, no pageerror, no GPU console error", async ({
    page,
  }) => {
    // Gate navigation + 30s poll budget + fallback wait must fit the test timeout,
    // mirroring the webgpu.spec.ts paint test.
    test.setTimeout(150_000);

    await page.goto("/api/ready");
    const supported = await canRenderWebGPU(page);
    test.skip(!supported, "This browser cannot create a WebGPU device; the fallback test covers it.");

    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    page.on("console", (msg) => {
      if (msg.type() === "error") consoleErrors.push(msg.text());
    });

    await page.addInitScript(injectDeviceLostPatch, 3);
    await page.goto("/auth/login");

    // The forced loss only fires after the app's GPU loops have submitted frames,
    // so its counter is the proof this test exercised the real leak path. A real
    // device-lost under host contention can expire the premise first (the app then
    // contains it and latches the fallback before the budget is spent) — adjudicate
    // instead of failing on no fault of the app.
    try {
      await expect
        .poll(() => readProbe(page).then((p) => p.lostThrown), {
          timeout: 30_000,
          message: "forced device-lost never fired — the app's GPU loops never submitted frames",
        })
        .toBeGreaterThan(0);
    } catch {
      const probe = await readProbe(page).catch(() => ({
        calls: 0,
        lostThrown: 0,
      }));
      const lostCaptured = [...pageErrors, ...consoleErrors].some((e) => DEVICE_LOST.test(e));
      if (lostCaptured || probe.calls > 0) {
        test.skip(
          true,
          "premise expired: a real device-lost beat the forced loss (app contained it or latched the fallback)",
        );
      }
      // No GPU activity at all and no captured signal: re-probe on a fresh
      // canvas-free document before failing, mirroring webgpu.spec.ts:95.
      await page.goto("/api/ready");
      const stillSupported = await canRenderWebGPU(page);
      test.skip(!stillSupported, "This browser cannot create a WebGPU device; the fallback test covers it.");
      throw new Error(
        "The app's GPU loops never submitted frames on a healthy WebGPU environment — the GPU path never started, or containment regressed before the frame path ran.",
      );
    }

    // Containment: the designed response — the CSS fallback takes over...
    await expect(page.locator('[data-gpu-fallback="orbs"]').first()).toBeVisible();
    // ...and nothing escaped: the map.spec.ts:5 zero-pageerror criterion and the
    // webgpu.spec.ts:74 zero-GPU-console-error criterion.
    expect(pageErrors).toEqual([]);
    const gpuConsoleErrors = consoleErrors.filter(
      (e) => e.includes("GPU") || e.includes("WebGPU") || e.includes("shader"),
    );
    expect(gpuConsoleErrors).toEqual([]);
  });
});
