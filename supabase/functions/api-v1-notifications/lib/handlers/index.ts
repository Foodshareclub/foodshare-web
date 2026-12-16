/**
 * Handlers Export
 *
 * Centralized export for all notification API handlers.
 *
 * @module api-v1-notifications/handlers
 */

export * from "./send.ts";
export * from "./triggers.ts";
export * from "./admin.ts";

// Export other handlers

import type { NotificationChannel, NotificationContext } from "../types.ts";
import { logger } from "../../../_shared/logger.ts";

/**
 * GET /health - Health check
 */
export async function handleHealth(
  _context: NotificationContext,
): Promise<{ status: string; version: string; timestamp: string }> {
  return {
    status: "healthy",
    version: "1.0.0",
    timestamp: new Date().toISOString(),
  };
}

/**
 * GET /stats - Statistics
 */
export async function handleStats(
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: Record<string, unknown>;
  error?: string;
}> {
  try {
    const { count, error } = await context.supabase
      .from("notification_delivery_log")
      .select("*", { count: "exact", head: true })
      .gte(
        "created_at",
        new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString(),
      );

    if (error) {
      return { success: false, error: error.message };
    }

    return {
      success: true,
      data: {
        last24Hours: {
          // `head: true` counts in PostgreSQL and returns no rows. The old
          // query pulled every delivery row in the window just to read
          // `data.length`, so a public stats call could transfer thousands of
          // rows.
          total: count ?? 0,
        },
      },
    };
  } catch (error) {
    return {
      success: false,
      error: (error as Error).message,
    };
  }
}

/**
 * GET /preferences - Get user preferences
 */
