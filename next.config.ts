import { withSentryConfig } from "@sentry/nextjs/config";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { CONFIGURED_IMAGE_PATTERNS, IMAGE_DEVICE_SIZES } from "./src/lib/image";
import { buildContentSecurityPolicy } from "./src/lib/security/csp";

const withNextIntl = createNextIntlPlugin();

const nextConfig: NextConfig = {
  // React Compiler - automatic memoization for +15-20% render performance
  reactCompiler: true,

  // Don't leak framework fingerprinting header (security + bytes)
  poweredByHeader: false,

  // Keep native binary deps external to the server bundle (smaller images).
  //
  // `sharp` is not a dependency of this app's own code — nothing imports it —
  // but Next's image optimizer `require`s it at runtime for every `/_next/image`
  // request, and it has no fallback. It stays a direct dependency for that
  // reason, and stays external so it is loaded from `node_modules` rather
  // than bundled.
  serverExternalPackages: ["sharp"],

  // Standalone output for minimal container images (the Containerfile copies
  // .next/standalone). Required for Quadlet/Podman deployment.
  output: "standalone",

  // Trim client bundles: tree-shake large icon/data libs via modular imports.
  //
  // Only the three TipTap packages are listed because the other three used to
  // be here and did nothing: `lucide-react`, `date-fns` and `lodash-es` are
  // already in Next's default optimizePackageImports list, so naming them again
  // was a no-op that read as if it were doing work.
  experimental: {
    optimizePackageImports: ["@tiptap/core", "@tiptap/react", "@tiptap/pm"],
    // Request Insights (Next 16.5): records local framework spans explaining
    // App Router request, render, fetch, and cache behavior in the dev-tools
    // indicator. Dev-only — zero production cost. Named by the caching
    // modernization card as the measurement surface for cache behavior.
    requestInsights: true,
  },

  // Match URL validation, including the legacy Firebase photos still in listings.
  images: {
    // Width ceiling for every optimizer delivery (t_f3c8fd6f): originals stay
    // in storage; renders cap at 2048px instead of Next's 3840 default tail.
    deviceSizes: [...IMAGE_DEVICE_SIZES],
    remotePatterns: CONFIGURED_IMAGE_PATTERNS,
  },

  // TypeScript is checked in CI (`bun run type-check`); fail builds on type errors.
  //
  // The image build turns the build-time check off and runs `bun run type-check`
  // itself, because the check `next build` performs needs the native TypeScript
  // compiler, and this project pins TypeScript 7.1.0-beta — a compiler that
  // ships as a per-platform binary. The image is built for linux/arm64, and the
  // lockfile has no resolution for the linux/arm64 variant of that binary: npm
  // published it after the lockfile was written, and Bun does not add a
  // platform variant to a lockfile that already has the package. So the check
  // fails in the image with "Unable to resolve
  // @typescript/typescript-linux-arm64" and the image is never built.
  //
  // `tsrs`, the checker this repository uses, does have a linux/arm64 binary
  // and is what the image runs instead. CI checks the same commit before the
  // image is built — `type-check`, which gates the `build` job — so the
  // image is never built from a commit nothing has checked.
  typescript: {
    ignoreBuildErrors: process.env.SKIP_BUILD_TYPECHECK === "true",
  },

  // HTML-limited bots that cannot execute JavaScript
  // These bots receive blocking metadata instead of streaming metadata
  // to ensure they always get complete meta tags in <head>
  htmlLimitedBots:
    /Googlebot|Bingbot|Yandex|YandexBot|DuckDuckBot|Slurp|Baiduspider|facebookexternalhit|Twitterbot|LinkedInBot|WhatsApp|TelegramBot|Applebot|PinterestBot|Discordbot|GPTBot|ChatGPT-User|PerplexityBot|Google-Extended|anthropic-ai|CCBot/,

  // Cache Components (PPR). Requires the static shell of a route to be
  // prerenderable and everything request-scoped to sit behind a Suspense
  // boundary; see the layout-level note in src/app/layout.tsx.
  cacheComponents: true,

  // Partial Prefetching. The companion half of cacheComponents and it was
  // never switched on, so every prefetched a link's *whole* route payload
  // rather than the static part of it — the part that would actually let the
  // navigation commit instantly. It requires cacheComponents; the config
  // validation throws without it.
  //
  // Measured caveat: with the root layout's boundary currently above the whole
  // page tree, the static shell of a route is close to empty, so there is less
  // to prefetch than there should be. Fixing the boundary is what makes this
  // setting worth much; both are tracked by the same route-by-route work.
  partialPrefetching: true,

  // Full caching profile — revalidation times per data layer resource
  cacheLife: {
    // The year the footer is written for. It changes once a year, and an
    // hour of staleness is the worst anyone can see.
    year: { stale: 3600, revalidate: 3600, expire: 86400 },
    // Short-lived (real-time data, chat, notifications)
    short: { stale: 30, revalidate: 30, expire: 300 },
    // Products cache — 60s revalidation (frequently updated inventory)
    products: { stale: 300, revalidate: 60, expire: 3600 },
    // Product detail — 120s revalidation
    "product-detail": { stale: 300, revalidate: 120, expire: 3600 },
    // Product locations — 300s revalidation
    "product-locations": { stale: 300, revalidate: 300, expire: 3600 },
    // Public stats — homepage hero and category counts. Counts move as
    // listings are posted and arranged, so a short revalidate keeps them
    // fresh without a query per request. Prerender-eligible: the homepage
    // is the highest-traffic route and the counts belong in its static shell.
    "public-stats": { stale: 300, revalidate: 120, expire: 1800 },
    // Profiles — 300s revalidation
    profiles: { stale: 300, revalidate: 300, expire: 3600 },
    // Profile stats — 600s revalidation
    "profile-stats": { stale: 300, revalidate: 600, expire: 7200 },
    // Challenges — 300s revalidation
    challenges: { stale: 300, revalidate: 300, expire: 3600 },
    // Challenge leaderboard — 120s revalidation
    "challenge-leaderboard": { stale: 300, revalidate: 120, expire: 3600 },
    // Forum threads — 120s revalidation
    forum: { stale: 300, revalidate: 120, expire: 3600 },
    // Chat — 30s revalidation (real-time)
    chat: { stale: 30, revalidate: 30, expire: 300 },
    // Admin stats — 300s revalidation
    "admin-stats": { stale: 300, revalidate: 300, expire: 3600 },
    // Email system — 60s revalidation
    email: { stale: 60, revalidate: 60, expire: 600 },
    // Post activity — 60s revalidation
    "post-activity": { stale: 60, revalidate: 60, expire: 600 },
    // Long-lived (rarely changing, evergreen content)
    long: { stale: 3600, revalidate: 3600, expire: 86400 },
    /**
     * Deliberately *not* prerender-eligible.
     *
     * Per the bundled Next.js docs, a cache life with `expire` under 5 minutes
     * is excluded from prerenders and becomes a dynamic hole resolved at request
     * time. That is exactly what a read needs when the build cannot reach the
     * database: the function never runs during the build, so nothing can be
     * baked into a prerendered segment, and at runtime the entry is still
     * reused for `stale` seconds — so a repeat visitor within the window skips
     * Postgres entirely.
     *
     * Why not just let the build fetch? Because then a build needs the database
     * to be reachable, and a prerendered segment captures whatever the build
     * saw. This was measured, not assumed: with a build-time stub returning
     * empty, the prerendered `__PAGE__` segment contained `"children":"[]"` and
     * a production server served that empty value for the full revalidate
     * window. A cached read that returns a placeholder at build time does not
     * fail the build — it ships the placeholder.
     *
     * Switching a profile to a prerender-eligible one (`products`, `long`) is
     * the whole difference between "data cached across requests" and "data in
     * the static shell", and it requires the build to have real data.
     */
    "request-time": { stale: 60, revalidate: 60, expire: 240 },
  },

  // WGSL shaders for GPU-accelerated features (if enabled)
  turbopack: {
    root: __dirname,
    rules: {
      "*.wgsl": {
        loaders: ["@vgpu/wgsl/loader-webpack"],
        as: "*.js",
      },
    },
  },

  // Custom redirects — 308 permanent for SEO reindex to agnostic /product/[id]-[slug]
  async redirects() {
    return [
      // Keep the privacy policy URL published on Google Play working.
      {
        source: "/privacy-policy-2",
        destination: "/privacy",
        permanent: true,
      },
      // Convenience registration routes → /auth/login?mode=signup
      {
        source: "/register",
        destination: "/auth/login?mode=signup",
        permanent: false,
      },
      {
        source: "/signup",
        destination: "/auth/login?mode=signup",
        permanent: false,
      },
      {
        source: "/auth/register",
        destination: "/auth/login?mode=signup",
        permanent: false,
      },
      {
        source: "/auth/signup",
        destination: "/auth/login?mode=signup",
        permanent: false,
      },
      // Require a detail segment: an optional catch-all also redirects category indexes to /product (404).
      // Legacy /listing/* routes → /product/:id* (single hop to agnostic product)
      {
        source: "/listing/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      // Legacy /products/:id routes → /product/:id
      {
        source: "/products/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      // Type-prefixed detail aliases → agnostic product (slug now contains category)
      {
        source: "/thing/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/things/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/borrow/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/wanted/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/fridge/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/foodbank/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/organisation/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/organisations/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/volunteer/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/volunteers/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/zerowaste/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      {
        source: "/vegan/:id+",
        destination: "/product/:id*",
        permanent: true,
      },
      // /community → /forum (community is now the forum)
      {
        source: "/community",
        destination: "/forum",
        permanent: true,
      },
    ];
  },

  // Rewrites for clean category URLs
  // Type values must match database post_type values (singular forms)
  async rewrites() {
    return [
      // Category listing rewrites: /:type -> /food?type=:type
      // Singular forms (canonical)
      {
        source: "/thing",
        destination: "/food?type=thing",
      },
      // Plural forms (user-friendly aliases)
      {
        source: "/things",
        destination: "/food?type=thing",
      },
      {
        source: "/pantries",
        destination: "/pantry",
      },
      {
        source: "/fridges",
        destination: "/food?type=fridge",
      },
      {
        source: "/foodbanks",
        destination: "/food?type=foodbank",
      },
      {
        source: "/organisations",
        destination: "/food?type=business",
      },
      {
        source: "/volunteers",
        destination: "/food?type=volunteer",
      },
      {
        source: "/challenges",
        destination: "/challenge",
      },
      {
        source: "/borrow",
        destination: "/food?type=borrow",
      },
      {
        source: "/wanted",
        destination: "/food?type=wanted",
      },
      {
        source: "/fridge",
        destination: "/food?type=fridge",
      },
      {
        source: "/foodbank",
        destination: "/food?type=foodbank",
      },
      {
        source: "/organisation",
        destination: "/food?type=business",
      },
      {
        source: "/volunteer",
        destination: "/food?type=volunteer",
      },
      // Challenge has its own dedicated route at /challenge
      // No rewrite needed
      {
        source: "/zerowaste",
        destination: "/food?type=zerowaste",
      },
      {
        source: "/vegan",
        destination: "/food?type=vegan",
      },
    ];
  },

  // Security headers
  async headers() {
    return [
      // Cross-origin isolation for MotherDuck/WASM analytics (admin only)
      {
        source: "/admin/analytics/:path*",
        headers: [
          {
            key: "Cross-Origin-Opener-Policy",
            value: "same-origin",
          },
          {
            key: "Cross-Origin-Embedder-Policy",
            value: "require-corp",
          },
        ],
      },
      // API routes - stricter security headers
      {
        source: "/api/:path*",
        headers: [
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-XSS-Protection",
            value: "1; mode=block",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
        ],
      },
      // Public routes - comprehensive headers
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-DNS-Prefetch-Control",
            value: "on",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          {
            key: "X-Frame-Options",
            value: "SAMEORIGIN",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "X-XSS-Protection",
            value: "1; mode=block",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=(self)",
          },
          {
            key: "Content-Security-Policy",
            value: buildContentSecurityPolicy({
              isDev: process.env.NODE_ENV !== "production",
            }),
          },
        ],
      },
    ];
  },
};

