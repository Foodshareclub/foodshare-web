import { NextRequest, NextResponse } from "next/server";
import { isValidRefCode, REFERRAL_COOKIE, REFERRAL_COOKIE_MAX_AGE_S } from "@/lib/referral";

/**
 * Referral landing route (t_b4ba9978).
 *
 * Invite links carry `${APP_URL}/ref/<code>`. This handler validates the
 * code, stores it in the `fs_ref` cookie (30 days, SameSite=Lax, httpOnly),
 * and redirects to sign-up with the code echoed as `?ref=` for display.
 * The signUp action reads the cookie to attribute the new account — no
 * client JS required, and the cookie is the only attribution surface
 * (PII-free: the code is a hash of the inviter id).
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  const target = new URL("/sign-up", request.nextUrl.origin);
  if (isValidRefCode(code)) target.searchParams.set("ref", code);
  const response = NextResponse.redirect(target);
  if (isValidRefCode(code)) {
    response.cookies.set(REFERRAL_COOKIE, code, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      maxAge: REFERRAL_COOKIE_MAX_AGE_S,
      path: "/",
    });
  }
  return response;
}
