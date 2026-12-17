import { ModerationQueueClient } from "@/app/admin/moderation/ModerationQueueClient";
import { Skeleton } from "@/components/ui/skeleton";
import { getPendingReports } from "@/lib/data/reports";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";

/**
 * Admin moderation queue — live report review.
 *
 * Access is gated by the admin layout (server-side redirect for non-admins);
 * the realtime channel underneath is additionally role-gated by the
 * post_reports SELECT policy at the database (backend migration
 * 20261217100000_moderation_queue_realtime.sql).
 */

async function ModerationContent() {
  const reports = await getPendingReports();
  return <ModerationQueueClient initialReports={reports} />;
}

const QUEUE_SKELETON_KEYS = ["a", "b", "c", "d", "e"] as const;

function QueueSkeleton() {
  return (
    <div className="space-y-3">
      {QUEUE_SKELETON_KEYS.map((k) => (
        <Skeleton key={k} className="h-28 rounded-lg" />
      ))}
    </div>
  );
}

export default async function AdminModerationPage() {
  const t = await getTranslations("ModerationQueue");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">{t("title")}</h1>
      </div>

      <Suspense fallback={<QueueSkeleton />}>
        <ModerationContent />
      </Suspense>
    </div>
  );
}
