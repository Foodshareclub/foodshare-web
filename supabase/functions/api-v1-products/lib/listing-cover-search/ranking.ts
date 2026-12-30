/** Candidate scoring and AI-match validation for cover search. */

import type { CoverInput } from "../listing-cover.ts";
import type { ReferenceCandidate } from "./types.ts";
import { cleanTokens } from "./text.ts";

export function scoreCandidate(candidate: ReferenceCandidate, input: CoverInput): number {
  const forbidden =
    /\b(?:sign|logo|truck|vehicle|township|advertisement|branded|banner|museum|sculptur\w*|paintings?|illustrations?|miniatures?|dioramas?|replicas?|toys?|portrait|monument|building)\b/i;
  const candidateText = `${candidate.title} ${candidate.caption}`.toLowerCase();
  if (forbidden.test(candidateText)) {
    return -50;
  }

  let score = 0;
  const titleTokens = cleanTokens(input.title);
  const descTokens = cleanTokens(input.description ?? "");

  const cleanCandTitle = candidate.title.replace(/^file:/i, "").toLowerCase();
  const cleanCandCaption = candidate.caption.toLowerCase();

  for (const token of titleTokens) {
    if (cleanCandTitle.includes(token)) score += 6;
    if (cleanCandCaption.includes(token)) score += 3;
  }

  for (const token of descTokens) {
    if (cleanCandTitle.includes(token)) score += 4;
    if (cleanCandCaption.includes(token)) score += 2;
  }

  return score;
}

export function matchedCandidate(
  candidates: ReferenceCandidate[],
  value: unknown,
): { candidate: ReferenceCandidate; confidence: number } | null {
  if (!value || typeof value !== "object") return null;
  const item = value as { pageId?: unknown; confidence?: unknown };
  if (
    !Number.isSafeInteger(item.pageId) || typeof item.confidence !== "number" ||
    !Number.isFinite(item.confidence) || item.confidence < 0.8 ||
    item.confidence > 1
  ) return null;
  const candidate = candidates.find((c) => c.pageId === item.pageId);
  return candidate ? { candidate, confidence: item.confidence } : null;
}
