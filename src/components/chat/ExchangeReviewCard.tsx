"use client";

/**
 * ExchangeReviewCard — blind-reveal exchange review UI (t_b20bf230)
 *
 * Shown after a food exchange is completed. One review per side per room:
 *
 * - prompt   (complete, you haven't submitted, not revealed): star input +
 *             optional feedback, submit through the server action.
 * - waiting  (your row exists, not revealed): "submitted — waiting for the
 *             other side". The counterpart's review stays blind until they
 *             submit too (or the 72h window expires) — enforced by the edge
 *             function's RLS, never by client-side filtering.
 * - revealed (both sides in): both reviews, author-labeled.
 *
 * Duplicate submit (409 CONFLICT) refetches state so the already-reviewed
 * surface wins. No notification fires on submit — a ping would leak the
 * existence of a blind review (backend contract, submit-review.ts).
 *
 * All user-facing copy is localized (Chat namespace; star a11y reuses the
 * existing root rate_* keys). The completion gate itself lives in the
 * container (EXCHANGE_COMPLETION_MARKER); this card renders nothing until
 * the server confirms `complete`.
 */

import { Star } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";

import { getExchangeReviewState, submitExchangeReview } from "@/app/actions/chat";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { ExchangeReview } from "@/lib/api/reviews";
import { cn } from "@/lib/utils";

const STAR_COUNT = 5;
const FEEDBACK_MAX = 500;

type ReviewPhase = "loading" | "hidden" | "prompt" | "waiting" | "revealed";

interface ExchangeReviewCardProps {
  roomId: string;
  userId: string;
  otherParticipantFirstName?: string;
  /** True once the exchange is complete (in-session completion or the completion marker in the thread). */
  visible: boolean;
}

/** Read-only star row; the numeric aria-label keeps it language-neutral. */
function StarDisplay({ rating }: { rating: number }) {
  return (
    <span className="flex items-center gap-0.5" role="img" aria-label={`${rating} / ${STAR_COUNT}`}>
      {Array.from({ length: STAR_COUNT }, (_, i) => (
        <Star
          key={i}
          aria-hidden="true"
          className={cn("h-4 w-4", i < rating ? "fill-yellow-400 text-yellow-400" : "text-muted-foreground")}
        />
      ))}
    </span>
  );
}

export function ExchangeReviewCard({ roomId, userId, otherParticipantFirstName, visible }: ExchangeReviewCardProps) {
  const t = useTranslations("Chat");
  const tRoot = useTranslations();

  const [phase, setPhase] = useState<ReviewPhase>("loading");
  const [items, setItems] = useState<ExchangeReview[]>([]);
  const [rating, setRating] = useState(0);
  const [feedback, setFeedback] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState(false);

  const load = useCallback(async () => {
    const result = await getExchangeReviewState(roomId);
    if (result.success === false) {
      setPhase("hidden");
      return;
    }
    const { complete, items: rows, revealed } = result.data;
    setItems(rows);
    if (!complete) {
      setPhase("hidden");
    } else if (revealed) {
      setPhase("revealed");
    } else {
      setPhase(rows.some((row) => row.reviewerId === userId) ? "waiting" : "prompt");
    }
  }, [roomId, userId]);

  useEffect(() => {
    if (visible) {
      void load();
    }
  }, [visible, load]);

  const handleSubmit = async () => {
    if (rating < 1 || submitting) return;
    setSubmitting(true);
    setError(false);
    const result = await submitExchangeReview({
      roomId,
      rating,
      feedback: feedback.trim() || undefined,
    });
    setSubmitting(false);
    // Success and CONFLICT (already reviewed) both land in the
    // already-submitted state after a refetch; other errors keep the form up
    // with an inline note.
    await load();
    if (result.success === false && result.error.code !== "CONFLICT") {
      setError(true);
    }
  };

  if (!visible || phase === "loading" || phase === "hidden") {
    return null;
  }

  const renderReview = (review: ExchangeReview) => {
    const isMine = review.reviewerId === userId;
    const authorLabel = isMine ? t("exchangeReviewYou") : otherParticipantFirstName;
    return (
      <div key={review.id} className="rounded-md border bg-background/60 p-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">{authorLabel}</span>
          <StarDisplay rating={review.rating} />
        </div>
        {review.feedback ? <p className="mt-1 text-sm text-muted-foreground">{review.feedback}</p> : null}
      </div>
    );
  };

  if (phase === "revealed") {
    return (
      <section
        aria-label={t("exchangeReviewRevealed")}
        className="mx-4 mt-3 space-y-2 rounded-lg border bg-muted/20 p-3"
      >
        <h3 className="text-sm font-semibold">{t("exchangeReviewRevealed")}</h3>
        <div className="space-y-2">{items.map(renderReview)}</div>
      </section>
    );
  }

  if (phase === "waiting") {
    const mine = items.find((row) => row.reviewerId === userId);
    return (
      <section
        aria-label={t("exchangeReviewWaiting")}
        className="mx-4 mt-3 space-y-2 rounded-lg border bg-muted/20 p-3"
      >
        {mine ? (
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium">{t("exchangeReviewYou")}</span>
            <StarDisplay rating={mine.rating} />
          </div>
        ) : null}
        <p className="text-sm text-muted-foreground">{t("exchangeReviewWaiting")}</p>
      </section>
    );
  }

  // prompt: complete, you haven't submitted, not revealed
  return (
    <section aria-label={t("exchangeReviewTitle")} className="mx-4 mt-3 space-y-3 rounded-lg border bg-muted/20 p-3">
      <div className="space-y-1">
        <h3 className="text-sm font-semibold">{t("exchangeReviewTitle")}</h3>
        <p className="text-xs text-muted-foreground">{t("exchangeReviewBlindHint")}</p>
      </div>

      <fieldset className="space-y-1">
        <legend className="text-sm font-medium">{tRoot("rate_your_experience")}</legend>
        <div className="flex items-center gap-1">
          {Array.from({ length: STAR_COUNT }, (_, i) => {
            const value = i + 1;
            return (
              <button
                key={value}
                type="button"
                onClick={() => setRating(value)}
                aria-label={tRoot("rate_count_of_total_stars", { count: value, total: STAR_COUNT })}
                aria-pressed={rating >= value}
                className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Star
                  aria-hidden="true"
                  className={cn(
                    "h-6 w-6",
                    value <= rating ? "fill-yellow-400 text-yellow-400" : "text-muted-foreground",
                  )}
                />
              </button>
            );
          })}
        </div>
      </fieldset>

      <div className="space-y-1">
        <label htmlFor={`exchange-review-feedback-${roomId}`} className="text-sm font-medium">
          {t("exchangeReviewFeedback")}
        </label>
        <Textarea
          id={`exchange-review-feedback-${roomId}`}
          value={feedback}
          onChange={(e) => setFeedback(e.target.value)}
          placeholder={t("exchangeReviewFeedbackPlaceholder")}
          maxLength={FEEDBACK_MAX}
          rows={3}
        />
      </div>

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {t("exchangeReviewSubmitError")}
        </p>
      ) : null}

      <Button type="button" onClick={handleSubmit} disabled={rating < 1 || submitting} className="w-full sm:w-auto">
        {submitting ? t("exchangeReviewSubmitting") : t("exchangeReviewSubmit")}
      </Button>
    </section>
  );
}
