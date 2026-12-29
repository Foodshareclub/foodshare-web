/**
 * handleDeepLinkToken: 1-click cryptographic deep-link token claim
 * (/start link_<token>).
 *
 * Extracted from handlers/auth.ts (t_e5fe7e03); behavior-preserving.
 */

import { logger } from "../../../_shared/logger.ts";
import { sendMessage } from "../../../_shared/telegram-client.ts";
import { getAdminClient } from "../../../_shared/supabase.ts";
import { setUserState } from "../../services/user-state.ts";
import { type Language, t } from "../../lib/i18n.ts";
import { getMainMenuKeyboard } from "../../lib/keyboards.ts";
import * as emoji from "../../lib/emojis.ts";
import * as msg from "../../lib/messages.ts";
import { getAppUrl } from "../../config/index.ts";
import type { TelegramUser } from "../../types/index.ts";

/**
 * Handle 1-Click Cryptographic Deep Link Token (e.g. /start link_<token>)
 */
export async function handleDeepLinkToken(
  token: string,
  telegramUser: TelegramUser,
  chatId: number,
  lang: Language = "en",
): Promise<boolean> {
  const cleanToken = token.trim();
  if (!cleanToken) {
    await sendMessage(
      chatId,
      msg.errorMessage("Invalid Link", "The link you provided is invalid."),
    );
    return false;
  }

  logger.info("Claiming Telegram link token", {
    userId: telegramUser.id,
    tokenPrefix: cleanToken.substring(0, 8),
  });

  try {
    const supabase = getAdminClient();
    const { data: rawToken, error } = await supabase.rpc("claim_telegram_link_token", {
      p_token: cleanToken,
      p_telegram_id: telegramUser.id,
      p_username: telegramUser.username || null,
      p_first_name: telegramUser.first_name || null,
    });

    // `claim_telegram_link_token` is not in the local catalog, so the
    // result arrives untyped; the shape is set by the SQL function.
    const data = rawToken as unknown as {
      success: boolean;
      error?: string;
      first_name?: string;
      email?: string;
    } | null;

    if (error || !data || data.success === false) {
      const errMsg = data?.error || error?.message || "Invalid or expired link token.";
      logger.warn("Failed to claim Telegram link token", {
        error: errMsg,
        userId: telegramUser.id,
      });

      const keyboard = {
        inline_keyboard: [
          [
            {
              text: "🔗 Open FoodShare Settings",
              url: `${getAppUrl()}/settings/login-and-security`,
            },
          ],
        ],
      };

      await sendMessage(
        chatId,
        msg.errorMessage(
          "Link Expired or Invalid",
          `We couldn't link your account.\n\n${emoji.INFO} ${errMsg}\n\n` +
            `Please visit your FoodShare settings to generate a new connection link.`,
        ),
        { reply_markup: keyboard },
      );
      return false;
    }

    // Success! Clear any temporary state
    await setUserState(telegramUser.id, null);

    const userName = data.first_name || telegramUser.first_name || "FoodSharer";
    const userEmail = data.email || "";

    const successMessage = msg.boxedHeader(`${emoji.CELEBRATE} Account Successfully Linked!`) +
      "\n\n" +
      `Hi <b>${userName}</b>! Your Telegram account is now securely linked to FoodShare.\n\n` +
      msg.divider("─", 30) +
      "\n\n" +
      `${emoji.EMAIL} <b>Account:</b> <code>${userEmail}</code>\n` +
      `${emoji.SUCCESS} <b>Status:</b> Connected & Verified\n\n` +
      msg.divider("─", 30) +
      "\n\n" +
      `${emoji.BELL} <b>Real-time Telegram Notifications:</b>\n` +
      msg.bulletList([
        { emoji: emoji.CHAT, text: "Direct messages & inquiries" },
        { emoji: emoji.FOOD, text: "New food listings nearby" },
        { emoji: emoji.HEART, text: "Reservation & pickup updates" },
      ]) +
      "\n\n" +
      msg.divider("─", 30) +
      "\n\n" +
      `${emoji.ROCKET} Use the menu below or open the app to get started:` +
      "\n\n" +
      t(lang, "welcome.disclosure");

    const keyboard = {
      inline_keyboard: [
        [
          {
            text: "🌐 Open FoodShare Web",
            url: getAppUrl(),
          },
        ],
      ],
    };

    await sendMessage(chatId, successMessage, {
      reply_markup: {
        ...getMainMenuKeyboard(lang),
        ...keyboard,
      },
    });

    return true;
  } catch (err) {
    logger.error("Exception in handleDeepLinkToken", err as Error);
    await sendMessage(
      chatId,
      msg.errorMessage(
        "Linking Error",
        "An unexpected error occurred while linking your account. Please try again.",
      ),
    );
    return false;
  }
}
