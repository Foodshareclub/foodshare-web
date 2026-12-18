import { ProductGridSkeleton } from "@/components/skeletons";

export default function Loading() {
  return <ProductGridSkeleton count={10} showNavbar={false} />;
}
