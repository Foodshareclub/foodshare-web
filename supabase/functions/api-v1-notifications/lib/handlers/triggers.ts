/**
 * Notification Triggers Handler
 *
 * Consolidates all database webhook triggers for notifications:
 * - new-post: Telegram admin notification for new posts
 * - new-listing: Notify nearby users about food listings
 * - new-user: Telegram admin notification for new users
 * - new-report: Telegram admin notification for reports
 * - forum-post: Telegram admin notification for forum posts
 *
 * @module api-v1-notifications/handlers/triggers
 */

import type {
  ForumPostWebhookRecord,
  NewUserWebhookRecord,
  NotificationContext,
} from "../types.ts";
import type { RegistrationEnrichment } from "../registration.ts";
import {
  clearOAuthSignupContext,
  collectRegistrationEnrichment,
  fetchOAuthSignupContext,
  fetchRegistrationAuthData,
  mergeOAuthSignupContext,
  needsOAuthSignupContext,
  scrubRegistrationSecrets,
} from "../registration.ts";
import { logger } from "../../../_shared/logger.ts";
import { sendMessage, sendPhoto } from "../../../_shared/telegram-client.ts";
import { getSecretSync } from "../../../_shared/vault.ts";

// =============================================================================
// Configuration
// =============================================================================

const getAdminChatId = () => getSecretSync("ADMIN_CHAT_ID") || "";
const channelUsername = "@foodshare_club";
const getChannelThreadId = () => Deno.env.get("CHANNEL_THREAD_ID");
const getAppUrl = () =>
  Deno.env.get("APP_URL") ||
  `https://${
    Deno.env.get("SITE_DOMAIN") || Deno.env.get("SITE_DOMAIN") ||
    "foodshare.club"
  }`;

/**
 * Configuration that, when missing, makes every Telegram send fail without
 * saying why. A trigger that cannot name its missing configuration returns
 * an opaque "failed", and the failure is only visible in the edge runtime's
 * logs — the database drops the response body, so nothing surfaces it.
 */
function missingTelegramConfig(): string | null {
  if (!getAdminChatId()) return "ADMIN_CHAT_ID is not configured";
  if (!getSecretSync("TELEGRAM_BOT_TOKEN")) {
    return "TELEGRAM_BOT_TOKEN is not configured";
  }
  return null;
}

// =============================================================================
// Emoji Mappings
// =============================================================================

const postTypeEmoji: Record<string, string> = {
  food: "🍎",
  request: "🙋",
  fridge: "🧊",
  foodbank: "🏦",
  restaurant: "🍽️",
  farm: "🌾",
  garden: "🌱",
  volunteer: "🙌",
  thing: "🎁",
  borrow: "🔧",
  wanted: "🤲",
  business: "🏛️",
  challenge: "🏆",
  zerowaste: "♻️",
  vegan: "🌱",
  default: "📦",
};

const reportReasonEmoji: Record<string, string> = {
  spam: "🚫",
  inappropriate: "⚠️",
  misleading: "🎭",
  expired: "⏰",
  wrong_location: "📍",
  safety_concern: "🛡️",
  duplicate: "📋",
  harassment: "😠",
  hate_speech: "🚨",
  misinformation: "❌",
  off_topic: "📌",
  other: "❓",
  default: "📢",
};

// =============================================================================
// Utility Functions
// =============================================================================

function escapeHtml(text: string | null | undefined): string {
  if (!text) return "";
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(
    />/g,
    "&gt;",
  );
}

function truncate(text: string | null | undefined, max: number): string {
  if (!text || text === "-") return "";
  return text.length > max ? text.substring(0, max) + "..." : text;
}

function stripHtml(html: string | null | undefined): string {
  if (!html) return "";
  return html.replace(/<[^>]*>/g, "").replace(/&nbsp;/g, " ").trim();
}

function getProfileName(
  profile:
    | {
      first_name?: string | null;
      second_name?: string | null;
      nickname?: string | null;
    }
    | null,
): string {
  if (!profile) return "Unknown";
  const fullName = [profile.first_name, profile.second_name].filter(Boolean)
    .join(" ");
  return fullName || profile.nickname || "Unknown";
}

// =============================================================================
// Trigger: New Post (Database Webhook)
// =============================================================================

