"use server";

/**
 * MFA SMS dispatch Server Action.
 *
 * The browser MFA client (`@/lib/security/mfa`) cannot call Twilio
 * itself: the auth token must never reach the client bundle. This
 * action is the sole bridge — it authenticates the caller from the
 * server-side session, requires the session user to be the profile
 * being challenged (authorization on the server's record, not on a
 * client-supplied id), then sends through the server-only provider.
 *
 * Fail closed: unconfigured provider, invalid phone, rate limit,
 * timeout, or provider error all return `success: false` with a
 * stable error code. The code and the SMS body are never logged;
 * only a masked phone number and the error code are.
 */

import { createLogger } from "@/lib/logger";
import { SmsProviderError, sendMfaVerificationSms } from "@/lib/security/sms-provider";
import { isValidE164Phone, maskPhone } from "@/lib/security/sms-phone";
import { createClient } from "@/lib/supabase/server";

const logger = createLogger("MFASmsDispatch");

export interface DispatchMfaSmsResult {
  success: boolean;
  error?: "unauthorized" | "invalid_phone" | "sms_rate_limited" | "sms_unavailable";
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

  if (!isValidE164Phone(input.phone)) {
    return { success: false, error: "invalid_phone" };
  }

  try {
    const result = await sendMfaVerificationSms({ to: input.phone, code: input.code });
    logger.info("MFA SMS dispatched", {
      maskedPhone: maskPhone(input.phone),
      provider: result.provider,
      ...(result.providerMessageSid ? { providerMessageSid: result.providerMessageSid } : {}),
    });
    return { success: true };
  } catch (error) {
    if (error instanceof SmsProviderError) {
      logger.warn("MFA SMS dispatch failed", {
        maskedPhone: maskPhone(input.phone),
        code: error.code,
      });
      if (error.code === "rate_limited") return { success: false, error: "sms_rate_limited" };
      if (error.code === "invalid_phone") return { success: false, error: "invalid_phone" };
      return { success: false, error: "sms_unavailable" };
    }
    logger.error("MFA SMS dispatch failed unexpectedly", error as Error, {
      maskedPhone: maskPhone(input.phone),
    });
    return { success: false, error: "sms_unavailable" };
  }
}
