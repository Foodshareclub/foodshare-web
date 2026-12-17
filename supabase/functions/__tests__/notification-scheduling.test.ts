import { queueForDigest, scheduleNotification } from "../api-v1-notifications/lib/orchestrator.ts";
import { assertEquals, assertRejects } from "@std/assert";

for (
  const [table, enqueue, when] of [
    ["notification_queue", scheduleNotification, "2027-01-01T12:00:00Z"],
    ["notification_digest_queue", queueForDigest, "daily"],
  ] as const
) {
  for (const outcome of ["accepted", "rejected", "offline"]) {
    Deno.test(`${table} handles ${outcome} writes`, async () => {
      const request = {
        userId: "recipient",
        type: "new_message",
        title: "Message",
        body: "Open chat",
      } satisfies Parameters<typeof enqueue>[0];
      let written: unknown;
      const context = {
        supabase: {
          from: (name: string) => ({
            insert: (row: Record<string, unknown>) => {
              if (name === "notification_queue") assertEquals(row.status, "deferred");
              written = [name, row.user_id, row.title, row.body, row.notification_type];
              if (outcome === "offline") throw new Error("offline");
              return Promise.resolve({
                error: outcome === "rejected" ? { message: "constraint" } : null,
              });
            },
          }),
        },
      } as unknown as Parameters<typeof enqueue>[2];
      const run = () => enqueue(request, when, context);
      if (outcome === "accepted") await run();
      else await assertRejects(run, Error, "Failed to queue notification");
      assertEquals(written, [table, request.userId, request.title, request.body, request.type]);
    });
  }
}

Deno.test("digest cadence and destination come from each allowed channel", async () => {
  const { sendNotification } = await import("../api-v1-notifications/lib/orchestrator.ts");
  const rows: unknown[] = [];
  const context = {
    supabase: {
      rpc(name: string, args: { p_channel: string }) {
        assertEquals(name, "should_send_notification");
        return {
          data: {
            send: args.p_channel !== "sms",
            frequency: args.p_channel === "email" ? "weekly" : "daily",
          },
        };
      },
      from(table: string) {
        assertEquals(table, "notification_digest_queue");
        return {
          insert(row: { data: { digestChannel: string }; frequency: string }) {
            rows.push([row.data.digestChannel, row.frequency]);
            return { error: null };
          },
        };
      },
    },
  } as unknown as Parameters<typeof sendNotification>[1];
  const result = await sendNotification({
    userId: crypto.randomUUID(),
    type: "new_message",
    title: "Message",
    body: "Open chat",
    channels: ["push", "email", "sms"],
    data: { digestChannel: "sms" },
  }, context);
  assertEquals(result.scheduled, true);
  assertEquals(rows, [["push", "daily"], ["email", "weekly"]]);
});
