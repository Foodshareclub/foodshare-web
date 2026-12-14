/**
 * Notification email rendering is an HTML sink.
 *
 * Titles and bodies can carry user content (listing names, message previews,
 * names). The default template must render that content as text, and an image
 * or unsubscribe URL must be an absolute http(s) URL — never `javascript:`.
 */

import { assert, assertEquals, assertStringIncludes } from "@std/assert";
import { formatEmailHtml } from "../api-v1-notifications/lib/orchestrator.ts";
import { sanitizeHeaderValue } from "../_shared/utils.ts";
import type { SendRequest } from "../api-v1-notifications/lib/types.ts";

function request(overrides: Partial<SendRequest> = {}): SendRequest {
  return {
    userId: "00000000-0000-0000-0000-000000000000",
    type: "system_announcement",
    title: "Title",
    body: "Body",
    ...overrides,
  };
}

Deno.test("notification email escapes user-controlled HTML", () => {
  const html = formatEmailHtml(request({
    title: '<script>alert("title")</script>',
    body: '<img src=x onerror="alert(1)">',
  }));

  assert(!html.includes("<script>"));
  assert(!html.includes('onerror="alert'));
  assertStringIncludes(html, "&lt;script&gt;");
  assertStringIncludes(html, "&lt;img");
});

Deno.test("notification email drops a non-http image URL", () => {
  const html = formatEmailHtml(request({ imageUrl: "javascript:alert(1)" }));

  assert(!html.includes("javascript:"));
  assert(!html.includes("<img"));
});

Deno.test("notification email drops a non-http unsubscribe URL", () => {
  const html = formatEmailHtml(request({
    data: { unsubscribe_url: "javascript:alert(2)" },
  }));

  assert(!html.includes("javascript:"));
  assertStringIncludes(html, 'href="#"');
});

Deno.test("notification email keeps an https image URL", () => {
  const html = formatEmailHtml(request({
    imageUrl: "https://cdn.example.com/a.png",
  }));

  assertStringIncludes(html, 'src="https://cdn.example.com/a.png"');
});

Deno.test("a mail subject cannot carry a new header", () => {
  assertEquals(
    sanitizeHeaderValue("Hello\r\nBcc: victim@example.com"),
    "Hello Bcc: victim@example.com",
  );
  assertEquals(sanitizeHeaderValue("  spaced\t\tout  "), "spaced out");
});
