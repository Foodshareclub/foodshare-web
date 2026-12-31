/**
 * handleResendCode: /resend with the per-user hourly rate limit.
 *
 * Extracted from handlers/auth.ts (t_e5fe7e03); behavior-preserving.
 */

import { sendMessage } from "../../../_shared/telegram-client.ts";
import {
  generateVerificationCode,
  getProfileByTelegramId,
  updateProfile,
} from "../../services/profile.ts";
import { sendVerificationEmail } from "../../services/email.ts";
import { getUserState, setUserState } from "../../services/user-state.ts";
import * as emoji from "../../lib/emojis.ts";
import * as msg from "../../lib/messages.ts";
import type { TelegramUser } from "../../types/index.ts";
import { checkResendRateLimit } from "./protection.ts";

export async function handleResendCode(
  telegramUser: TelegramUser,
  chatId: number,
): Promise<void> {
  // Check rate limit first
  const rateLimit = checkResendRateLimit(telegramUser.id);
  if (!rateLimit.allowed) {
    await sendMessage(
      chatId,
      msg.errorMessage(
        "Too Many Requests",
        `You've requested too many verification codes.\n\n` +
          `${emoji.CLOCK} Please wait ${rateLimit.remainingMinutes} minutes before trying again.\n\n` +
          `${emoji.INFO} This limit helps prevent spam and protects your account.`,
      ),
    );
    return;
  }

  const userState = await getUserState(telegramUser.id);

  // Check if we're in a verification flow
  if (
    userState?.action !== "awaiting_verification" &&
    userState?.action !== "awaiting_verification_link"
  ) {
    await sendMessage(
      chatId,
      msg.infoMessage(
        "No Active Verification",
        "You don't have an active verification process.\n\n" +
          `${emoji.INFO} Use /start to begin.`,
      ),
    );
    return;
  }

  let email: string | null = null;
  let profileId: string | null = null;

  // Determine which profile to resend to
  if (userState.action === "awaiting_verification_link") {
    // Resending for sign in flow
    profileId = userState.data.existing_profile_id || null;
    email = userState.data.email || null;
  } else {
    // Resending for registration flow
    const profile = await getProfileByTelegramId(telegramUser.id);
    if (profile) {
      profileId = profile.id;
      email = profile?.email || userState.data.email || null;
    } else {
      email = userState.data.email || null;
    }
  }

  if (!email || !profileId) {
    await sendMessage(
      chatId,
      msg.errorMessage(
        "Email Not Found",
        "Please send your email address first.",
      ),
    );
    await setUserState(telegramUser.id, {
      action: "awaiting_email",
      data: {},
    });
    return;
  }

  // Generate new code
  const code = generateVerificationCode();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

  await updateProfile(profileId, {
    verification_code: code,
    verification_code_expires_at: expiresAt.toISOString(),
  });

  const emailSent = await sendVerificationEmail(email, code);

  if (emailSent) {
    await sendMessage(
      chatId,
      msg.successMessage(
        "Code Resent!",
        `A new 6-digit verification code has been sent to:\n\n` +
          `${emoji.EMAIL} <code>${email}</code>\n\n` +
          `${emoji.KEY} Please enter the code below.\n\n` +
          `${emoji.CLOCK} Code expires in 15 minutes.`,
      ),
    );
  } else {
    await sendMessage(
      chatId,
      msg.errorMessage(
        "Email Delivery Failed",
        "We couldn't send the verification email.\n\n" +
          `${emoji.INFO} Please try again in a moment.`,
      ),
    );
  }
}
