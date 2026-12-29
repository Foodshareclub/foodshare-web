/**
 * Data shaping for per-listing social preview cards (OG images).
 *
 * The card copy is catalog-driven on purpose: the subtitle fallback is the
 * localized category label (`categories.*`), which exists in all 21 locales,
 * so no new translation keys are introduced and the i18n ratchet gates stay
 * green. Listing titles and descriptions are user content and pass through
 * `generateOGImage`'s `stripSvgText` guard untouched.
 *
 * Locale resolution for the OG route is query-param based (`?locale=xx`):
 * social crawlers fetch `og:image` without cookies and without an Accept-Language
 * that matches the app's cookie-driven locale model, so a validated query param
 * is the only locale signal a crawler can carry. Per-request `og:locale` on the
 * page itself stays with the `[locale]`-URL SEO work (no cookie read here —
 * awaiting `cookies()` in listing metadata would opt every listing route out
 * of prerendering, a cost the root layout deliberately avoids).
 */
import { type Locale, defaultLocale, isValidLocale } from "@/i18n/config";
import { loadMessagesWithFallback } from "@/i18n/merge";
import type { InitialProductStateType } from "@/types/product.types";
import { getPostDetailSegment } from "@/utils/categoryMapping";

/** Canonical detail segment → `categories.*` catalog key (mirrors CATEGORY_DB_TYPES in detail-route). */
const CATEGORY_KEY_BY_SEGMENT: Record<string, string> = {
  food: "food",
  thing: "things",
  borrow: "borrow",
  wanted: "wanted",
  foodbank: "foodbanks",
  pantry: "pantries",
  fridge: "fridges",
  organisation: "organisations",
  volunteer: "volunteers",
  zerowaste: "zerowaste",
  vegan: "vegan",
};

/**
 * Validate a locale from the request; anything unparseable or unsupported
 * falls back to the default locale rather than erroring — an OG image is
 * never worth a 500.
 */
export function resolveOGLocale(raw: string | null | undefined): Locale {
  return raw && isValidLocale(raw) ? raw : defaultLocale;
}

export type ListingOGCard = {
  title: string;
  subtitle: string;
  /** Slot-0 cover image, when the listing has one (see listing-images invariant). */
  imageUrl?: string;
};

/**
 * Build the card's title/subtitle/cover for a listing in `locale`.
 *
 * - title: the listing name, falling back to the localized category label
 *   when the name is blank (never a hardcoded English string).
 * - subtitle: the listing description (truncated by the renderer), falling
 *   back to the localized category label.
 * - imageUrl: `images[0]` — the slot-0 cover, same selection the page and
 *   legacy card use; `safeOgImageUrl` inside the renderer validates the host.
 */
export async function buildListingOGCard(
  product: Pick<InitialProductStateType, "post_name" | "post_description" | "post_type" | "images">,
  locale: Locale,
): Promise<ListingOGCard> {
  const messages = (await loadMessagesWithFallback(locale)) as Record<string, unknown>;
  const categories = (messages.categories ?? {}) as Record<string, unknown>;
  const segment = getPostDetailSegment(product.post_type);
  const categoryKey = CATEGORY_KEY_BY_SEGMENT[segment] ?? "food";
  const categoryLabel =
    (typeof categories[categoryKey] === "string" ? (categories[categoryKey] as string) : "") ||
    (typeof categories.food === "string" ? (categories.food as string) : segment);

  const title = product.post_name?.trim() || categoryLabel;
  const description = typeof product.post_description === "string" ? product.post_description.trim() : "";
  const subtitle = description || categoryLabel;

  const images = Array.isArray(product.images) ? product.images : [];
  const imageUrl = typeof images[0] === "string" && images[0] ? images[0] : undefined;

  return { title, subtitle, imageUrl };
}
