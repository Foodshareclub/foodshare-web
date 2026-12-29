import { siteConfig } from "@/lib/metadata";
import type { MetadataRoute } from "next";

const LISTING_CATEGORY_PATHS = [
  "/food",
  "/food/",
  "/thing",
  "/thing/",
  "/borrow",
  "/borrow/",
  "/wanted",
  "/wanted/",
  "/foodbank",
  "/foodbank/",
  "/pantry",
  "/pantry/",
  "/fridge",
  "/fridge/",
  "/zerowaste",
  "/zerowaste/",
  "/vegan",
  "/vegan/",
  "/organisation",
  "/organisation/",
  "/volunteer",
  "/volunteer/",
];

const PUBLIC_ALLOW = [
  "/",
  ...LISTING_CATEGORY_PATHS,
  "/product",
  "/product/",
  "/listing",
  "/listing/",
  "/map",
  "/forum",
  "/forum/",
  "/challenge",
  "/help",
  "/terms",
  "/privacy",
];

const AI_CRAWLER_ALLOW = [
  "/",
  "/food",
  "/food/",
  "/thing",
  "/thing/",
  "/borrow",
  "/borrow/",
  "/wanted",
  "/wanted/",
  "/foodbank",
  "/foodbank/",
  "/pantry",
  "/pantry/",
  "/fridge",
  "/fridge/",
  "/zerowaste",
  "/zerowaste/",
  "/vegan",
  "/vegan/",
  "/organisation",
  "/organisation/",
  "/volunteer",
  "/volunteer/",
  "/product",
  "/listing",
  "/forum",
  "/help",
  "/map",
  "/challenge",
  "/terms",
  "/privacy",
];

const STANDARD_DISALLOW = [
  "/api/",
  "/admin/",
  "/profile/edit",
  "/settings/",
  "/auth/",
  "/food/new",
  "/food/*/edit",
  "/forum/new",
  "/chat",
  "/user-listings",
  // QA-only design-system gallery (visual-regression surface); noindex'd in
  // the route metadata too.
  "/design-system",
];

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: PUBLIC_ALLOW,
        disallow: [...STANDARD_DISALLOW, "/_next/", "/maintenance"],
      },
      {
        userAgent: "Googlebot",
        allow: [...PUBLIC_ALLOW, "/profile/"],
        disallow: STANDARD_DISALLOW,
      },
      { userAgent: "Twitterbot", allow: ["/"] },
      { userAgent: "facebookexternalhit", allow: ["/"] },
      { userAgent: "LinkedInBot", allow: ["/"] },
      { userAgent: "WhatsApp", allow: ["/"] },
      { userAgent: "TelegramBot", allow: ["/"] },
      {
        userAgent: "GPTBot",
        allow: AI_CRAWLER_ALLOW,
        disallow: STANDARD_DISALLOW,
      },
      {
        userAgent: "ChatGPT-User",
        allow: AI_CRAWLER_ALLOW,
        disallow: STANDARD_DISALLOW,
      },
      {
        userAgent: "CCBot",
        allow: AI_CRAWLER_ALLOW,
        disallow: STANDARD_DISALLOW,
      },
      {
        userAgent: "anthropic-ai",
        allow: AI_CRAWLER_ALLOW,
        disallow: STANDARD_DISALLOW,
      },
      {
        userAgent: "PerplexityBot",
        allow: AI_CRAWLER_ALLOW,
        disallow: STANDARD_DISALLOW,
      },
      {
        userAgent: "Google-Extended",
        allow: AI_CRAWLER_ALLOW,
        disallow: STANDARD_DISALLOW,
      },
    ],
    sitemap: [`${siteConfig.url}/sitemap.xml`, `${siteConfig.url}/forum/feed.xml`],
    host: siteConfig.url,
  };
}
