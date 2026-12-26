import { z } from "zod";
import { sendNotification } from "./orchestrator.ts";
import type { NotificationContext, SendRequest } from "./types.ts";
import { sendRequestSchema } from "./validation.ts";

// Only the service-authenticated scheduler reaches this route. Never accept
// recipient, channel, content or priority from the dispatch request.
export async function deliverDeferred(
  body: unknown,
  context: NotificationContext,
  deliver = sendNotification,
) {
  const input = z.object({ id: z.uuid() }).strict().safeParse(body);
  if (!input.success) return { success: false, error: "Invalid queue id" };
  const { id } = input.data;
  const queue = () => context.supabase.from("notification_queue");
  const { data, error } = await queue().update({ status: "delivering" })
    .eq("id", id).eq("status", "deferred").lte("scheduled_for", new Date().toISOString())
    .select("user_id,notification_type,payload").maybeSingle();
  if (error) return { success: false, error: "Claim failed" };
  if (!data) return { success: true, status: "skipped" };

  const parsed = sendRequestSchema.safeParse(data.payload);
  let status = "failed";
  let reason: string | null = "Invalid deferred payload";
  if (
    parsed.success && parsed.data.userId === data.user_id &&
    parsed.data.type === data.notification_type
  ) {
    reason = "Delivery unconfirmed";
    try {
      // Re-evaluate DND, changed preferences, timezone and digest frequency.
      const result = await deliver(parsed.data as SendRequest, context);
      if (result.blocked) {
        status = "dropped";
        reason = "Blocked by current preferences";
      } else if (result.success) {
        status = result.scheduled ? "rescheduled" : "sent";
        reason = null;
      }
    } catch {
      // A provider may have accepted before the exception. Avoid blind replay.
    }
  }
  const receipt = await queue().update({
    status,
    processed_at: new Date().toISOString(),
    error_message: reason,
  }).eq("id", id).eq("status", "delivering").select("id").single();
  if (receipt.error) return { success: false, error: "Receipt failed" };
  return { success: status !== "failed", status };
}
