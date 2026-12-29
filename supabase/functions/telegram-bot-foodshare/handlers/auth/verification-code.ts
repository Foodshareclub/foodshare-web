/**
 * handleVerificationCode: 6-digit code check for both the sign-in/link
 * flow and the new-registration flow, with lockout + attempt counting.
 *
 * Extracted from handlers/auth.ts (t_e5fe7e03); behavior-preserving.
 */

import { sendMessage } from "../../../_shared/telegram-client.ts";
import { getProfileByTelegramId, updateProfile } from "../../services/profile.ts";
import { getUserState, setUserState } from "../../services/user-state.ts";
import { getUserLanguage } from "../../lib/i18n.ts";
import { getMainMenuKeyboard } from "../../lib/keyboards.ts";
import * as emoji from "../../lib/emojis.ts";
import * as msg from "../../lib/messages.ts";
import type { TelegramUser } from "../../types/index.ts";
import {
  incrementFailedAttempts,
  isAccountLocked,
  MAX_VERIFICATION_ATTEMPTS,
} from "./protection.ts";

export async function handleVerificationCode(
  code: string,
  telegramUser: TelegramUser,
  chatId: number,
): Promise<boolean> {
  const userState = await getUserState(telegramUser.id);

  // Validate code format (6 digits)
  if (!/^\d{6}$/.test(code)) {
    await sendMessage(
      chatId,
      msg.errorMessage(
        "Invalid Code Format",
        "Please enter a 6-digit code.\n\n" +
          `${emoji.INFO} <b>Example:</b> <code>123456</code>\n\n` +
          `${emoji.REFRESH} Type /resend to get a new code`,
      ),
    );
    return false;
  }

  // Case 1: Linking to existing profile (Sign In or Complete Registration)
  if (userState?.action === "awaiting_verification_link") {
    const { existing_profile_id, email } = userState.data;

    const existingProfile = await getProfileByTelegramId(telegramUser.id);

    if (!existingProfile) {
      await sendMessage(
        chatId,
        msg.errorMessage(
          "Profile Not Found",
          "Please try signing in again with /start",
        ),
      );
      await setUserState(telegramUser.id, null);
      return false;
    }

    // Check if account is locked
    const lockStatus = isAccountLocked(existingProfile);
    if (lockStatus.locked) {
      await sendMessage(
        chatId,
        msg.errorMessage(
          "Account Temporarily Locked",
          `Too many failed verification attempts.\n\n` +
            `${emoji.CLOCK} Please wait ${lockStatus.remainingMinutes} minutes before trying again.\n\n` +
            `${emoji.INFO} This is a security measure to protect your account.`,
        ),
      );
      return false;
    }

    // Check if code matches and hasn't expired
    if (existingProfile.verification_code !== code) {
      await incrementFailedAttempts(
        existing_profile_id as string,
        existingProfile.verification_attempts || 0,
      );
      const attemptsLeft = MAX_VERIFICATION_ATTEMPTS -
        ((existingProfile.verification_attempts || 0) + 1);

      await sendMessage(
        chatId,
        msg.errorMessage(
          "Incorrect Code",
          "The code you entered doesn't match.\n\n" +
            `${emoji.INFO} Please check your email and try again.\n\n` +
            (attemptsLeft > 0
              ? `${emoji.WARNING} ${attemptsLeft} attempts remaining.\n\n`
              : `${emoji.WARNING} Account will be locked after next failed attempt.\n\n`) +
            `${emoji.REFRESH} Type /resend to get a new code`,
        ),
      );
      return false;
    }

    if (
      !existingProfile.verification_code_expires_at ||
      new Date(existingProfile.verification_code_expires_at) < new Date()
    ) {
      await sendMessage(
        chatId,
        msg.errorMessage(
          "Code Expired",
          "Your verification code has expired.\n\n" +
            `${emoji.REFRESH} Type /resend to get a new code`,
        ),
      );
      return false;
    }

    // Link the Telegram account to the existing profile and reset attempts
    await updateProfile(existing_profile_id as string, {
      telegram_id: telegramUser.id,
      first_name: telegramUser.first_name,
      nickname: telegramUser.username || existingProfile.nickname,
      email_verified: true,
      verification_code: null,
      verification_code_expires_at: null,
      verification_attempts: 0,
      verification_locked_until: null,
    });

    const lang = await getUserLanguage(telegramUser.id);
    await sendMessage(
      chatId,
      msg.boxedHeader(`${emoji.CELEBRATE} Successfully Signed In!`) +
        "\n\n" +
        `${emoji.SUCCESS} <b>Your Telegram account is now linked!</b>\n\n` +
        msg.divider("─", 30) +
        "\n\n" +
        `${emoji.EMAIL} <b>Email:</b> <code>${email}</code>\n\n` +
        msg.divider("─", 30) +
        "\n\n" +
        `${emoji.ROCKET} <b>Ready to go!</b>\n\n` +
        `Use the menu below to get started:`,
      { reply_markup: getMainMenuKeyboard(lang) },
    );

    await setUserState(telegramUser.id, null);
    return true;
  }

  // Case 2: Normal email verification for new registration
  if (userState?.action === "awaiting_verification") {
    const { profile_id, email } = userState.data;

    const profile = await getProfileByTelegramId(telegramUser.id);

    if (!profile) {
      await sendMessage(
        chatId,
        msg.errorMessage(
          "Profile Not Found",
          "Please try registering again with /start",
        ),
      );
      await setUserState(telegramUser.id, null);
      return false;
    }

    // Check if account is locked
    const lockStatus = isAccountLocked(profile);
    if (lockStatus.locked) {
      await sendMessage(
        chatId,
        msg.errorMessage(
          "Account Temporarily Locked",
          `Too many failed verification attempts.\n\n` +
            `${emoji.CLOCK} Please wait ${lockStatus.remainingMinutes} minutes before trying again.\n\n` +
            `${emoji.INFO} This is a security measure to protect your account.`,
        ),
      );
      return false;
    }

    if (profile.verification_code !== code) {
      await incrementFailedAttempts(
        profile_id as string,
        profile.verification_attempts || 0,
      );
      const attemptsLeft = MAX_VERIFICATION_ATTEMPTS -
        ((profile.verification_attempts || 0) + 1);

      await sendMessage(
        chatId,
        msg.errorMessage(
          "Incorrect Code",
          "The code you entered doesn't match.\n\n" +
            `${emoji.INFO} Please check your email and try again.\n\n` +
            (attemptsLeft > 0
              ? `${emoji.WARNING} ${attemptsLeft} attempts remaining.\n\n`
              : `${emoji.WARNING} Account will be locked after next failed attempt.\n\n`) +
            `${emoji.REFRESH} Type /resend to get a new code`,
        ),
      );
      return false;
    }

    if (
      !profile.verification_code_expires_at ||
      new Date(profile.verification_code_expires_at) < new Date()
    ) {
      await sendMessage(
        chatId,
        msg.errorMessage(
          "Code Expired",
          "Your verification code has expired.\n\n" +
            `${emoji.REFRESH} Type /resend to get a new code`,
        ),
      );
      return false;
    }

    // Verify email, clear verification code, and reset attempts
    await updateProfile(profile_id as string, {
      email_verified: true,
      verification_code: null,
      verification_code_expires_at: null,
      verification_attempts: 0,
      verification_locked_until: null,
    });

    const lang = await getUserLanguage(telegramUser.id);
    await sendMessage(
      chatId,
      msg.boxedHeader(`${emoji.CELEBRATE} Email Verified!`) +
        "\n\n" +
        `${emoji.SUCCESS} <b>Welcome to FoodShare!</b>\n\n` +
        msg.divider("─", 30) +
        "\n\n" +
        `${emoji.EMAIL} <b>Verified:</b> <code>${email}</code>\n\n` +
        msg.divider("─", 30) +
        "\n\n" +
        `${emoji.ROCKET} <b>Let's get started!</b>\n\n` +
        `Use the menu below to share or find food:`,
      { reply_markup: getMainMenuKeyboard(lang) },
    );

    await setUserState(telegramUser.id, null);
    return true;
  }

  // No active verification state
  await sendMessage(
    chatId,
    msg.errorMessage(
      "No Active Verification",
      "You don't have an active verification process.\n\n" +
        `${emoji.INFO} Use /start to begin.`,
    ),
  );
  return false;
}