export async function handleTriggerNewPost(
  body: unknown,
  context: NotificationContext,
): Promise<{ success: boolean; message?: string; error?: string }> {
  const payload = body as { record?: Record<string, unknown> };
  const record = payload.record;

  if (!record || !record.post_name) {
    return { success: false, error: "Missing record or post_name" };
  }

  const emoji = postTypeEmoji[(record.post_type as string) || "default"] ||
    postTypeEmoji.default;
  const slug = String(record.post_name || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "item";
  const postUrl = `${getAppUrl()}/product/${record.id}-${slug}`;
  const isVolunteer = record.post_type === "volunteer";

  let message: string;
  if (isVolunteer) {
    message = `${emoji} <b>NEW VOLUNTEER APPLICATION!</b>\n\n`;
    message += `<b>${escapeHtml(record.post_name as string)}</b>\n`;
    if (record.post_address) {
      message += `📍 ${escapeHtml(record.post_address as string)}\n`;
    }
    if (record.post_description) {
      message += `\n<i>${escapeHtml(truncate(record.post_description as string, 200))}</i>\n`;
    }
    message += `\n⏳ <b>Status: Pending Approval</b>`;
    message += `\n\n🔗 <a href="${getAppUrl()}/volunteers">View Volunteers</a>`;
    message += ` | <a href="${getAppUrl()}/admin/listings">Admin Dashboard</a>`;
  } else {
    message = `${emoji} <b>New ${record.post_type || "food"} listing!</b>\n\n`;
    message += `<b>${escapeHtml(record.post_name as string)}</b>\n`;
    if (record.post_address) {
      message += `📍 ${escapeHtml(record.post_address as string)}\n`;
    }
    if (record.post_description) {
      message += `\n${escapeHtml(truncate(record.post_description as string, 150))}\n`;
    }
    message += `\n🔗 <a href="${postUrl}">View on FoodShare</a>`;
  }

  const sentId = await sendMessage(getAdminChatId(), message, {
    disable_web_page_preview: false,
  });
  const sent = !!sentId;

  logger.info("New post trigger processed", {
    requestId: context.requestId,
    postId: record.id,
    sent,
  });

  return {
    success: sent,
    message: sent ? "Notification sent" : "Failed to send notification",
  };
}

// =============================================================================
// Trigger: New User (Database Webhook)
// =============================================================================

export function renderNewUserTelegramMessage(
  record: NewUserWebhookRecord,
  enrichment?: RegistrationEnrichment,
): string {
  const name = enrichment?.fullName ||
    [record.first_name, record.second_name].filter(Boolean).join(" ") ||
    record.nickname ||
    "New User";

  const telegramId = record.telegram_id ? truncate(String(record.telegram_id), 32) : null;
  const rawHandle = record.username ?? record.nickname;
  const handle = typeof rawHandle === "string" ? truncate(rawHandle, 64) : null;
  const username = handle ? `@${escapeHtml(handle)}` : null;
  const source = telegramId
    ? `🤖 <b>Telegram Bot</b> ${username ? `(${username})` : `[ID: ${escapeHtml(telegramId)}]`}`
    : `🌐 <b>Web / App</b>`;

  const isVerified = record.email_verified === true ||
    record.is_verified === true;
  const statusBadge = isVerified ? "✅ Verified" : "⏳ Pending Email Verification";
  const createdDate = truncate(
    String(
      record.created_time || record.created_at || new Date().toISOString(),
    ),
    64,
  );

  const deviceInfo = enrichment?.device;
  const deviceLabel = deviceInfo?.label || "Unknown device (not reported)";
  const deviceSuffix = deviceInfo?.inferred ? " (inferred from signup request)" : "";
  const device = truncate(`${deviceLabel}${deviceSuffix}`, 180);
  const deviceOs = truncate(deviceInfo?.os || "unavailable", 60);
  const deviceClient = truncate(deviceInfo?.client || "unavailable", 80);
  const deviceType = truncate(deviceInfo?.deviceType || "Unknown", 24);
  const userAgent = deviceInfo?.userAgent
    ? `<code>${escapeHtml(truncate(deviceInfo.userAgent, 500))}</code>`
    : "unavailable";

  const location = enrichment?.location;
  const preciseLocation = location?.precision === "device";
  const locationLabel = truncate(
    location
      ? `${location.label} (${
        location.kind === "coordinates"
          ? (preciseLocation ? "device coordinates" : "approx. coordinates")
          : location.source === "ip_lookup"
          ? "approx. from IP"
          : (preciseLocation ? "device location" : "approx.")
      })`
      : "approximate location unavailable",
    180,
  );
  const locationCity = truncate(location?.city || "unavailable", 60);
  const locationRegion = truncate(location?.region || "unavailable", 60);
  const locationCountry = location
    ? truncate(
      location.country
        ? `${location.country}${location.countryCode ? ` (${location.countryCode})` : ""}`
        : location.countryCode || "unavailable",
      80,
    )
    : "unavailable";
  const coordinateDecimals = preciseLocation ? 4 : 2;
  const locationCoordinates = location?.coordinates
    ? `${location.coordinates.latitude.toFixed(coordinateDecimals)}, ${
      location.coordinates.longitude.toFixed(coordinateDecimals)
    } (${preciseLocation ? "device" : "approx."})`
    : "unavailable";
  const locationAccuracy = location?.accuracyMeters != null
    ? `±${Math.round(location.accuracyMeters)} m`
    : "unavailable";
  const locationSource = truncate(
    location
      ? location.source === "ip_lookup"
        ? "IP lookup"
        : `signup metadata${location.sourceDetail ? ` (${location.sourceDetail})` : ""}`
      : "unavailable",
    80,
  );

  let message = `🎉 <b>New Registration on FoodShare!</b>\n━━━━━━━━━━━━━━━━━━━━\n\n`;
  message += `👤 <b>Name:</b> ${escapeHtml(truncate(name, 160))}\n`;
  message += `📧 <b>Email:</b> <code>${
    escapeHtml(truncate(String(record.email || "N/A"), 254))
  }</code>\n`;
  message += `📱 <b>Source:</b> ${source}\n`;
  message += `🖥️ <b>Device:</b> ${escapeHtml(device)}\n`;
  message += `⚙️ <b>OS:</b> ${escapeHtml(deviceOs)}\n`;
  message += `🧭 <b>Client:</b> ${escapeHtml(deviceClient)}\n`;
  message += `📐 <b>Device type:</b> ${escapeHtml(deviceType)}\n`;
  message += `🧾 <b>User-Agent:</b> ${userAgent}\n`;
  message += `🌍 <b>Location:</b> ${escapeHtml(locationLabel)}\n`;
  message += `🏙️ <b>City:</b> ${escapeHtml(locationCity)}\n`;
  message += `🗺️ <b>Region:</b> ${escapeHtml(locationRegion)}\n`;
  message += `🏳️ <b>Country:</b> ${escapeHtml(locationCountry)}\n`;
  message += `📍 <b>Coordinates:</b> ${escapeHtml(locationCoordinates)}\n`;
  message += `🔎 <b>Location source:</b> ${escapeHtml(locationSource)}\n`;
  message += `🎯 <b>Location accuracy:</b> ${escapeHtml(locationAccuracy)}\n`;
  message += `🛡️ <b>Status:</b> ${statusBadge}\n`;
  message += `📅 <b>Joined:</b> ${escapeHtml(createdDate)}\n`;

  const footer = `\n🔧 <a href="${getAppUrl()}/admin/users">Manage in Admin Dashboard</a>`;
  const telegramMax = 4096;
  if (message.length + footer.length > telegramMax) {
    const limit = telegramMax - footer.length - 2;
    const cut = message.lastIndexOf("\n", limit);
    message = message.slice(0, cut > 0 ? cut : limit) + "\n…";
  }
  message += footer;

  return message;
}

export interface NewUserDeliveryProof {
  profileId: string | null;
  device: string | null;
  deviceInferred: boolean;
  location: string | null;
  locationAvailable: boolean;
  /**
   * The rendered Telegram message text (truncated to 1,500 characters).
   * Present only when the signup asked for it with `delivery_proof: true`;
   * the deploy probe does. Ordinary signups do not set the flag, so their
   * message stays out of the response.
   */
  text?: string;
}

// Keep in sync with cleanup_probe_registrations(), scripts/deploy.sh and
// scripts/sql/verify-no-probe-emails.sql. The SES simulator domain is AWS
// test-only infrastructure, so ANY local part there is a probe (this covers
// the success+ deploy probes and the notif-e2e-* E2E harness probes).
export function isSyntheticRegistration(email: string | null | undefined): boolean {
  return /^(?:[^@\s]+@simulator\.amazonses\.com|fs-probe-[0-9]+@example\.com|tamerlanium\+fsprobe[0-9]+@gmail\.com|tamerlanium\+fsverify[0-9]*@gmail\.com|canary-notify-[0-9]+@foodshare\.club)$/i
    .test(email?.trim() ?? "");
}

export function isRegistrationDeliveryProbe(
  email: string | null | undefined,
  flag: unknown,
): boolean {
  return (flag === true || flag === "true") &&
    /^success\+signup-(?:(?:native|web)-)?capture-[0-9]+@simulator\.amazonses\.com$/i.test(
      email?.trim() ?? "",
    );
}

export async function handleTriggerNewUser(
  body: unknown,
  context: NotificationContext,
): Promise<{
  success: boolean;
  message?: string;
  error?: string;
  enrichment?: NewUserDeliveryProof;
}> {
  const payload = body as Record<string, unknown> | null | undefined;
  let record: NewUserWebhookRecord | undefined;

  if (payload && typeof payload === "object") {
    if (
      "record" in payload && payload.record &&
      typeof payload.record === "object"
    ) {
      const innerRecord = payload.record as Record<string, unknown>;
      if (
        "record" in innerRecord && innerRecord.record &&
        typeof innerRecord.record === "object"
      ) {
        record = innerRecord.record as NewUserWebhookRecord;
      } else {
        record = innerRecord as NewUserWebhookRecord;
      }
    } else {
      record = payload as NewUserWebhookRecord;
    }
  }

  if (
    !record ||
    (!record.id && !record.email && !record.first_name && !record.nickname)
  ) {
    return { success: false, error: "Missing record data" };
  }

  const synthetic = isSyntheticRegistration(record.email);
  const configError = synthetic ? null : missingTelegramConfig();
  if (configError) {
    logger.error("New user trigger aborted", {
      requestId: context.requestId,
      error: configError,
    });
    return { success: false, error: configError };
  }

  const authData = await fetchRegistrationAuthData(context, record.id);
  const oauthSignup = needsOAuthSignupContext(
    authData.metadata,
    authData.oauthProvider,
  );
  let metadata = authData.metadata;
  let oauthContextLinked = false;
  if (oauthSignup) {
    // OAuth callbacks bypass the gateway signup pre-function. GoTrue's
    // after-user-created hook links the captured callback context just after
    // this profile trigger can fire, so poll briefly before rendering.
    const oauthContext = await fetchOAuthSignupContext(context, record.id);
    if (oauthContext) {
      metadata = mergeOAuthSignupContext(metadata, oauthContext);
      oauthContextLinked = true;
    }
  }
  // Only the synthetic SES addresses used by scripts/deploy.sh can request a proof.
  const probe = isRegistrationDeliveryProbe(record.email, metadata.delivery_proof);
  const enrichment = await collectRegistrationEnrichment(
    record,
    metadata,
    context.requestId,
  );
  const message = renderNewUserTelegramMessage(record, enrichment);
  let sentId: number | null = null;
  if (synthetic) {
    logger.info("Probe signup — admin registration notification suppressed", {
      requestId: context.requestId,
      profileId: record.id,
    });
    // Immediate backend-level removal: a test registration must not persist
    // between cron sweeps (an fsverify probe sat 27 days; an E2E SES probe
    // kept firing admin notifications). The pg_cron cleanup stays the
    // backstop for registrations that slip past this webhook.
    if (record.id) {
      const { error: deleteError } = await context.supabase.auth.admin.deleteUser(
        record.id,
      );
      if (deleteError) {
        logger.error("Test registration auto-delete failed; cron cleanup is the backstop", {
          requestId: context.requestId,
          profileId: record.id,
          error: deleteError.message,
        });
      }
    }
  } else {
    sentId = await sendMessage(getAdminChatId(), message, {
      disable_web_page_preview: true,
    });
  }
  const sent = !!sentId;

  // The raw IP and user agent exist to build this notification. The admin
  // message carries the raw user agent and the resolved location, but never
  // the raw IP. Remove both raw values from the auth record after sending.
  // OAuth-captured values were never written to auth metadata, so scrub the
  // original snapshot and clear the short-lived context row instead.
  await scrubRegistrationSecrets(context, record.id, authData.metadata);
  if (oauthSignup) {
    await clearOAuthSignupContext(context, record.id);
  }

  if (!sent && !synthetic) {
    logger.error("New user notification was not delivered", {
      requestId: context.requestId,
      profileId: record.id,
      chatId: getAdminChatId(),
    });
  }

  const deliveryProof: NewUserDeliveryProof = {
    profileId: record.id ?? null,
    device: enrichment.device?.label ?? null,
    deviceInferred: enrichment.device?.inferred === true,
    location: enrichment.location?.label ?? null,
    locationAvailable: enrichment.location !== null,
    ...(probe ? { text: truncate(message, 1500) } : {}),
  };

  logger.info("New user trigger processed", {
    requestId: context.requestId,
    profileId: record.id,
    source: record.telegram_id ? "telegram" : "web_app",
    device: deliveryProof.device,
    deviceInferred: deliveryProof.deviceInferred,
    hasLocation: deliveryProof.locationAvailable,
    locationSource: enrichment.location?.source ?? null,
    oauthContextLinked,
    sent,
  });

  return {
    success: synthetic || sent,
    message: synthetic
      ? "Probe signup — admin notification suppressed"
      : sent
      ? "Notification sent"
      : "Failed to send notification",
    ...(probe || sent ? { enrichment: deliveryProof } : {}),
  };
}

// =============================================================================
// Trigger: Forum Post (Database Webhook)
// =============================================================================

export function renderForumPostTelegramMessage(
  record: ForumPostWebhookRecord,
): { adminMessage: string; channelMessage: string; postUrl: string } {
  const postUrl = `${getAppUrl()}/forum/${record.slug || record.id}`;
  const description = stripHtml(record.forum_post_description || "");
  const shortDesc = truncate(description, 150);

  let adminMessage = `<b>New Forum Post!</b>\n\n`;
  adminMessage += `<b>${escapeHtml(record.forum_post_name || "Untitled")}</b>\n`;
  if (shortDesc) adminMessage += `\n${escapeHtml(shortDesc)}\n`;
  adminMessage += `\n<a href="${postUrl}">View on FoodShare</a>`;

  let channelMessage = `<b>${escapeHtml(record.forum_post_name || "Untitled")}</b>\n`;
  if (shortDesc) {
    channelMessage += `\n${escapeHtml(truncate(description, 300))}\n`;
  }
  channelMessage += `\n<a href="${postUrl}">Read more on FoodShare</a>`;

  return { adminMessage, channelMessage, postUrl };
}

export async function handleTriggerForumPost(
  body: unknown,
  context: NotificationContext,
): Promise<
  {
    success: boolean;
    adminSent?: boolean;
    channelSent?: boolean;
    error?: string;
  }
> {
  const payload = body as { record?: ForumPostWebhookRecord };
  const record = payload.record;

  if (!record || !record.forum_post_name) {
    return { success: false, error: "Missing record or forum_post_name" };
  }

  // Skip unpublished posts
  if (record.forum_published === false) {
    return { success: true, adminSent: false, channelSent: false };
  }

  const { adminMessage, channelMessage } = renderForumPostTelegramMessage(
    record,
  );

  const adminSentId = await sendMessage(getAdminChatId(), adminMessage, {
    disable_web_page_preview: false,
  });
  const adminSent = !!adminSentId;

  // Check if author is superadmin for channel posting
  let channelSent = false;
  if (record.profile_id && context.supabase) {
    const { data: roles } = await context.supabase
      .from("user_roles")
      .select("roles!inner(name)")
      .eq("profile_id", record.profile_id);

    const isSuperAdmin = roles?.some(
      (r: { roles: { name: string } | { name: string }[] | null }) => {
        const name = Array.isArray(r.roles) ? r.roles[0]?.name : r.roles?.name;
        return name === "superadmin";
      },
    );

    if (isSuperAdmin) {
      const channelSentId = await sendMessage(channelUsername, channelMessage, {
        disable_web_page_preview: false,
        ...(getChannelThreadId() ? { message_thread_id: parseInt(getChannelThreadId()!) } : {}),
      });
      channelSent = !!channelSentId;
    }
  }

  logger.info("Forum post trigger processed", {
    requestId: context.requestId,
    postId: record.id,
    adminSent,
    channelSent,
  });

  return { success: adminSent || channelSent, adminSent, channelSent };
}

// =============================================================================
// Trigger: New Report (Database Webhook)
// =============================================================================

export async function handleTriggerNewReport(
  body: unknown,
  context: NotificationContext,
): Promise<
  { success: boolean; message?: string; hasImage?: boolean; error?: string }
> {
  const payload = body as { record?: Record<string, unknown>; table?: string };
  const record = payload.record;
  const tableName = payload.table || "unknown";

  if (!record) {
    return { success: false, error: "Missing record" };
  }

  const reason = record.reason as string;
  const emoji = reportReasonEmoji[reason || ""] || reportReasonEmoji.default;

  // Get reporter profile
  const reporterId = (record.reporter_id || record.profile_id) as string | null;
  let reporter: {
    first_name?: string | null;
    second_name?: string | null;
    nickname?: string | null;
    email?: string | null;
  } | null = null;
  if (reporterId && context.supabase) {
    const { data } = await context.supabase
      .from("profiles")
      .select("nickname,first_name,second_name,email")
      .eq("id", reporterId)
      .single();
    reporter = data;
  }

  let message: string;
  let imageUrl: string | null = null;

  // Handle post reports
  if (tableName === "post_reports" || record.post_id) {
    let post: Record<string, unknown> | null = null;
    if (record.post_id && context.supabase) {
      const { data } = await context.supabase
        .from("posts")
        .select(
          "id,post_name,post_type,post_address,post_description,is_active,images",
        )
        .eq("id", record.post_id)
        .single();
      post = data;
    }

    message = `${emoji} <b>POST REPORTED</b>\n━━━━━━━━━━━━━━━━━━━━\n\n`;
    message += `<b>📋 Report Details</b>\n`;
    message += `• Reason: <b>${(reason || "Not specified").replace(/_/g, " ")}</b>\n`;

    if (record.description && record.description !== "-") {
      message += `• Description: ${escapeHtml(truncate(record.description as string, 150))}\n`;
    }

    if (
      record.ai_severity_score !== null &&
      record.ai_severity_score !== undefined
    ) {
      const score = record.ai_severity_score as number;
      const severityIcon = score >= 70 ? "🔴" : score >= 40 ? "🟡" : "🟢";
      message += `• AI Severity: ${severityIcon} ${score}/100\n`;
    }

    if (post) {
      const postEmoji = postTypeEmoji[(post.post_type as string) || ""] ||
        postTypeEmoji.default;
      message += `\n<b>${postEmoji} Reported Post</b>\n`;
      message += `• Title: <b>${escapeHtml(post.post_name as string)}</b>\n`;
      message += `• Type: ${post.post_type || "Unknown"}\n`;
      message += `• Status: ${post.is_active ? "✅ Active" : "❌ Inactive"}\n`;

      if (post.images && (post.images as string[]).length > 0) {
        imageUrl = (post.images as string[])[0];
      }

      {
        const slug = String((post as Record<string, unknown>).post_name || "")
          .toLowerCase()
          .trim()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/^-+|-+$/g, "")
          .slice(0, 60) || "item";
        message += `\n🔗 <a href="${getAppUrl()}/product/${post.id}-${slug}">View Post</a>\n`;
      }
    }

    message += `\n<b>👤 Reported by:</b> ${getProfileName(reporter)}`;
    message += `\n\n🔧 <a href="${getAppUrl()}/admin/reports">Manage in Admin</a>`;
  } // Handle forum reports
  else if (tableName === "forum_reports" || record.forum_id !== undefined) {
    const isCommentReport = !!record.comment_id;

    message = `${emoji} <b>${isCommentReport ? "COMMENT" : "FORUM POST"} REPORTED</b>\n`;
    message += `━━━━━━━━━━━━━━━━━━━━\n\n`;
    message += `<b>📋 Report Details</b>\n`;
    message += `• Reason: <b>${(reason || "Not specified").replace(/_/g, " ")}</b>\n`;

    if (record.description && record.description !== "-") {
      message += `• Description: ${escapeHtml(truncate(record.description as string, 150))}\n`;
    }

    message += `\n<b>👤 Reported by:</b> ${getProfileName(reporter)}`;
    message += `\n\n🔧 <a href="${getAppUrl()}/admin/forum/reports">Manage in Admin</a>`;
  } // General reports
  else {
    message = `📢 <b>GENERAL REPORT</b>\n━━━━━━━━━━━━━━━━━━━━\n\n`;
    if (record.description && record.description !== "-") {
      message += `<b>Description:</b>\n${
        escapeHtml(truncate(record.description as string, 400))
      }\n`;
    }
    message += `\n<b>👤 Reported by:</b> ${getProfileName(reporter)}`;
    message += `\n\n🔧 <a href="${getAppUrl()}/admin/reports">Manage in Admin</a>`;
  }

  let sent = false;
  if (imageUrl) {
    sent = await sendPhoto(getAdminChatId(), imageUrl, message);
  }
  if (!sent) {
    const sentId = await sendMessage(getAdminChatId(), message, {
      disable_web_page_preview: false,
    });
    sent = !!sentId;
  }

  logger.info("Report trigger processed", {
    requestId: context.requestId,
    reportId: record.id,
    table: tableName,
    sent,
    hasImage: !!imageUrl,
  });

  return {
    success: sent,
    message: sent ? "Report notification sent" : "Failed to send notification",
    hasImage: !!imageUrl,
  };
}

