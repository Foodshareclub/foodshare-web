import { ProductDetailSkeleton } from "@/components/skeletons";

/**
 * Route-level streaming fallback for standalone listing detail pages.
 * NavbarWrapper is mounted by RootLayout, so `withNavbar` stays false.
 */
export default function Loading() {
  return <ProductDetailSkeleton withNavbar={false} />;
}