// Sentry configuration options — only in production
const sentryWebpackPluginOptions = {
  silent: true,
  org: process.env.SENTRY_ORG || "organicnz-7v",
  project: process.env.SENTRY_PROJECT || "foodshare-web",
  authToken: process.env.SENTRY_AUTH_TOKEN,
  tunnelRoute: "/monitoring",
  // Webpack-only, and this project builds with `--turbopack`, so it currently
  // has no effect. Kept because it is correct the moment anyone switches back,
  // and the Sentry logger's debug output is worth removing in that world.
  webpack: {
    treeshake: {
      removeDebugLogging: true,
    },
  },
};

/**
 * Three options that used to be here do nothing at all in @sentry/nextjs
 * 10.71, and were silently discarded rather than rejected:
 *
 *   hideSourceMaps, disableServerWebpackPlugin, disableClientWebpackPlugin
 *
 * None of them is a key of `SentryBuildOptions` in the installed version —
 * verified against node_modules/@sentry/nextjs/build/types/config/types.d.ts,
 * where the equivalent live under `sourcemaps: { disable }` and
 * `webpack.disableSentryConfig`. The nearest correct replacements are already
 * the defaults here: `useRunAfterProductionCompileHook` defaults to true under
 * Turbopack, which is why the build log shows a `runAfterProductionCompile`
 * step consolidating the upload.
 *
 * They are removed rather than translated because a silently-ignored option is
 * worse than a missing one: it looks like a control that is holding.
 */

// Chain: nextIntl -> sentry
export default withSentryConfig(withNextIntl(nextConfig), sentryWebpackPluginOptions);
