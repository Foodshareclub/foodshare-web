"use client";

import { useFormatter, useTranslations } from "next-intl";

/**
 * Use-by chip for listing cards (t_ca445aa1).
 *
 * Formats the stored date-only value (`YYYY-MM-DD`) in the active locale.
 * The parts are parsed into a local date on purpose: `new Date("2026-12-20")`
 * is UTC midnight and would render as the previous day in western timezones.
 */
export function UseByChip({ useBy }: { useBy: string }) {
  const t = useTranslations();
  const formatter = useFormatter();
  const parts = useBy.split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
  const [year, month, day] = parts;
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return null;
  const label = formatter.dateTime(date, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
  return (
    <span className="inline-flex shrink-0 items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
      {t("use_by_date", { date: label })}
    </span>
  );
}
