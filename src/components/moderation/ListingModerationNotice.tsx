"use client";

import type { ListingModerationNotice } from "@/lib/data/moderation-notices";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { useTranslations } from "next-intl";

/**
 * The transparency notice for a restricted listing (t_9a2157dc).
 *
 * AI-Act Art. 50 + DSA Art. 17 alignment: when a listing was hidden or
 * removed by moderation, the affected member sees WHAT happened (the stored
 * statement bundle: reason, rule cited, evidence category), whether the
 * decision was AI-assisted (the ai_assisted flag — the disclosure line fires
 * only for the AI source), and the remedy path: a human-review appeal that
 * pre-fills the EXISTING /appeal flow (action type mapped from the enforcement
 * class, the moderation action id as the reference).
 *
 * The statement text itself passes through as stored (English today —
 * localizing STORED text is a recorded remainder; the fixed copy below is
 * localized in all 21 locales via the ModerationNotice namespace).
 */

const APPEAL_ACTION_BY_TYPE: Record<string, string> = {
  listing_hidden: "content_hidden",
  listing_removed: "content_removal",
};

export function ListingModerationNoticePanel({
  notice,
}: {
  notice: ListingModerationNotice;
}) {
  const t = useTranslations("ModerationNotice");
  const appealAction = APPEAL_ACTION_BY_TYPE[notice.action_type] ?? "other";

  return (
    <div
      role="note"
      aria-label={t("title")}
      className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs leading-relaxed"
    >
      <p className="font-semibold text-foreground">{t("title")}</p>
      {notice.ai_assisted && (
        <p className="mt-1 text-muted-foreground">{t("ai_disclosure")}</p>
      )}
      <p className="mt-1 text-muted-foreground">
        {t("statement_label")}: {notice.statement_of_reasons}
      </p>
      {notice.rule_cited && (
        <p className="mt-1 text-muted-foreground">
          {t("rule_label")}: {notice.rule_cited}
        </p>
      )}
      {notice.evidence_category && (
        <p className="mt-1 text-muted-foreground">
          {t("evidence_label")}: {notice.evidence_category}
        </p>
      )}
      <p className="mt-1 text-muted-foreground">{t("human_review_note")}</p>
      <Button asChild variant="outline" size="sm" className="mt-2">
        <Link
          href={`/appeal?action=${appealAction}&ref=${encodeURIComponent(notice.action_id)}`}
        >
          {t("appeal_cta")}
        </Link>
      </Button>
    </div>
  );
}
