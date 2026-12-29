/**
 * Per-listing social preview card (OG image).
 *
 * Serves the generated cover+title card for any canonical listing URL
 * (`/food/4`, `/thing/123`, …) so `og:image` is a branded card instead of a
 * raw cover photo. Locale-aware via `?locale=xx`: social crawlers fetch
 * `og:image` without cookies, so the query param is the only locale signal a
 * crawler can carry; anything invalid falls back to the default locale.
 *
 * Data comes from `getProductById`, which is `'use cache'`-wrapped with the
 * `product-detail` cache profile — listing edits invalidate the card through
 * the same tag path as the page. The rendered PNG is cached at the edge by
 * the `Cache-Control` header below (1h fresh, 1d stale-while-revalidate),
 * mirroring the data freshness window.
 *
 * A concrete `/api/og/...` route takes precedence over the Hono catch-all
 * (`src/app/api/[[...route]]`), same as the existing `api/listings` and
 * `api/health` routes.
 */
import { NextRequest } from "next/server";
import { generateOGImage } from "@/lib/og-image";
import { getProductById } from "@/lib/data/products";
import { buildListingOGCard, resolveOGLocale } from "@/lib/listings/og-card";

/** 1h fresh for crawlers, 1d stale-while-revalidate; matches product-detail freshness. */
const OG_CACHE_CONTROL = "public, max-age=3600, stale-while-revalidate=86400";

function fallbackCard(status: number, cacheControl: string): Response {
  const image = generateOGImage({
    title: "FoodShare",
    subtitle: "Share Food, Reduce Waste",
    type: "default",
  });
  return new Response(image.body, {
    status,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": cacheControl,
    },
  });
}

export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id: idParam } = await params;
  // Same ID grammar as the listing pages: leading digits, optional slug suffix.
  const match = idParam.match(/^(\d+)/);
  const productId = match ? Number.parseInt(match[1], 10) : Number.NaN;

  if (Number.isNaN(productId) || productId <= 0) {
    return fallbackCard(404, "no-store");
  }

  const locale = resolveOGLocale(request.nextUrl.searchParams.get("locale"));

  let product;
  try {
    product = await getProductById(productId);
  } catch {
    // Transient data error: keep the preview alive with the brand card and
    // don't let a blip poison the edge cache.
    return fallbackCard(200, "no-store");
  }

  if (!product) {
    return fallbackCard(404, "no-store");
  }

  const card = await buildListingOGCard(product, locale);
  const image = generateOGImage({
    title: card.title,
    subtitle: card.subtitle,
    type: "food",
    imageUrl: card.imageUrl,
  });

  return new Response(image.body, {
    status: 200,
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": OG_CACHE_CONTROL,
    },
  });
}
