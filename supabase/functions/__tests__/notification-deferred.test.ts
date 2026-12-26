import { assertEquals } from "@std/assert";
import { deliverDeferred } from "../api-v1-notifications/lib/deferred.ts";

for (const outcome of ["sent", "dropped", "rescheduled", "failed", "mismatch", "exception"]) {
  Deno.test(`deferred notification: ${outcome} and duplicate dispatch`, async () => {
    const id = crypto.randomUUID();
    const userId = crypto.randomUUID();
    const payload = { userId, type: "new_message", title: "Message", body: "Open chat" };
    let status = "deferred";
    let attempts = 0;
    const context = {
      supabase: {
        from(table: string) {
          assertEquals(table, "notification_queue");
          const filters: Record<string, string> = {};
          let next = "";
          return {
            update(values: { status: string }) {
              next = values.status;
              return this;
            },
            eq(key: string, value: string) {
              filters[key] = value;
              return this;
            },
            lte(key: string, value: string) {
              filters[key] = value;
              return this;
            },
            select() {
              return this;
            },
            maybeSingle() {
              assertEquals(filters.id, id);
              assertEquals(filters.status, "deferred");
              assertEquals(Boolean(Date.parse(filters.scheduled_for)), true);
              assertEquals(next, "delivering");
              if (status !== filters.status) return { data: null };
              status = next;
              return {
                data: {
                  user_id: outcome === "mismatch" ? crypto.randomUUID() : userId,
                  notification_type: payload.type,
                  payload,
                },
              };
            },
            single() {
              assertEquals(filters, { id, status: "delivering" });
              status = next;
              return { data: { id } };
            },
          };
        },
      },
    } as unknown as Parameters<typeof deliverDeferred>[1];
    const run = () =>
      deliverDeferred({ id }, context, () => {
        attempts++;
        if (outcome === "exception") return Promise.reject(new Error("offline"));
        return Promise.resolve({
          success: outcome === "sent" || outcome === "rescheduled",
          blocked: outcome === "dropped",
          scheduled: outcome === "rescheduled",
          channels: [],
          userId,
          notificationId: id,
          timestamp: new Date().toISOString(),
        });
      });
    assertEquals((await deliverDeferred({ id, payload }, context)).success, false);
    const [first, duplicate] = await Promise.all([run(), run()]);
    assertEquals(duplicate.status, "skipped");
    assertEquals(attempts, outcome === "mismatch" ? 0 : 1);
    assertEquals(status, ["exception", "mismatch"].includes(outcome) ? "failed" : outcome);
    assertEquals(first.success, status !== "failed");
  });
}
