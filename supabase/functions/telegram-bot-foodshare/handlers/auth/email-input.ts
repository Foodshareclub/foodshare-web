/**
 * handleEmailInput: the five-case email intake flow (new profile, link to
 * existing verified profile, complete registration, re-verify, failure).
 *
 * Extracted from handlers/auth.ts (t_e5fe7e03); behavior-preserving.
 */

import { sendMessage } from "../../../_shared/telegram-client.ts";
import {
  createProfile,
  generateVerificationCode,
  getProfileByEmail,
  getProfileByTelegramId,
  updateProfile,
} from "../../services/profile.ts";
import { sendVerificationEmail } from "../../services/email.ts";
import { setUserState } from "../../services/user-state.ts";
import { type Language, t } from "../../lib/i18n.ts";
import * as emoji from "../../lib/emojis.ts";
import * as msg from "../../lib/messages.ts";
import type { TelegramUser } from "../../types/index.ts";

export async function handleEmailInput(
  email: string,
  telegramUser: TelegramUser,
  chatId: number,
  lang: Language = "en",
): Promise<void> {
  // Validate email format
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (!emailRegex.test(email)) {
    const keyboard = {
      inline_keyboard: [
        [{
          text: `${emoji.BACK} ${t(lang, "common.back")}`,
          callback_data: "back_to_start",
        }],
      ],
    };

    await sendMessage(
      chatId,
      msg.errorMessage(
        t(lang, "auth.invalidEmailTitle"),
        t(lang, "auth.invalidEmailMessage") +
          "\n\n" +
          `${emoji.INFO} <b>${t(lang, "common.example")}:</b> <code>user@example.com</code>`,
      ),
      { reply_markup: keyboard },
    );
    return;
  }

  // Check if this Telegram user already has a profile
  const telegramProfile = await getProfileByTelegramId(telegramUser.id);

  // Check if email already exists in database
  const existingProfile = await getProfileByEmail(email);

  // Case 1: Telegram user already has a verified profile - just update email if needed
  if (telegramProfile && telegramProfile.email_verified) {
    // If trying to use a different email that's already taken
    if (existingProfile && existingProfile.id !== telegramProfile.id) {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.errorMessage(
          t(lang, "auth.emailAlreadyLinkedTitle"),
          t(lang, "auth.emailAlreadyLinkedMessage"),
        ),
        { reply_markup: keyboard },
      );
      return;
    }

    // Update email if different
    if (telegramProfile.email !== email) {
      await updateProfile(telegramProfile.id, { email });
    }

    await sendMessage(
      chatId,
      msg.successMessage(
        t(lang, "auth.accountReady"),
        `${emoji.EMAIL} <b>${t(lang, "common.email")}:</b> <code>${email}</code>\n\n` +
          `${emoji.SUCCESS} ${t(lang, "auth.alreadyVerified")}`,
      ),
    );
    return;
  }

  // Case 2: Email exists with verified account - Link Telegram to existing account
  if (existingProfile && existingProfile.email_verified) {
    // Check if already linked to another Telegram account
    if (
      existingProfile.telegram_id &&
      existingProfile.telegram_id !== telegramUser.id
    ) {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.errorMessage(
          t(lang, "auth.emailAlreadyLinkedTitle"),
          t(lang, "auth.emailAlreadyLinkedMessage"),
        ),
        { reply_markup: keyboard },
      );
      return;
    }

    // Generate verification code to link Telegram account
    const code = generateVerificationCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await updateProfile(existingProfile.id, {
      verification_code: code,
      verification_code_expires_at: expiresAt.toISOString(),
    });

    const emailSent = await sendVerificationEmail(email, code);

    if (emailSent) {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.boxedHeader(`${emoji.KEY} ${t(lang, "auth.signInTitle")}`) +
          "\n\n" +
          `${emoji.SUCCESS} <b>${t(lang, "auth.accountFound")}</b>\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          t(lang, "auth.signInMessage") +
          "\n\n" +
          `${emoji.EMAIL} <b>${t(lang, "common.email")}:</b> <code>${email}</code>\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          `${emoji.EMAIL} <b>${t(lang, "auth.checkInbox")}</b>\n\n` +
          t(lang, "auth.codeEmailSent") +
          "\n\n" +
          `${emoji.KEY} ${t(lang, "auth.enterCodeToSignIn")}\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          `${emoji.CLOCK} ${t(lang, "auth.codeExpires")}\n` +
          `${emoji.REFRESH} ${t(lang, "auth.resendHint")}`,
        { reply_markup: keyboard },
      );

      await setUserState(telegramUser.id, {
        action: "awaiting_verification_link",
        data: {
          existing_profile_id: existingProfile.id,
          email: email,
        },
        language: lang,
      });
      return;
    } else {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.errorMessage(
          t(lang, "auth.emailDeliveryFailedTitle"),
          t(lang, "auth.emailDeliveryFailedMessage"),
        ),
        { reply_markup: keyboard },
      );
      return;
    }
  }

  // Case 3: Email exists but not verified - Complete Registration Flow
  if (existingProfile && !existingProfile.email_verified) {
    // Check if already linked to another Telegram account
    if (
      existingProfile.telegram_id &&
      existingProfile.telegram_id !== telegramUser.id
    ) {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.errorMessage(
          t(lang, "auth.emailAlreadyLinkedTitle"),
          t(lang, "auth.emailAlreadyLinkedMessage"),
        ),
        { reply_markup: keyboard },
      );
      return;
    }

    // Update telegram_id if not set
    if (!existingProfile.telegram_id) {
      await updateProfile(existingProfile.id, {
        telegram_id: telegramUser.id,
        first_name: telegramUser.first_name,
        nickname: telegramUser.username || existingProfile.nickname,
      });
    }

    // Generate verification code to complete registration
    const code = generateVerificationCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await updateProfile(existingProfile.id, {
      verification_code: code,
      verification_code_expires_at: expiresAt.toISOString(),
    });

    const emailSent = await sendVerificationEmail(email, code);

    if (emailSent) {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.boxedHeader(
          `${emoji.EMAIL} ${t(lang, "auth.completeRegistrationTitle")}`,
        ) +
          "\n\n" +
          `${emoji.SUCCESS} <b>${t(lang, "auth.accountFound")}</b>\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          t(lang, "auth.completeRegistrationMessage") +
          "\n\n" +
          `${emoji.EMAIL} <b>${t(lang, "common.email")}:</b> <code>${email}</code>\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          `${emoji.KEY} ${t(lang, "auth.enterCodeToVerify")}\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          `${emoji.CLOCK} ${t(lang, "auth.codeExpires")}\n` +
          `${emoji.REFRESH} ${t(lang, "auth.resendHint")}`,
        { reply_markup: keyboard },
      );

      await setUserState(telegramUser.id, {
        action: "awaiting_verification_link",
        data: {
          existing_profile_id: existingProfile.id,
          email: email,
        },
        language: lang,
      });
      return;
    } else {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.errorMessage(
          t(lang, "auth.emailDeliveryFailedTitle"),
          t(lang, "auth.emailDeliveryFailedMessage"),
        ),
        { reply_markup: keyboard },
      );
      return;
    }
  }

  // Case 4: Telegram user exists but trying new email - Update existing profile
  if (telegramProfile && !telegramProfile.email_verified) {
    const code = generateVerificationCode();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    await updateProfile(telegramProfile.id, {
      email: email,
      verification_code: code,
      verification_code_expires_at: expiresAt.toISOString(),
    });

    const emailSent = await sendVerificationEmail(email, code);

    if (emailSent) {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.boxedHeader(`${emoji.EMAIL} ${t(lang, "auth.verifyEmailTitle")}`) +
          "\n\n" +
          `${emoji.SUCCESS} <b>${t(lang, "auth.accountCreated")}</b>\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          t(lang, "auth.codeSentTo") +
          "\n\n" +
          `${emoji.EMAIL} <code>${email}</code>\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          `${emoji.KEY} <b>${t(lang, "auth.enterCodeToVerify")}</b>\n\n` +
          `${emoji.INFO} <i>${t(lang, "common.example")}: 123456</i>\n\n` +
          msg.divider("─", 30) +
          "\n\n" +
          `${emoji.CLOCK} ${t(lang, "auth.codeExpires")}\n` +
          `${emoji.REFRESH} ${t(lang, "auth.resendHint")}`,
        { reply_markup: keyboard },
      );

      await setUserState(telegramUser.id, {
        action: "awaiting_verification",
        data: {
          profile_id: telegramProfile.id,
          email: email,
        },
        language: lang,
      });
      return;
    } else {
      const keyboard = {
        inline_keyboard: [
          [{
            text: `${emoji.BACK} ${t(lang, "common.back")}`,
            callback_data: "back_to_start",
          }],
        ],
      };

      await sendMessage(
        chatId,
        msg.errorMessage(
          t(lang, "auth.emailDeliveryFailedTitle"),
          t(lang, "auth.emailDeliveryFailedMessage"),
        ),
        { reply_markup: keyboard },
      );
      return;
    }
  }

  // Case 5: Completely new user - Create New Profile
  const code = generateVerificationCode();
  const expiresAt = new Date(Date.now() + 15 * 60 * 1000);
  const profileId = crypto.randomUUID();

  const newProfile = await createProfile({
    id: profileId,
    telegram_id: telegramUser.id,
    first_name: telegramUser.first_name,
    nickname: telegramUser.username || null,
    email: email,
    verification_code: code,
    verification_code_expires_at: expiresAt.toISOString(),
  });

  if (!newProfile) {
    const keyboard = {
      inline_keyboard: [
        [{
          text: `${emoji.BACK} ${t(lang, "common.back")}`,
          callback_data: "back_to_start",
        }],
      ],
    };

    await sendMessage(
      chatId,
      msg.errorMessage(
        t(lang, "auth.registrationFailedTitle"),
        t(lang, "auth.registrationFailedMessage"),
      ),
      { reply_markup: keyboard },
    );
    return;
  }

  const emailSent = await sendVerificationEmail(email, code);

  if (emailSent) {
    const keyboard = {
      inline_keyboard: [
        [{
          text: `${emoji.BACK} ${t(lang, "common.back")}`,
          callback_data: "back_to_start",
        }],
      ],
    };

    await sendMessage(
      chatId,
      msg.boxedHeader(`${emoji.EMAIL} ${t(lang, "auth.verifyEmailTitle")}`) +
        "\n\n" +
        `${emoji.SUCCESS} <b>${t(lang, "auth.accountCreated")}</b>\n\n` +
        msg.divider("─", 30) +
        "\n\n" +
        t(lang, "auth.codeSentTo") +
        "\n\n" +
        `${emoji.EMAIL} <code>${email}</code>\n\n` +
        msg.divider("─", 30) +
        "\n\n" +
        `${emoji.KEY} <b>${t(lang, "auth.enterCodeToVerify")}</b>\n\n` +
        `${emoji.INFO} <i>${t(lang, "common.example")}: 123456</i>\n\n` +
        msg.divider("─", 30) +
        "\n\n" +
        `${emoji.CLOCK} ${t(lang, "auth.codeExpires")}\n` +
        `${emoji.REFRESH} ${t(lang, "auth.resendHint")}`,
      { reply_markup: keyboard },
    );

    await setUserState(telegramUser.id, {
      action: "awaiting_verification",
      data: {
        profile_id: newProfile.id,
        email: email,
      },
      language: lang,
    });
  } else {
    // Delete the profile if email failed
    await updateProfile(profileId, { email: null });

    const keyboard = {
      inline_keyboard: [
        [{
          text: `${emoji.BACK} ${t(lang, "common.back")}`,
          callback_data: "back_to_start",
        }],
      ],
    };

    await sendMessage(
      chatId,
      msg.errorMessage(
        t(lang, "auth.emailDeliveryFailedTitle"),
        t(lang, "auth.emailDeliveryFailedMessage"),
      ),
      { reply_markup: keyboard },
    );
  }
}