export async function handleGetPreferences(
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  if (!context.userId) {
    return { success: false, error: "User ID required" };
  }

  try {
    const { data, error } = await context.supabase.rpc(
      "get_notification_preferences",
      {
        p_user_id: context.userId,
      },
    );

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, data };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/**
 * PUT /preferences - Update user preferences
 */
export async function handleUpdatePreferences(
  body: unknown,
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  if (!context.userId) {
    return { success: false, error: "User ID required" };
  }

  try {
    const { data, error } = await context.supabase.rpc(
      "update_notification_settings",
      {
        p_user_id: context.userId,
        p_settings: body,
      },
    );

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, data };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/**
 * PUT /preferences/channel - Update specific category channel preference
 */
export async function handleUpdateCategoryChannelPreference(
  body: unknown,
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  if (!context.userId) {
    return { success: false, error: "User ID required" };
  }

  const { category, channel, enabled, frequency = "instant" } = (body as {
    category?: string;
    channel?: string;
    enabled?: boolean;
    frequency?: string;
  }) || {};

  if (!category || !channel || enabled === undefined) {
    return { success: false, error: "category, channel, and enabled are required" };
  }

  try {
    const { data, error } = await context.supabase.rpc(
      "update_notification_preference_channel",
      {
        p_user_id: context.userId,
        p_category: category,
        p_channel: channel,
        p_enabled: enabled,
        p_frequency: frequency,
      },
    );

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, data };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/**
 * POST /preferences/dnd - Enable Do Not Disturb
 */
export async function handleEnableDnd(
  body: unknown,
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  if (!context.userId) {
    return { success: false, error: "User ID required" };
  }

  try {
    const { duration_hours = 8 } = (body as { duration_hours?: number }) || {};
    const until = new Date(Date.now() + duration_hours * 60 * 60 * 1000);

    const { data: _data, error } = await context.supabase.rpc(
      "update_notification_settings",
      {
        p_user_id: context.userId,
        p_settings: {
          dnd: {
            enabled: true,
            until: until.toISOString(),
          },
        },
      },
    );

    if (error) {
      return { success: false, error: error.message };
    }

    return {
      success: true,
      data: { dnd_enabled: true, dnd_until: until.toISOString() },
    };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/**
 * DELETE /preferences/dnd - Disable Do Not Disturb
 */
export async function handleDisableDnd(
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  if (!context.userId) {
    return { success: false, error: "User ID required" };
  }

  try {
    const { data: _data, error } = await context.supabase.rpc(
      "update_notification_settings",
      {
        p_user_id: context.userId,
        p_settings: {
          dnd: {
            enabled: false,
            until: null,
          },
        },
      },
    );

    if (error) {
      return { success: false, error: error.message };
    }

    return { success: true, data: { dnd_enabled: false } };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/**
 * POST /webhook/:provider - Handle provider webhook
 * Processes delivery events from email providers (Resend, Brevo, SES, MailerSend)
 */
export async function handleWebhook(
  provider: string,
  body: unknown,
  context: NotificationContext,
): Promise<{
  success: boolean;
  message?: string;
  processed?: number;
  errors?: string[];
}> {
  const startTime = performance.now();

  logger.info("Webhook received", {
    requestId: context.requestId,
    provider,
  });

  try {
    const events = parseWebhookEvents(provider, body);

    if (events.length === 0) {
      return {
        success: true,
        message: "No events to process",
        processed: 0,
      };
    }

    let processed = 0;
    const errors: string[] = [];

    for (const event of events) {
      try {
        const { error } = await context.supabase.rpc(
          "update_email_delivery_status",
          {
            p_message_id: event.messageId,
            p_status: event.status,
            p_metadata: event.metadata || {},
          },
        );

        if (error) {
          errors.push(`${event.messageId}: ${error.message}`);
        } else {
          processed++;
        }
      } catch (e) {
        errors.push(`${event.messageId}: ${(e as Error).message}`);
      }
    }

    const durationMs = Math.round(performance.now() - startTime);

    logger.info("Webhook processing complete", {
      requestId: context.requestId,
      provider,
      eventsReceived: events.length,
      processed,
      errors: errors.length,
      durationMs,
    });

    return {
      success: true,
      message: `Processed ${processed}/${events.length} events`,
      processed,
      errors: errors.length > 0 ? errors : undefined,
    };
  } catch (error) {
    logger.error("Webhook processing failed", error as Error);
    return {
      success: false,
      message: (error as Error).message,
    };
  }
}

/**
 * Webhook event structure
 */
interface WebhookEvent {
  messageId: string;
  status:
    | "sent"
    | "delivered"
    | "opened"
    | "clicked"
    | "bounced"
    | "complained"
    | "failed";
  metadata?: Record<string, unknown>;
}

/**
 * Parse webhook events from different providers
 */
function parseWebhookEvents(provider: string, body: unknown): WebhookEvent[] {
  const events: WebhookEvent[] = [];

  try {
    switch (provider.toLowerCase()) {
      case "resend":
        return parseResendEvents(body);
      case "brevo":
        return parseBrevoEvents(body);
      case "ses":
      case "aws":
        return parseSesEvents(body);
      case "mailersend":
        return parseMailerSendEvents(body);
      case "fcm":
        return parseFcmEvents(body);
      default:
        logger.warn("Unknown webhook provider", { provider });
        return events;
    }
  } catch (error) {
    logger.error("Failed to parse webhook events", error as Error, {
      provider,
    });
    return events;
  }
}

/**
 * Parse Resend webhook events
 * @see https://resend.com/docs/dashboard/webhooks/event-types
 */
function parseResendEvents(body: unknown): WebhookEvent[] {
  const payload = body as {
    type?: string;
    data?: {
      email_id?: string;
      to?: string[];
      bounce?: { type?: string };
    };
  };

  if (!payload.type || !payload.data?.email_id) return [];

  const statusMap: Record<string, WebhookEvent["status"]> = {
    "email.sent": "sent",
    "email.delivered": "delivered",
    "email.opened": "opened",
    "email.clicked": "clicked",
    "email.bounced": "bounced",
    "email.complained": "complained",
    "email.delivery_delayed": "sent",
  };

  const status = statusMap[payload.type];
  if (!status) return [];

  return [{
    messageId: payload.data.email_id,
    status,
    metadata: {
      eventType: payload.type,
      recipient: payload.data.to?.[0],
      bounceType: payload.data.bounce?.type,
    },
  }];
}

/**
 * Parse Brevo (Sendinblue) webhook events
 * @see https://developers.brevo.com/docs/transactional-webhooks
 */
function parseBrevoEvents(body: unknown): WebhookEvent[] {
  const payload = body as {
    event?: string;
    "message-id"?: string;
    email?: string;
    reason?: string;
    tag?: string;
  };

  if (!payload.event || !payload["message-id"]) return [];

  const statusMap: Record<string, WebhookEvent["status"]> = {
    delivered: "delivered",
    opened: "opened",
    click: "clicked",
    hard_bounce: "bounced",
    soft_bounce: "bounced",
    complaint: "complained",
    blocked: "failed",
    error: "failed",
    unsubscribed: "complained",
  };

  const status = statusMap[payload.event];
  if (!status) return [];

  return [{
    messageId: payload["message-id"],
    status,
    metadata: {
      eventType: payload.event,
      recipient: payload.email,
      errorMessage: payload.reason,
      tag: payload.tag,
    },
  }];
}

/**
 * Parse AWS SES webhook events (via SNS)
 * @see https://docs.aws.amazon.com/ses/latest/dg/notification-contents.html
 */
function parseSesEvents(body: unknown): WebhookEvent[] {
  // SES events come via SNS and may be wrapped
  let payload = body as Record<string, unknown>;

  // Handle SNS confirmation
  if (payload.Type === "SubscriptionConfirmation") {
    logger.info("SNS subscription confirmation received");
    return [];
  }

  // Parse SNS message if wrapped
  if (payload.Type === "Notification" && typeof payload.Message === "string") {
    try {
      payload = JSON.parse(payload.Message as string);
    } catch {
      return [];
    }
  }

  const notification = payload as {
    notificationType?: string;
    eventType?: string;
    mail?: {
      messageId?: string;
      destination?: string[];
    };
    bounce?: {
      bounceType?: string;
      bounceSubType?: string;
    };
    complaint?: {
      complaintFeedbackType?: string;
    };
    delivery?: {
      timestamp?: string;
    };
  };

  const eventType = notification.notificationType || notification.eventType;
  const messageId = notification.mail?.messageId;

  if (!eventType || !messageId) return [];

  const statusMap: Record<string, WebhookEvent["status"]> = {
    Delivery: "delivered",
    Bounce: "bounced",
    Complaint: "complained",
    Send: "sent",
    Open: "opened",
    Click: "clicked",
    Reject: "failed",
    DeliveryDelay: "sent",
  };

  const status = statusMap[eventType];
  if (!status) return [];

  return [{
    messageId,
    status,
    metadata: {
      eventType,
      recipients: notification.mail?.destination,
      bounceType: notification.bounce?.bounceType,
      bounceSubType: notification.bounce?.bounceSubType,
      complaintType: notification.complaint?.complaintFeedbackType,
    },
  }];
}

/**
 * Parse MailerSend webhook events
 * @see https://developers.mailersend.com/api/v1/webhooks.html
 */
function parseMailerSendEvents(body: unknown): WebhookEvent[] {
  const payload = body as {
    type?: string;
    data?: {
      email?: {
        message?: {
          id?: string;
        };
      };
      recipient?: {
        email?: string;
      };
      url?: string;
      reason?: string;
    };
  };

  if (!payload.type || !payload.data?.email?.message?.id) return [];

  const statusMap: Record<string, WebhookEvent["status"]> = {
    "activity.sent": "sent",
    "activity.delivered": "delivered",
    "activity.opened": "opened",
    "activity.clicked": "clicked",
    "activity.soft_bounced": "bounced",
    "activity.hard_bounced": "bounced",
    "activity.spam_complaint": "complained",
    "activity.unsubscribed": "complained",
  };

  const status = statusMap[payload.type];
  if (!status) return [];

  return [{
    messageId: payload.data.email.message.id,
    status,
    metadata: {
      eventType: payload.type,
      recipient: payload.data.recipient?.email,
      clickedUrl: payload.data.url,
      errorMessage: payload.data.reason,
    },
  }];
}

/**
 * Parse FCM webhook events (delivery receipts)
 * Note: FCM doesn't have webhooks, this handles any custom callback implementation
 */
function parseFcmEvents(body: unknown): WebhookEvent[] {
  const payload = body as {
    messageId?: string;
    status?: string;
    error?: string;
  };

  if (!payload.messageId) return [];

  const statusMap: Record<string, WebhookEvent["status"]> = {
    sent: "sent",
    delivered: "delivered",
    opened: "opened",
    failed: "failed",
    unregistered: "failed",
  };

  const status = statusMap[payload.status || "sent"];
  if (!status) return [];

  return [{
    messageId: payload.messageId,
    status,
    metadata: {
      eventType: payload.status,
      errorMessage: payload.error,
    },
  }];
}

/**
 * POST /digest/process - Process digest notifications (cron)
 */
export async function handleDigestProcess(
  body: unknown,
  context: NotificationContext,
  deliver?: typeof import("../orchestrator.ts").sendToChannel,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  const startTime = performance.now();

  try {
    const { frequency = "daily", limit = 100, dryRun = false } = (body as {
      frequency?: string;
      limit?: number;
      dryRun?: boolean;
    }) || {};

    logger.info("Processing digest notifications", {
      requestId: context.requestId,
      frequency,
      limit,
      dryRun,
    });

    // Fetch pending digest notifications grouped by user
    const { data: userDigests, error: fetchError } = await context.supabase.rpc(
      "get_pending_digest_notifications",
      {
        p_frequency: frequency,
        p_limit: limit,
      },
    );

    if (fetchError) {
      logger.error(
        "Failed to fetch digest notifications",
        new Error(fetchError.message),
      );
      return {
        success: false,
        error: `Failed to fetch pending notifications: ${fetchError.message}`,
      };
    }

    if (!userDigests || userDigests.length === 0) {
      logger.info("No pending digest notifications", { frequency });
      return {
        success: true,
        data: {
          frequency,
          usersProcessed: 0,
          notificationsSent: 0,
          emailsSent: 0,
          pushSent: 0,
          dryRun,
          durationMs: Math.round(performance.now() - startTime),
        },
      };
    }

    const recipients = new Set<string>();
    let delivered = 0;
    let emailsSent = 0;
    let emailsFailed = 0;
    let pushSent = 0;
    let pushFailed = 0;
    const allNotificationIds: string[] = [];
    const errors: string[] = [];

    // Process each user's digest
    for (const userDigest of userDigests) {
      recipients.add(userDigest.user_id);
      const items = userDigest.items || [];
      const notificationIds = items.map((item: { id: string }) => item.id);
      let accepted = false;

      if (dryRun) {
        logger.info("Dry run: would send digest", {
          userId: userDigest.user_id,
          itemCount: items.length,
        });
        continue;
      }

      const channel = items[0]?.data?.digestChannel as NotificationChannel;
      if (
        !["push", "email", "sms", "in_app", "telegram"].includes(channel) ||
        items.some((item: { data?: { digestChannel?: string } }) =>
          item.data?.digestChannel !== channel
        )
      ) {
        errors.push("Invalid digest channel");
        continue;
      }
      try {
        const sendToChannel = deliver ?? (await import("../orchestrator.ts")).sendToChannel;
        const result = await sendToChannel(channel, {
          userId: userDigest.user_id,
          type: "digest",
          title: createDigestTitle(items, frequency),
          body: createDigestBody(items),
          data: { type: "digest", frequency, itemCount: String(items.length) },
          collapseKey: `digest-${frequency}`,
        }, context);
        accepted = result.success;
      } catch {
        // Failed rows remain pending for the next scheduled run.
      }
      if (channel === "email") {
        if (accepted) emailsSent++;
        else emailsFailed++;
      }
      if (channel === "push") {
        if (accepted) pushSent++;
        else pushFailed++;
      }
      if (accepted) {
        delivered++;
        allNotificationIds.push(...notificationIds);
      } else {
        errors.push("No channel accepted the digest");
      }
    }

    const usersProcessed = recipients.size;
    // Mark notifications as sent (unless dry run)
    if (!dryRun && allNotificationIds.length > 0) {
      const { error: markError } = await context.supabase.rpc(
        "mark_digest_notifications_sent",
        { p_notification_ids: allNotificationIds },
      );

      if (markError) {
        errors.push(
          `Failed to mark notifications as sent: ${markError.message}`,
        );
      }
    }

    const durationMs = Math.round(performance.now() - startTime);

    logger.info("Digest processing complete", {
      frequency,
      usersProcessed,
      emailsSent,
      emailsFailed,
      pushSent,
      pushFailed,
      durationMs,
    });

    return {
      success: errors.length === 0,
      error: errors.length > 0 ? "Digest processing encountered errors" : undefined,
      data: {
        frequency,
        usersProcessed,
        notificationsSent: delivered,
        emailsSent,
        emailsFailed,
        pushSent,
        pushFailed,
        errors: errors.length > 0 ? errors : undefined,
        dryRun,
        durationMs,
      },
    };
  } catch (error) {
    return {
      success: false,
      error: (error as Error).message,
    };
  }
}

// Helper functions for digest
function createDigestTitle(
  items: Array<{ category?: string }>,
  frequency: string,
): string {
  const categoryNames: Record<string, string> = {
    posts: "listings",
    forum: "forum posts",
    challenges: "challenge updates",
    comments: "comments",
    chats: "messages",
    social: "social updates",
    system: "system alerts",
  };

  const categoryCounts: Record<string, number> = {};
  for (const item of items) {
    const cat = item.category || "notifications";
    categoryCounts[cat] = (categoryCounts[cat] || 0) + 1;
  }

  const categories = Object.entries(categoryCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 2);

  if (categories.length === 1) {
    const [category, count] = categories[0];
    const name = categoryNames[category] || "notifications";
    return `${count} new ${name}`;
  }

  const total = items.length;
  const frequencyLabel = frequency === "hourly"
    ? "this hour"
    : frequency === "daily"
    ? "today"
    : "this week";
  return `${total} notifications ${frequencyLabel}`;
}

function createDigestBody(items: Array<{ title?: string }>): string {
  const previews = items.slice(0, 3).map((item) => `• ${item.title || "New notification"}`);
  if (items.length > 3) {
    previews.push(`...and ${items.length - 3} more`);
  }
  return previews.join("\n");
}

/**
 * GET /dashboard - Dashboard statistics
 */
export async function handleDashboard(
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  try {
    // Get last 24h statistics
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    const countRows = (status?: "delivered" | "failed") => {
      let query = context.supabase
        .from("notification_delivery_log")
        .select("*", { count: "exact", head: true })
        .gte("created_at", since);
      if (status) query = query.eq("status", status);
      return query;
    };

    // Count in PostgreSQL, in parallel, without downloading the 24h log. The
    // previous version selected every row and filtered it in JavaScript.
    const [total, delivered, failed] = await Promise.all([
      countRows(),
      countRows("delivered"),
      countRows("failed"),
    ]);

    const error = total.error ?? delivered.error ?? failed.error;
    if (error) {
      return { success: false, error: error.message };
    }

    const stats = {
      period: "24h",
      total: total.count ?? 0,
      delivered: delivered.count ?? 0,
      failed: failed.count ?? 0,
    };

    return { success: true, data: stats };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}

/**
 * GET / or GET /?mode=aggregate - List user notifications
 * Replaces /bff/notifications
 */
export async function handleListNotifications(
  url: URL,
  context: NotificationContext,
): Promise<{
  success: boolean;
  data?: unknown;
  error?: string;
}> {
  if (!context.userId) {
    return { success: false, error: "User ID required" };
  }

  try {
    const mode = url.searchParams.get("mode");
    const limit = parseInt(url.searchParams.get("limit") || "20");
    const unreadOnly = url.searchParams.get("unreadOnly") === "true";

    // Get notifications from in_app_notifications table
    let query = context.supabase
      .from("in_app_notifications")
      .select("*")
      .eq("user_id", context.userId)
      .order("created_at", { ascending: false })
      .limit(limit);

    if (unreadOnly) {
      // Not a rename. `in_app_notifications` records read state as the
      // `read_at` timestamp, with NULL meaning unread — there is no
      // `is_read` boolean, so the old filter was rejected by PostgREST and
      // the unread-only variant returned every notification.
      query = query.is("read_at", null);
    }

    const { data: notifications, error } = await query;

    if (error) {
      return { success: false, error: error.message };
    }

    // If aggregate mode, include unread counts
    if (mode === "aggregate") {
      const { count: unreadCount } = await context.supabase
        .from("in_app_notifications")
        .select("*", { count: "exact", head: true })
        .eq("user_id", context.userId)
        .is("read_at", null);

      return {
        success: true,
        data: {
          notifications: notifications || [],
          unreadCount: unreadCount || 0,
        },
      };
    }

    return {
      success: true,
      data: { notifications: notifications || [] },
    };
  } catch (error) {
    return { success: false, error: (error as Error).message };
  }
}
