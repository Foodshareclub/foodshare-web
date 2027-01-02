import { checkUserIsAdmin, getUser } from "@/app/actions/auth";
import { getProductById, getUserProducts } from "@/lib/data/products";
import { parseListingId } from "@/lib/listings/detail-route";
import { generateNoIndexMetadata } from "@/lib/metadata";
import { getProductDetailUrl } from "@/utils/categoryMapping";
import { notFound, redirect } from "next/navigation";
import { EditListingClient } from "./EditListingClient";

export const metadata = generateNoIndexMetadata("Edit Listing", "Update your listing details");

interface PageProps {
  params: Promise<{ id: string }>;
}

/**
 * Edit surface for `/food/[id]` — the target of the detail page's
 * "Edit Listing" action (`PostDetailContent.handleEditPost`).
 *
 * Gate mirrors the detail page exactly: owner or admin only
 * (`canEdit = isOwner || isAdmin`). Unauthenticated visitors are sent to
 * login with a return path; signed-in non-owners/non-admins are sent back
 * to the detail page, which never renders the Edit control for them.
 */
export default async function EditListingPage({ params }: PageProps) {
  const { id: idParam } = await params;
  const productId = parseListingId(idParam);
  if (productId === null || Number.isNaN(productId) || productId <= 0) notFound();

  const user = await getUser();
  if (!user) {
    redirect(`/auth/login?from=/food/${productId}/edit`);
  }

  const [product, isAdmin] = await Promise.all([
    getProductById(productId).catch(() => null),
    checkUserIsAdmin().catch(() => false),
  ]);

  // `getProductById` only returns active listings (posts_with_location).
  // An owner deactivating their own listing must still be able to edit it
  // back, so fall back to the owner-scoped read used by /my-posts.
  const ownListing =
    product ?? (await getUserProducts(user.id).catch(() => [])).find((post) => post.id === productId) ?? null;
  if (!ownListing) notFound();

  const isOwner = user.id === ownListing.profile_id;
  if (!isOwner && !isAdmin) {
    redirect(getProductDetailUrl(ownListing.post_type, ownListing.id));
  }

  return <EditListingClient product={ownListing} />;
}
