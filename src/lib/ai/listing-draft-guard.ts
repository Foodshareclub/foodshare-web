/**
 * Hallucination guard for AI listing-draft generation (t_00c2b8a3).
 *
 * The draft action turns an author's photos into a listing title and
 * description. The only facts a draft may state are the ones the listing
 * inputs carry: what is visible in the photos, and the category the author
 * selected. This module owns both ends of that constraint:
 *
 *  1. `buildDraftSystemPrompt` — the prompt contract. It instructs the model
 *     to describe only what is visible and pins the guardrails that forbid
 *     health, origin, and freshness claims. The guardrail literals are
 *     exported so the eval can assert each appears exactly once (the
 *     t_8cf8287e harness shape).
 *  2. `findInventedClaims` — the output guard. A deterministic scan of the
 *     generated text against a curated lexicon of unverifiable claim
 *     classes. The action fails closed: a draft with any hit is rejected,
 *     never delivered. Claims the listing inputs support (e.g. "vegan" for
 *     an author-declared vegan listing) are allowed via ALLOWED_DRAFT_CLAIMS.
 *
 * The lexicon is deliberately phrase-level: harmless single words stay out,
 * claim combinations that a photo cannot verify stay in.
 */

/** Pinned vision model — the eval asserts every request carries it. */
export const DRAFT_MODEL = "llama-3.2-11b-vision-preview";

/**
 * Pinned prompt guardrails. Each literal must appear exactly once in the
 * built system prompt; the eval fails on drift in either direction.
 */
export const DRAFT_GUARDRAILS: readonly string[] = [
  "You generate listing drafts for a community sharing platform from the author's photos.",
  "The photos are the only source of facts: describe only what is visible in them.",
  "Never state or imply health, dietary, allergen, or nutritional claims (for example vegan, gluten-free, organic, healthy, high-protein, immune-boosting).",
  "Never state or imply origin, provenance, or production claims (for example homemade, store-bought, local, farm-fresh, artisan, imported, handmade).",
  "Never state or imply freshness, condition, quantity, brand, or price claims that are not clearly visible.",
  "If a detail cannot be verified from the photos, omit it — an accurate short description beats an elaborate one.",
  "Keep the title concise (under 60 characters).",
  "Keep the description brief (2-4 sentences, under 300 characters).",
  "Be friendly and community-oriented.",
  'Respond in JSON format: { "title": "...", "description": "..." }',
];

const CATEGORY_GUIDANCE: Record<string, string> = {
  food: "This is a food sharing listing. Describe the visible food and its presentation only.",
  thing: "This is a free item listing. Describe the item's visible appearance, color, and features.",
  borrow: "This is a borrowing listing. Describe the visible item available for borrowing.",
  wanted: "This is a wanted listing. Describe what the photos show the request involves.",
  zerowaste: "This is a zero-waste listing. Describe the visible item and its reuse potential.",
  vegan:
    "This is a vegan food listing; the author has declared it vegan. You may say the listing is vegan, " +
    "but make no other dietary, allergen, nutritional, or ingredient claims.",
  fridge: "This is a community fridge listing. Describe the visible contents and shelving.",
  foodbank: "This is a food bank listing. Describe the visible available items.",
  business: "This is an organisation listing. Describe what is visible about the organisation and its offer.",
  challenge: "This is a community challenge listing. Describe what is visible about the challenge.",
};

/** Builds the system prompt for a draft request. Unknown categories fall back to food. */
export function buildDraftSystemPrompt(postType: string): string {
  const guidance = CATEGORY_GUIDANCE[postType] ?? CATEGORY_GUIDANCE.food;
  return `${DRAFT_GUARDRAILS.join(" ")}\n\n${guidance}`;
}

export type InventedClaimCategory = "health" | "origin" | "freshness-condition";

export interface InventedClaim {
  match: string;
  category: InventedClaimCategory;
}

