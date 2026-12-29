/**
 * Platform detection and the handler registry for the webhook entry point.
 * The detection logic is the monolith's loop + JSON-shape fallback, converted
 * to early returns (behaviour-identical: first canHandle match wins, the
 * fallback only runs when no handler claimed the request). Handler order is
 * unchanged: apple, stripe, google_play.
 */

import type { PlatformHandler, SubscriptionPlatform } from "../../_shared/subscriptions/types.ts";
import { appleHandler } from "../handlers/apple.ts";
import { googlePlayHandler } from "../handlers/google-play.ts";
import { stripeHandler } from "../handlers/stripe.ts";

export const handlers: PlatformHandler[] = [
  appleHandler,
  stripeHandler,
  googlePlayHandler,
];

export interface PlatformDetection {
  handler: PlatformHandler;
  platform: SubscriptionPlatform;
}

export function detectPlatform(
  req: Request,
  body: string,
): PlatformDetection | null {
  for (const h of handlers) {
    if (h.canHandle(req)) {
      return { handler: h, platform: h.platform };
    }
  }

  try {
    const parsed = JSON.parse(body);

    if (parsed.signedPayload) {
      return { handler: appleHandler, platform: "apple" };
    } else if (
      parsed.object === "event" && parsed.type?.startsWith("customer.")
    ) {
      return { handler: stripeHandler, platform: "stripe" };
    } else if (parsed.message?.data) {
      return { handler: googlePlayHandler, platform: "google_play" };
    }
  } catch {
    // Not JSON
  }

  return null;
}
