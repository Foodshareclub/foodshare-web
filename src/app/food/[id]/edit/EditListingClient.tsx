"use client";

import type { InitialProductStateType } from "@/types/product.types";
import { getProductDetailUrl } from "@/utils/categoryMapping";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";

// Same lazy load as /my-posts: the publish/edit form is the heavy client
// chunk, and this route exists to mount it — not to render a second form.
const PublishListingModal = dynamic(() => import("@/components/modals/PublishListingModal"), {
  ssr: false,
});

interface EditListingClientProps {
  product: InitialProductStateType;
}

/**
 * Mounts the existing publish/edit flow in edit mode for a listing the
 * server page already authorised (owner or admin). The modal initialises
 * from `product`, so the form opens pre-filled with the current values;
 * closing it (or saving, via the modal's success path) returns to the
 * detail page.
 */
export function EditListingClient({ product }: EditListingClientProps) {
  const t = useTranslations();
  const router = useRouter();
  const detailHref = getProductDetailUrl(product.post_type, product.id);

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col items-start px-4 pt-24 pb-12">
      <h1 className="font-display text-2xl font-bold tracking-tight text-foreground">{t("edit_listing")}</h1>
      <p className="mt-2 text-sm text-muted-foreground">{product.post_name}</p>
      <PublishListingModal product={product} isOpen onClose={() => router.push(detailHref)} />
    </main>
  );
}