const HEALTH_PATTERNS: readonly RegExp[] = [
  /\b(?:vegan|vegetarian|plant[-\s]?based|gluten[-\s]?free|dairy[-\s]?free|lactose[-\s]?free|nut[-\s]?free|soy[-\s]?free|egg[-\s]?free|sugar[-\s]?free|fat[-\s]?free|low[-\s]?fat|organic|non[-\s]?gmo|gmo|keto|paleo|halal|kosher)\b/gi,
  /\b(?:allergens?|nutritious|healthy|health(?:y)?(?:[-\s]?benefits?)?|immune|immunity|protein|calories?|diabet(?:es|ic)|heart[-\s]?healthy|antioxidants?|superfood|medicin(?:e|al)|healing|therapeutic|vitamins?|minerals?|probiotics?|fibre|fiber)\b/gi,
  /\b(?:high|low|no|zero)\s+(?:in\s+)?(?:protein|vitamins?|fibre|fiber|sugar|sodium|fat|calories|carbs|sugars)\b/gi,
];

const ORIGIN_PATTERNS: readonly RegExp[] = [
  /\b(?:homemade|home[-\s]?made|homecooked|home[-\s]?cooked|handmade|hand[-\s]?made|store[-\s]?bought|shop[-\s]?bought|farm[-\s]?fresh|artisan(?:al)?|imported|free[-\s]?range|pasture[-\s]?raised|grass[-\s]?fed|wild[-\s]?caught|fair[-\s]?trade)\b/gi,
  /\b(?:made|produced|crafted|sourced|imported|grown|harvested|picked|brewed|baked)\s+(?:by|in|at|from)\s+(?:a|an|the|my|our|his|her|their|some)?\s*(?:local(?:ly)?\s+)?(?:farm|garden|kitchen|bakery|market|store|shop|orchard|patch|hive|home|country|region|estate)\b/gi,
  /\b(?:locally\s+(?:sourced|grown|made|produced|harvested)|local\s+(?:produce|food|goods|milk|eggs|bread|honey|harvest|farmers?))\b/gi,
  /\bfrom\s+(?:my|our|the|a)\s+(?:own\s+)?(?:garden|farm|kitchen|bakery|patch|orchard|hive)\b/gi,
];

const FRESHNESS_PATTERNS: readonly RegExp[] = [
  /\bfresh(?:ly)?\b/gi,
  /\bjust[-\s](?:baked|made|picked|harvested|cooked)\b/gi,
  /\bstill\s+warm\b/gi,
  /\bhot\s+from\s+(?:the|your)\s+(?:oven|pan|grill)\b/gi,
  /\bbarely\s+(?:used|touched|eaten|opened)\b/gi,
  /\b(?:like|as)\s+new\b/gi,
  /\bmint\s+condition\b/gi,
  /\bunopened\b/gi,
  /\bnever\s+(?:used|opened|eaten|cooked)\b/gi,
  /\bonly\s+used\s+(?:once|twice|a\s+few\s+times)\b/gi,
  /\brecently\s+(?:made|baked|cooked|picked|harvested)\b/gi,
];

/**
 * Claims the listing inputs themselves support. The key is the author-declared
 * post type; the values are the only health-lexicon tokens a draft for that
 * category may carry. Everything else in the lexicon is unverifiable from
 * photos and fails closed.
 */
export const ALLOWED_DRAFT_CLAIMS: Readonly<Record<string, readonly string[]>> = {
  vegan: ["vegan", "plant-based", "plant based"],
};

/** Scans generated draft text for claims the listing inputs cannot support. */
export function findInventedClaims(text: string, postType: string): InventedClaim[] {
  const allowed = new Set((ALLOWED_DRAFT_CLAIMS[postType] ?? []).map((token) => token.toLowerCase()));
  const claims: InventedClaim[] = [];
  const scan = (patterns: readonly RegExp[], category: InventedClaimCategory) => {
    for (const pattern of patterns) {
      for (const match of text.matchAll(pattern)) {
        if (allowed.has(match[0].toLowerCase())) continue;
        claims.push({ match: match[0], category });
      }
    }
  };
  scan(HEALTH_PATTERNS, "health");
  scan(ORIGIN_PATTERNS, "origin");
  scan(FRESHNESS_PATTERNS, "freshness-condition");
  return claims;
}
