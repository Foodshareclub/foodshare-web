import { useTranslations } from "next-intl";
import Image from "next/image";

import type { InitialProductStateType } from "@/types/product.types";

export function SacramentoDonationCard({ listing }: { listing: InitialProductStateType }) {
  const t = useTranslations("donation_card");
  const card = listing.metadata?.donationCard;
  if (!card || typeof card !== "object" || (listing.post_type !== "pantry" && listing.post_type !== "fridge")) {
    return null;
  }
  const { title, description, handle, url, qrImageUrl } = card as Record<string, unknown>;
  if (
    typeof title !== "string" ||
    typeof description !== "string" ||
    typeof handle !== "string" ||
    typeof url !== "string" ||
    typeof qrImageUrl !== "string" ||
    !/^@[A-Za-z0-9_-]+$/.test(handle) ||
    url !== `https://venmo.com/u/${handle.slice(1)}` ||
    !/^https:\/\/api\.foodshare\.club\/storage\/v1\/object\/public\/assets\/partners\/[A-Za-z0-9_-]+\.png$/.test(
      qrImageUrl,
    )
  ) {
    return null;
  }

  return (
    <section className="flex flex-wrap items-center gap-5 rounded-2xl border border-primary/15 bg-primary/5 p-5">
      <Image
        src={qrImageUrl}
        alt={t("qr_alt", { handle })}
        unoptimized
        width={144}
        height={144}
        className="shrink-0 rounded-lg bg-white"
      />
      <div className="min-w-[12rem] flex-1 space-y-2">
        <h2 className="font-semibold text-foreground">{title}</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">{description}</p>
        <a
          className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4"
          href={url}
        >
          {t("open_venmo", { handle })}
        </a>
      </div>
    </section>
  );
}
