import { assertEquals } from "@std/assert";
import { handleDigestProcess } from "../api-v1-notifications/lib/handlers/index.ts";

for (const dryRun of [true, false]) {
  Deno.test(`digest acknowledges only accepted recipients (dryRun=${dryRun})`, async () => {
    const marked: string[] = [];
    let attempts = 0;
    const context = {
      requestId: "digest-test",
      supabase: {
        rpc(name: string, args: { p_notification_ids: string[] }) {
          if (name === "get_pending_digest_notifications") {
            return {
              data: ["email", "push", "failed", "offline"].map((user_id) => ({
                user_id,
                items: [{
                  id: user_id,
                  category: "posts",
                  title: "Apples",
                  data: { digestChannel: user_id === "email" ? "email" : "push" },
                }],
              })),
            };
          }
          assertEquals(name, "mark_digest_notifications_sent");
          marked.push(...args.p_notification_ids);
          return { error: null };
        },
      },
    } as unknown as Parameters<typeof handleDigestProcess>[1];
    const result = await handleDigestProcess({ dryRun }, context, (channel, request) => {
      attempts++;
      if (request.userId === "offline") return Promise.reject(new Error("offline"));
      return Promise.resolve({
        channel,
        success: request.userId === channel,
        attemptedAt: new Date().toISOString(),
      });
    });
    assertEquals(attempts, dryRun ? 0 : 4);
    assertEquals(marked, dryRun ? [] : ["email", "push"]);
    assertEquals(result.success, dryRun);
  });
}