// =============================================================================
// Trigger: New Listing (Authenticated - Notify Nearby Users)
// =============================================================================

export async function handleTriggerNewListing(
  body: unknown,
  context: NotificationContext,
): Promise<{
  success: boolean;
  notificationCount?: number;
  queuedCount?: number;
  deferredCount?: number;
  error?: string;
}> {
  if (!context.userId) {
    return { success: false, error: "Authentication required" };
  }

  const request = body as {
    foodItemId: string;
    title: string;
    latitude: number;
    longitude: number;
    radiusKm?: number;
    useQueue?: boolean;
    bypassQuietHours?: boolean;
  };

  if (
    !request.foodItemId || !request.title || !request.latitude ||
    !request.longitude
  ) {
    return {
      success: false,
      error: "Missing required fields: foodItemId, title, latitude, longitude",
    };
  }

  const {
    foodItemId,
    title,
    latitude,
    longitude,
    radiusKm = 10,
    useQueue = true,
    bypassQuietHours = false,
  } = request;

  let notificationCount = 0;
  let queuedCount = 0;
  let deferredCount = 0;

  // Queue-based notification with consolidation
  if (useQueue) {
    const { data: queueResult, error: queueError } = await context.supabase.rpc(
      "queue_nearby_notifications",
      {
        p_food_item_id: foodItemId,
        p_sender_id: context.userId,
        p_latitude: latitude,
        p_longitude: longitude,
        p_title: title,
        p_notification_type: "nearby_post",
        p_radius_km: radiusKm,
        p_consolidation_key: `nearby_post_${latitude.toFixed(2)}_${longitude.toFixed(2)}`,
        p_bypass_quiet_hours: bypassQuietHours,
      },
    );

    if (!queueError && queueResult) {
      queuedCount = queueResult.queued || 0;
      deferredCount = queueResult.deferred || 0;
      notificationCount = queueResult.immediate || 0;
    }
  }

  // Fallback to direct bulk notification
  if (!useQueue || (queuedCount === 0 && notificationCount === 0)) {
    const { data: directCount, error: rpcError } = await context.supabase.rpc(
      "notify_nearby_users_bulk",
      {
        p_food_item_id: foodItemId,
        p_sender_id: context.userId,
        p_latitude: latitude,
        p_longitude: longitude,
        p_title: title,
        p_notification_type: "new_listing",
        p_radius_km: radiusKm,
      },
    );

    if (rpcError) {
      logger.error("Bulk nearby notification fallback failed", new Error(rpcError.message));
      return { success: false, error: "Failed to send notifications" };
    }

    notificationCount = directCount || 0;
  }

  logger.info("New listing trigger processed", {
    requestId: context.requestId,
    foodItemId,
    notificationCount,
    queuedCount,
    deferredCount,
  });

  return {
    success: true,
    notificationCount,
    queuedCount,
    deferredCount,
  };
}

