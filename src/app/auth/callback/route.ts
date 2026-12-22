import { trackEvent } from "@/app/actions/analytics";
import { invalidateTag } from "@/lib/data/cache-invalidation";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import {
  isValidRefCode,
  recordReferralEvent,
  REFERRAL_COOKIE,
  REFERRAL_EVENT_SIGNUP,
} from "@/lib/referral";
import { safeInternalPath } from "@/lib/security/redirect";
import { createClient } from "@/lib/supabase/server";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { NextResponse } from "next/server";

/**
 * Auth Callback Route Handler
 * Exchanges the OAuth code for a session server-side
 *
 * This handler:
 * 1. Receives the auth code from OAuth provider
 * 2. Exchanges it for a session (sets cookies)
 * 3. Revalidates the app to reflect the new auth state
 * 4. Redirects to the intended destination
 */
export async function GET(request: Request) {
  const requestUrl = new URL(request.url);
  const code = requestUrl.searchParams.get("code");
  const next = safeInternalPath(requestUrl.searchParams.get("next"));
  const type = requestUrl.searchParams.get("type");
  const origin = process.env.NEXT_PUBLIC_SITE_URL || requestUrl.origin;

  if (code) {
    const supabase = await createClient();
    const { error } = await supabase.auth.exchangeCodeForSession(code);

    if (!error) {
      // Revalidate the entire app to reflect the new auth state
      revalidatePath("/", "layout");
      invalidateTag(CACHE_TAGS.AUTH);

      // Track login (fire and forget)
      trackEvent("User Login", { method: "oauth" });

      // Referral attribution (t_b4ba9978): the session now exists, so the
      // fs_ref cookie (set by /ref/<code> on the invite landing) can be
      // attributed to the confirmed user. Best-effort; RLS owner-insert.
      try {
        const refCode = (await cookies()).get(REFERRAL_COOKIE)?.value;
        if (isValidRefCode(refCode)) {
          const {
            data: { user },
          } = await supabase.auth.getUser();
          if (user) {
            await recordReferralEvent(supabase, user.id, REFERRAL_EVENT_SIGNUP, { ref_code: refCode });
          }
        }
      } catch {
        // Attribution is best-effort; never block the auth callback.
      }

      // Handle password recovery redirect
      if (type === "recovery") {
        const redirectUrl = new URL("/auth/reset-password", origin);
        return NextResponse.redirect(redirectUrl);
      }

      // Redirect to the intended destination
      const redirectUrl = new URL(next, origin);
      return NextResponse.redirect(redirectUrl);
    }

    // Log error in development
    if (process.env.NODE_ENV === "development") {
      console.error("[Auth Callback] Error exchanging code for session:", error);
    }
  }

  // Return the user to an error page with instructions
  const errorUrl = new URL("/auth/login?error=auth_error", origin);
  return NextResponse.redirect(errorUrl);
}
