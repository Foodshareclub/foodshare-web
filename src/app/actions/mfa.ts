"use server";

/**
 * MFA SMS dispatch Server Action.
 *
 * The browser MFA client (`@/lib/security/mfa`) cannot call Twilio
 * itself: the auth token must never reach the client bundle. This
 * action is the sole bridge — it authenticates the caller from the
 * server-side session, requires the session user to be the profile
 * being challenged, and resolves the destination from the profile's
 * server-side stored phone. `input.phone` is untrusted: it is only
 * compared against the stored phone, never used as the destination,
 * so an authenticated caller cannot redirect verification-code SMS
 * to an arbitrary number by rotating `input.phone` values.
 *
 * Fail closed: unconfigured provider, missing/invalid stored phone,
 * destination mismatch, rate limit, timeout, or provider error all
 * return `success: false` with a stable error code. The code and the
 * SMS body are never logged; only a masked stored phone number and
 * the error code are.
 */

import { createLogger } from "@/lib/logger";
import {
  SmsProviderError,
  sendMfaVerificationSms,
} from "@/lib/security/sms-provider";
import { isValidE164Phone, maskPhone } from "@/lib/security/sms-phone";
import { createClient } from "@/lib/supabase/server";

const logger = createLogger("MFASmsDispatch");

export interface DispatchMfaSmsResult {
  success: boolean;
  error?:
    "unauthorized" | "invalid_phone" | "sms_rate_limited" | "sms_unavailable";
}

export async function dispatchMfaSms(input: {
  profileId: string;
  phone: string;
  code: string;
}): Promise<DispatchMfaSmsResult> {
  const supabase = await createClient();
  const {
    data: { user },
    error: authError,
  } = await supabase.auth.getUser();

  // Authz: only the signed-in user may trigger a send for their own
  // profile. A mismatched profileId is treated as unauthorized, and
  // no provider call is made.
  if (authError || !user || user.id !== input.profileId) {
    logger.warn("MFA SMS dispatch rejected: caller is not the profile owner");
    return { success: false, error: "unauthorized" };
  }

  // Destination binding: the recipient is the phone on the caller's
  // own profile record, fetched server-side — never `input.phone`.
  // Reject when no valid E.164 phone is on file, and reject when the
  // caller-supplied phone differs from the stored one. Either way,
  // no provider call is made, so rotating destination values cannot
  // turn this action into an arbitrary-number SMS relay.
  const { data: profile, error: profileError } = await supabase
    .from("profiles")
    .select("phone")
    .eq("id", input.profileId)
    .single();
  const storedPhone =
    typeof profile?.phone === "string" ? profile.phone.trim() : "";
  if (profileError || !isValidE164Phone(storedPhone)) {
    logger.warn("MFA SMS dispatch rejected: no valid phone on profile");
    return { success: false, error: "invalid_phone" };
  }
  if (typeof input.phone !== "string" || input.phone.trim() !== storedPhone) {
    logger.warn(
      "MFA SMS dispatch rejected: supplied phone does not match stored profile phone",
    );
    return { success: false, error: "invalid_phone" };
  }

  try {
    const result = await sendMfaVerificationSms({
      to: storedPhone,
      code: input.code,
    });
    logger.info("MFA SMS dispatched", {
      maskedPhone: maskPhone(storedPhone),
      provider: result.provider,
      ...(result.providerMessageSid
        ? { providerMessageSid: result.providerMessageSid }
        : {}),
    });
    return { success: true };
  } catch (error) {
    if (error instanceof SmsProviderError) {
      logger.warn("MFA SMS dispatch failed", {
        maskedPhone: maskPhone(storedPhone),
        code: error.code,
      });
      if (error.code === "rate_limited")
        return { success: false, error: "sms_rate_limited" };
      if (error.code === "invalid_phone")
        return { success: false, error: "invalid_phone" };
      return { success: false, error: "sms_unavailable" };
    }
    logger.error("MFA SMS dispatch failed unexpectedly", error as Error, {
      maskedPhone: maskPhone(storedPhone),
    });
    return { success: false, error: "sms_unavailable" };
  }
}
