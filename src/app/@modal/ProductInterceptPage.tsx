import { getChallengeById, transformChallengeToProduct } from "@/lib/data/challenges";
import { getProductById } from "@/lib/data/products";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { InterceptingUserActions } from "./InterceptingUserActions";

interface PageProps {
  params: Promise<{ id: string }>;
}

/**
 * Which table the id refers to.
 *
 * This used to be decided by `searchParams.type === "challenge"`, but nothing
 * in the codebase ever set that parameter — a repo-wide search for `type=challenge`
 * returns zero results. So a soft navigation to `/challenge/42` took the
 * product branch, called `getProductById(42)` against `posts_with_location`, got
 * null, and 404'd. The kind is now passed explicitly by each intercept folder,
 * which knows its own route segment.
 */
export type InterceptKind = "product" | "challenge";

async function loadEntity(kind: InterceptKind, id: string) {
  // `id` may carry a slug suffix (`/product/123-tomatoes`); take the numeric head.
  const match = id.match(/^(\d+)/);
  const entityId = match ? Number.parseInt(match[1], 10) : Number.NaN;
  if (!Number.isFinite(entityId) || entityId <= 0) return null;

  if (kind === "challenge") {
    const challenge = await getChallengeById(entityId);
    return challenge ? transformChallengeToProduct(challenge) : null;
  }

  return getProductById(entityId);
}

/**
 * Shared Intercepted Product Detail - Server Component
 */
export default async function ProductInterceptPage({ params, kind = "product" }: PageProps & { kind?: InterceptKind }) {
  const { id } = await params;

  // No try/catch: a genuine data-layer failure should surface at the nearest
  // error boundary, not be converted into a 404. `notFound()` below is called
  // outside any try for the same reason — it used to be inside one, so the
  // catch intercepted its own NEXT_HTTP_ERROR_FALLBACK throw, re-threw it via a
  // digest-prefix check, and logged "Failed to fetch intercepted product
  // details" for every legitimate 404.
  const product = await loadEntity(kind, id);

  if (!product) {
    notFound();
  }

  return (
    <Suspense fallback={<ModalSkeleton />}>
      <InterceptingUserActions product={product} />
    </Suspense>
  );
}

async function ModalSkeleton() {
  const t = await getTranslations();
  return (
    <div
      role="status"
      aria-label={t("loading_details")}
      className="fixed inset-0 z-[1100] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm pointer-events-none"
    >
      <div className="w-full max-w-4xl overflow-hidden rounded-3xl border border-border/50 bg-background/90 p-6 shadow-2xl backdrop-blur-2xl">
        <div className="space-y-3">
          <div className="h-5 w-28 rounded-full bg-muted animate-pulse motion-reduce:animate-none" />
          <div className="h-8 w-2/3 rounded-xl bg-muted animate-pulse motion-reduce:animate-none" />
          <div className="h-4 w-1/2 rounded-lg bg-muted animate-pulse motion-reduce:animate-none" />
        </div>
        <div className="mt-5 h-[300px] w-full rounded-2xl bg-muted glass-shimmer" />
        <div className="mt-6 grid gap-8 lg:grid-cols-[minmax(0,1fr)_340px]">
          <div className="space-y-3">
            <div className="h-12 w-3/4 rounded-xl bg-muted animate-pulse motion-reduce:animate-none" />
            <div className="h-24 w-full rounded-xl bg-muted animate-pulse motion-reduce:animate-none" />
          </div>
          <div className="h-44 w-full rounded-xl bg-muted animate-pulse motion-reduce:animate-none" />
        </div>
      </div>
    </div>
  );
}
