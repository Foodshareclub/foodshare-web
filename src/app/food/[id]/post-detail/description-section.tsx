"use client";

import { SacramentoDonationCard } from "@/components/oneProduct/SacramentoDonationCard";
import type { InitialProductStateType } from "@/types/product.types";
import { useTranslations } from "next-intl";

interface DescriptionSectionProps {
  post: InitialProductStateType;
  descriptionText: string;
  isCommunitySite: boolean;
  section: string;
}

export function DescriptionSection({ post, descriptionText, isCommunitySite, section }: DescriptionSectionProps) {
  const t = useTranslations();

  return (
    <>
      <SacramentoDonationCard listing={post} />

      {descriptionText && (
        <section className={section} aria-labelledby="pd-about">
          <div className={isCommunitySite ? "rounded-2xl border border-primary/15 bg-primary/5 p-5 sm:p-6" : undefined}>
            <h2 id="pd-about" className="mb-3 font-display text-xl font-semibold">
              {t("description")}
            </h2>
            <p className="max-w-prose whitespace-pre-line text-base leading-relaxed text-foreground/90 [text-wrap:pretty] [overflow-wrap:anywhere]">
              {descriptionText}
            </p>
          </div>
        </section>
      )}
    </>
  );
}
