import { defineConfig, devices } from "@playwright/test";

import { passthroughEnv } from "./playwright.config";

/**
 * Playwright configuration for the Liquid Glass visual-regression suite.
 *
 * Deliberately separate from `playwright.config.ts` (the sharded e2e runs):
 * visual regression needs frozen animations, a fixed viewport, deterministic
 * color-scheme contexts, and zero retries — none of which the latency-tolerant
 * e2e suite wants. The main config `testIgnore`s `visual/**` so the two never
 * collide.
 *
 * Baselines are committed PNGs under `e2e/visual/visual-regression-snapshots/`
 * (template below suffixes project + platform). CI-linux/chromium is the gate;
 * see `e2e/visual/BASELINE.md` for the re-base rules.
 */

const PROJECT = "chromium";

export default defineConfig({
  testDir: "./e2e/visual",

  // One browser, fixed viewport: element screenshots must be pixel-stable.
  projects: [
    {
      name: PROJECT,
      use: {
        ...devices["Desktop Chrome"],
        viewport: { width: 1280, height: 900 },
      },
    },
  ],

  // Snapshot path: e2e/visual/visual-regression-snapshots/<name>-<project>-<platform>.png
  snapshotPathTemplate: "e2e/visual/visual-regression-snapshots/{arg}-{projectName}-{platform}{ext}",

  // A visual diff is a real signal, not a flake to retry away.
  retries: 0,
  workers: process.env.CI ? 2 : 4,
  fullyParallel: true,
  forbidOnly: !!process.env.CI,

  timeout: 60000,
  expect: {
    timeout: 15000,
    toHaveScreenshot: {
      // Per-pixel color tolerance and the fraction of pixels allowed to differ.
      // 0.01 is tight enough to catch a token/opacity regression on a
      // 288px cell while absorbing anti-aliasing noise between renders.
      maxDiffPixelRatio: 0.01,
      threshold: 0.2,
      // Freeze CSS animations/transitions and hide the caret so shimmer,
      // fade-in, and focus rings cannot contribute diff noise.
      animations: "disabled",
      caret: "hide",
    },
  },

  reporter: process.env.CI ? [["list"], ["blob"]] : [["list"], ["html", { open: "never" }]],

  use: {
    baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://localhost:3030",
    navigationTimeout: 30000,
    actionTimeout: 15000,
    // Deterministic rendering: clamp OS-level motion so base.css renders
    // motion-dependent surfaces in their settled state. Color scheme is set
    // per-test via test.use().
    contextOptions: { reducedMotion: "reduce" },
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "off",
  },

  // Same web-server contract as the main config (production build on CI,
  // dev server locally), sharing the passthrough-env logic so an empty shell
  // variable can never shadow `.env.local`.
  ...(process.env.SKIP_WEBSERVER === "true" || process.env.SKIP_WEBSERVER === "1"
    ? {}
    : {
        webServer: {
          command: process.env.CI ? "bun run start" : "bun run dev",
          url: "http://localhost:3030/api/ready",
          reuseExistingServer: !process.env.CI,
          timeout: 120 * 1000,
          env: {
            SKIP_ENV_VALIDATION: "true",
            ...passthroughEnv([
              "NEXT_PUBLIC_SUPABASE_URL",
              "NEXT_PUBLIC_SUPABASE_ANON_KEY",
              "SUPABASE_SERVICE_ROLE_KEY",
              "NEXT_PUBLIC_APP_URL",
              "NEXT_PUBLIC_SITE_URL",
              "NEXT_PUBLIC_SENTRY_DSN",
              "SENTRY_ORG",
              "SENTRY_PROJECT",
              "SENTRY_AUTH_TOKEN",
              "NEXT_PUBLIC_OAUTH_GOOGLE_ENABLED",
              "NEXT_PUBLIC_OAUTH_FACEBOOK_ENABLED",
              "NEXT_PUBLIC_OAUTH_APPLE_ENABLED",
              "NEXT_PUBLIC_OAUTH_GITHUB_ENABLED",
            ]),
          },
        },
      }),
});
