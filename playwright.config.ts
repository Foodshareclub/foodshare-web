import { defineConfig, devices } from "@playwright/test";

/**
 * Forward only the environment variables that are actually set.
 *
 * `process.env.X || ""` exports an empty string for every variable the
 * shell does not carry, and in this toolchain an already-set shell
 * variable — even an empty one — beats `.env.local` (Bun loads the env
 * files without overriding what is already in the environment). The empty
 * strings therefore shadowed the real values: the web server booted with
 * `createServerClient("", "")` in `src/proxy.ts` and crash-looped per
 * request. A variable that is set is forwarded verbatim; one that is not
 * set is left for the env files to supply.
 */
export function passthroughEnv(names: string[]): Record<string, string> {
  const forwarded: Record<string, string> = {};
  for (const name of names) {
    const value = process.env[name];
    if (value !== undefined) forwarded[name] = value;
  }
  return forwarded;
}

/**
 * Playwright configuration for FoodShare E2E tests
 * @see https://playwright.dev/docs/test-configuration
 */
export default defineConfig({
  // Test directory
  testDir: "./e2e",

  // The visual-regression suite has its own config and snapshots
  // (`playwright.visual.config.ts`); keep it out of the sharded e2e runs.
  testIgnore: ["visual/**"],

  // Warm the dev server's on-demand route compilation before the first
  // test hits it — see the file for the cold-start storm this prevents.
  globalSetup: "./e2e/global-setup.ts",

  // Run tests in parallel
  fullyParallel: true,

  // Fail the build on CI if you accidentally left test.only in the source code
  forbidOnly: !!process.env.CI,

  // Retry failed tests (helps with flaky tests in SSR apps)
  retries: process.env.CI ? 1 : 0,

  // Limit parallel workers on CI (GitHub runners have 2 cores).
  //
  // Locally this is a small fixed number, not the core count. The dev server
  // renders Server Components in a single process and heavy pages serialize
  // through that pipeline: measured 2026-12-07 on a 30-core host, the home
  // page costs ~0.9 s of application code alone, but 15 concurrent renders
  // (Playwright's default here) pushed each to 8.4-9.8 s, and with
  // browser-side chunk/hydration contention on top, page loads landed at
  // 19-30 s — at or past the 30 s navigationTimeout, which is the shape of
  // the mass goto-timeout failures. 4 concurrent renders keep loads around
  // 5-8 s, with margin under the timeout on a host shared with other work.
  workers: process.env.CI ? 2 : 4,

  // Global timeout for each test (SSR apps may need more time)
  timeout: 60000,

  // Expect timeout (for assertions)
  expect: {
    timeout: 15000,
  },

  // Reporter configuration
  reporter: [["html", { open: "never" }], ["list"], ["blob"]],

  // Shared settings for all projects
  use: {
    // Base URL for navigation
    baseURL: process.env.PLAYWRIGHT_BASE_URL || "http://localhost:3030",

    // Timeouts for navigation and actions (SSR/streaming needs more time)
    navigationTimeout: 30000,
    actionTimeout: 15000,

    // Collect trace when retrying failed tests
    trace: "on-first-retry",

    // Screenshot on failure
    screenshot: "only-on-failure",

    // Video on failure
    video: "on-first-retry",
  },

  // Configure projects for major browsers
  projects: [
    {
      name: "chromium",
      use: { ...devices["Desktop Chrome"] },
    },

    // WebGPU-enabled Chromium for GPU shader tests
    {
      name: "chromium-webgpu",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: {
          args: [
            "--enable-unsafe-webgpu",
            // Match vgpu's documented Linux software WebGPU preset. Selecting
            // Vulkan alone can expose an adapter whose canvas device is lost.
            ...(process.platform === "linux"
              ? [
                  "--enable-features=Vulkan",
                  "--use-angle=vulkan",
                  "--use-vulkan=swiftshader",
                  "--use-webgpu-adapter=swiftshader",
                  "--disable-vulkan-surface",
                ]
              : []),
          ],
        },
      },
    },

    // Uncomment to add more browsers
    // {
    //   name: 'firefox',
    //   use: { ...devices['Desktop Firefox'] },
    // },
    // {
    //   name: 'webkit',
    //   use: { ...devices['Desktop Safari'] },
    // },

    // Mobile viewports
    // {
    //   name: 'Mobile Chrome',
    //   use: { ...devices['Pixel 5'] },
    // },
    // {
    //   name: 'Mobile Safari',
    //   use: { ...devices['iPhone 12'] },
    // },
  ],

  // Run local dev server before starting tests (skip if SKIP_WEBSERVER is set)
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
              "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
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