// =============================================================================
// Trigger: User Verified (Database Webhook)
// =============================================================================

export async function handleTriggerUserVerified(
  body: unknown,
  context: NotificationContext,
): Promise<{ success: boolean; message?: string; error?: string }> {
  const payload = body as Record<string, unknown> | null | undefined;
  let record: Record<string, unknown> | undefined;

  if (payload && typeof payload === "object") {
    if (
      "record" in payload && payload.record &&
      typeof payload.record === "object"
    ) {
      const innerRecord = payload.record as Record<string, unknown>;
      if (
        "record" in innerRecord && innerRecord.record &&
        typeof innerRecord.record === "object"
      ) {
        record = innerRecord.record as Record<string, unknown>;
      } else {
        record = innerRecord;
      }
    } else {
      record = payload;
    }
  }

  if (
    !record ||
    (!record.id && !record.email && !record.first_name && !record.nickname)
  ) {
    return { success: false, error: "Missing record data" };
  }

  if (isSyntheticRegistration(typeof record.email === "string" ? record.email : null)) {
    logger.info("Probe user verification — admin notification suppressed", {
      requestId: context.requestId,
      profileId: record.id,
    });
    return {
      success: true,
      message: "Probe user verification — admin notification suppressed",
    };
  }

  const name = [record.first_name, record.second_name].filter(Boolean).join(" ") ||
    (record.nickname as string) ||
    "User";

  const telegramId = record.telegram_id ? truncate(String(record.telegram_id), 32) : null;
  const rawHandle = record.username ?? record.nickname;
  const handle = typeof rawHandle === "string" ? truncate(rawHandle, 64) : null;
  const username = handle ? `@${escapeHtml(handle)}` : null;
  const source = telegramId
    ? `🤖 <b>Telegram Bot</b> ${username ? `(${username})` : `[ID: ${escapeHtml(telegramId)}]`}`
    : `🌐 <b>Web / App</b>`;

  let message = `🎉 <b>User Email Verified!</b>\n━━━━━━━━━━━━━━━━━━━━\n\n`;
  message += `👤 <b>Name:</b> ${escapeHtml(truncate(name as string, 160))}\n`;
  message += `📧 <b>Email:</b> <code>${
    escapeHtml(truncate((record.email as string) || "N/A", 254))
  }</code>\n`;
  message += `📱 <b>Source:</b> ${source}\n`;
  message += `✅ <b>Status:</b> Account Verified & Activated\n\n`;
  message += `🔧 <a href="${getAppUrl()}/admin/users">View User in Admin Dashboard</a>`;

  const sentId = await sendMessage(getAdminChatId(), message, {
    disable_web_page_preview: true,
  });
  const sent = !!sentId;

  logger.info("User verified trigger processed", {
    requestId: context.requestId,
    profileId: record.id,
    source: telegramId ? "telegram" : "web_app",
    sent,
  });

  return {
    success: sent,
    message: sent ? "User verification notification sent" : "Failed to send notification",
  };
}

// =============================================================================
// Main Trigger Router
// =============================================================================

export async function handleTrigger(
  triggerType: string,
  body: unknown,
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  message?: string;
  enrichment?: NewUserDeliveryProof;
  error?: string;
}> {
  logger.info("Processing trigger", {
    requestId: context.requestId,
    triggerType,
  });

  try {
    switch (triggerType) {
      case "new-post":
        return handleTriggerNewPost(body, context);

      case "new-user":
        return handleTriggerNewUser(body, context);

      case "user-verified":
        return handleTriggerUserVerified(body, context);

      case "forum-post":
        return handleTriggerForumPost(body, context);

      case "new-report":
        return handleTriggerNewReport(body, context);

      case "new-listing":
        return handleTriggerNewListing(body, context);

      // Authenticated preflight for the in-stack canary and deploy smoke.
      // It proves the service-credential path works without sending a
      // message or touching registration metadata.
      case "canary":
        return { success: true, message: "Canary acknowledged" };

      default:
        return {
          success: false,
          error: `Unknown trigger type: ${triggerType}`,
        };
    }
  } catch (error) {
    logger.error("Trigger processing failed", error as Error);
    return { success: false, error: (error as Error).message };
  }
}
