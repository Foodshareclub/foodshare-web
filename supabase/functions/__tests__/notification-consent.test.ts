import { assertEquals } from "@std/assert";
import { mapTypeToCategory, shouldSendNotification } from "../_shared/notification-preferences.ts";

Deno.test("API event names resolve to the recipient's preference categories", () => {
  assertEquals(mapTypeToCategory("new_message"), "chats");
  assertEquals(mapTypeToCategory("new_listing_nearby"), "posts");
  assertEquals(mapTypeToCategory("listing_favorited"), "posts");
  assertEquals(mapTypeToCategory("marketing_campaign"), "marketing");
});

Deno.test("marketing requires explicit consent even for priority sends", async () => {
  for (const send of [true, false, undefined, "true"]) {
    const client = {
      rpc: () => Promise.resolve({ data: { send }, error: null }),
    } as unknown as Parameters<typeof shouldSendNotification>[0];
    const result = await shouldSendNotification(client, "recipient", {
      category: "marketing",
      channel: "email",
      bypassPreferences: true,
    });
    assertEquals(result.send, send === true);
  }
});
