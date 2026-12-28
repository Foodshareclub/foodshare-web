/**
 * handleUnlinkCommand: /unlink — disconnect the Telegram account.
 *
 * Extracted from handlers/auth.ts (t_e5fe7e03); behavior-preserving.
 */

import { logger } from "../../../_shared/logger.ts";
import { sendMessage } from "../../../_shared/telegram-client.ts";
import { getAdminClient } from "../../../_shared/supabase.ts";
import { getProfileByTelegramId } from "../../services/profile.ts";
import { setUserState } from "../../services/user-state.ts";
import type { Language } from "../../lib/i18n.ts";
import * as emoji from "../../lib/emojis.ts";
import * as msg from "../../lib/messages.ts";
import type { TelegramUser } from "../../types/index.ts";

/**
 * Handle /unlink command
 */
export async function handleUnlinkCommand(
  telegramUser: TelegramUser,
  chatId: number,
  _lang: Language = "en",
): Promise<void> {
  const profile = await getProfileByTelegramId(telegramUser.id);

  if (!profile) {
    await sendMessage(
      chatId,
      msg.infoMessage(
        "Account Not Linked",
        "Your Telegram account is not currently linked to any FoodShare profile.\n\n" +
          `Use /start to connect your account.`,
      ),
    );
    return;
  }

  try {
    const supabase = getAdminClient();
    await supabase.rpc("unlink_telegram_account", {
      p_user_id: profile.id,
    });

    await setUserState(telegramUser.id, null);

    await sendMessage(
      chatId,
      msg.successMessage(
        "Account Disconnected",
        `Your Telegram account has been disconnected from <code>${
          profile.email || "FoodShare"
        }</code>.\n\n` +
          `${emoji.INFO} You will no longer receive notifications on Telegram.\n\n` +
          `You can reconnect at any time using /start or via the FoodShare website.`,
      ),
    );
  } catch (err) {
    logger.error("Failed to unlink Telegram account", err as Error);
    await sendMessage(
      chatId,
      msg.errorMessage(
        "Unlink Failed",
        "Could not disconnect account at this time. Please try again later.",
      ),
    );
  }
}
