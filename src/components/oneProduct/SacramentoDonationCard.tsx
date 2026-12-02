import Image from "next/image";

import type { InitialProductStateType } from "@/types/product.types";

export function SacramentoDonationCard({ listing }: { listing: InitialProductStateType }) {
  if (
    listing.network_key !== "sacramento-pantry-notion" ||
    (listing.post_type !== "pantry" && listing.post_type !== "fridge")
  ) {
    return null;
  }

  return (
    <section className="flex flex-wrap items-center gap-5 rounded-2xl border border-primary/15 bg-primary/5 p-5">
      <Image
        src="/partners/sacramento-venmo.png"
        alt="Venmo QR code for @nincomp-co"
        width={144}
        height={144}
        className="shrink-0 rounded-lg bg-white"
      />
      <div className="min-w-[12rem] flex-1 space-y-2">
        <h2 className="font-semibold text-foreground">Support the grocery fund</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          Help Nincompoopery Collective stock Sacramento’s Little Free Pantries.
        </p>
        <a
          className="inline-flex min-h-11 items-center font-semibold text-primary underline underline-offset-4"
          href="https://venmo.com/u/nincomp-co"
        >
          Open @nincomp-co on Venmo
        </a>
      </div>
    </section>
  );
}
