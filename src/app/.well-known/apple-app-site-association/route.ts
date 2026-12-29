import { NextResponse } from "next/server";

/**
 * Apple App Site Association (AASA) file for Universal Links
 * This enables deep linking from foodshare.club to the iOS app
 *
 * @see https://developer.apple.com/documentation/xcode/supporting-associated-domains
 */
export async function GET() {
  const aasa = {
    applinks: {
      apps: [], // Must be empty array per Apple spec
      details: [
        {
          appID: "DCKVD6LKYV.com.flutterflow.foodshare",
          paths: [
            // Auth routes
            "/auth/*",
            "/login-callback",
            // Content routes
            "/food/*",
            // Listing-share deep links: /product/:id is the canonical web
            // listing URL (/listing/* and /products/* redirect to it); the
            // app's DeepLinkParser already maps these to .listing(id).
            "/product/*",
            "/listing/*",
            "/profile/*",
            "/messages/*",
            "/challenge/*",
            "/forum/*",
            "/map/*",
            // User routes
            "/my-posts",
            "/my-posts/*",
            "/chat",
            "/chat/*",
            "/settings",
            "/settings/*",
            "/notifications",
            // Community routes
            "/donation",
            "/help",
            "/feedback",
            // Legal/info routes
            "/privacy",
            "/terms",
          ],
        },
      ],
    },
    webcredentials: {
      apps: ["DCKVD6LKYV.com.flutterflow.foodshare"],
    },
    appclips: {
      apps: ["DCKVD6LKYV.com.flutterflow.foodshare.clip"],
    },
  };

  return NextResponse.json(aasa, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
