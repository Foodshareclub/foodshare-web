/**
 * Supabase Client Configuration
 * Uses @supabase/ssr for proper cookie-based PKCE OAuth flow
 * Required for server-side callback to exchange auth codes
 *
 * @module lib/supabase/client
 */

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const supabaseAnonKey =
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "";

// NOTE: Cookie corruption detection was removed as it was causing false positives
// and deleting valid auth cookies, leading to unexpected logouts.
// Supabase handles invalid cookies gracefully on its own.

let _supabase: SupabaseClient | null = null;

/**
 * Singleton Supabase client instance for browser
 * Uses @supabase/ssr createBrowserClient for:
 * - Cookie-based session storage (works with server-side routes)
 * - PKCE OAuth flow (code_verifier stored in cookies)
 * - Automatic token refresh
 */
function getSupabaseClient(): SupabaseClient {
  if (!_supabase) {
    _supabase = createBrowserClient(supabaseUrl, supabaseAnonKey, {
      cookieOptions: {
        domain: process.env.NEXT_PUBLIC_COOKIE_DOMAIN || undefined,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
      },
      auth: {
        flowType: "pkce",
        debug: process.env.NODE_ENV === "development",
        // Note: Using default storageKey to match server-side cookie handling
        // Passkey (WebAuthn) login API. Experimental in auth-js, off by
        // default; the login form drives the two-step ceremony for
        // conditional UI. The server half requires GoTrue >= 2.189.0 with
        // GOTRUE_PASSKEY_ENABLED — on older servers the capability probe in
        // lib/auth/passkey.ts fails and no passkey affordance renders.
        experimental: { passkey: true },
      },
      global: {
        headers: {
          "x-application-name": "foodshare-web",
          "x-client-version": "2.0.0",
        },
      },
    });
  }
  return _supabase;
}

// Lazy getter to avoid calling at module level during build
export const supabase = new Proxy({} as SupabaseClient, {
  get(target, prop) {
    return getSupabaseClient()[prop as keyof SupabaseClient];
  },
});

// For backwards compatibility
export const createClient = () => getSupabaseClient();

// Storage health check (always true with cookie-based SSR client)
// The SSR client handles storage gracefully
export const isStorageHealthy = true;
