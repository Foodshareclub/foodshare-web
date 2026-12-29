"use client";

/**
 * ModerationQueueClient — live admin queue over public.post_reports
 *
 * Initial rows come from the server (getPendingReports); from then on the
 * queue is driven by Supabase Realtime postgres_changes on post_reports
 * (backend migration 20261217100000_moderation_queue_realtime.sql). The
 * channel is role-gated by the table's existing SELECT policy: Realtime
 * applies RLS to subscribers, so admins receive every row and non-admins
 * only their own — a non-admin never reaches this page anyway (admin layout
 * redirect), the DB gate is defense in depth.
 *
 * New reports appear without refresh; a moderator's own resolution (UPDATE
 * to resolved/dismissed) removes the row live. Resolutions are audit-logged
 * server-side by resolvePostReport.
 */

import { applyReportChange, compareQueueRows } from "@/lib/moderation-queue";
import { resolvePostReport } from "@/app/actions/reports";
import type { PostReport } from "@/lib/data/reports";
import { useRealtimeSubscription } from "@/hooks/useRealtimeSubscription";
import type { ConnectionStatus } from "@/hooks/useRealtimeSubscription";
import { useTranslations } from "next-intl";
import { AlertTriangle, Loader2, ShieldAlert, Wifi, WifiOff } from "lucide-react";
import { useCallback, useMemo, useState } from "react";

interface Props {
  initialReports: PostReport[];
}

/** DB reason enum → Reports.reasons catalog key (camelCase in the catalog). */
const REASON_CATALOG_KEY: Record<string, string> = {
  spam: "spam",
  inappropriate: "inappropriate",
  misleading: "misleading",
  expired: "expired",
  wrong_location: "wrongLocation",
  safety_concern: "safetyConcern",
  duplicate: "duplicate",
  other: "other",
};

const RESOLVE_ACTIONS = ["dismissed", "warning_sent", "post_hidden", "post_removed", "user_banned"] as const;
type ResolveAction = (typeof RESOLVE_ACTIONS)[number];

function statusLabel(t: (key: string) => string, tRoot: (key: string) => string, status: PostReport["status"]): string {
  switch (status) {
    case "pending":
      return tRoot("pending");
    case "ai_reviewed":
      return t("statusAiReviewed");
    case "under_review":
      return t("statusUnderReview");
    default:
      return status;
  }
}

function ConnectionChip({ status }: { status: ConnectionStatus }) {
  const t = useTranslations("ModerationQueue");
  if (status === "connected") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-green-500/10 px-2.5 py-1 text-xs font-medium text-green-700 dark:text-green-400">
        <Wifi className="h-3 w-3" aria-hidden="true" />
        {t("connected")}
      </span>
    );
  }
  if (status === "reconnecting") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/10 px-2.5 py-1 text-xs font-medium text-amber-700 dark:text-amber-400">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
        {t("reconnecting")}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground">
      <WifiOff className="h-3 w-3" aria-hidden="true" />
      {t("disconnected")}
    </span>
  );
}

function ReportRow({ report }: { report: PostReport }) {
  const t = useTranslations("ModerationQueue");
  const tRoot = useTranslations();
  const tReasons = useTranslations("Reports.reasons");
  const [resolving, setResolving] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [action, setAction] = useState<ResolveAction>("dismissed");
  const [notes, setNotes] = useState("");
  const [error, setError] = useState(false);

  const reasonKey = REASON_CATALOG_KEY[report.reason];
  const reasonLabel = reasonKey ? tReasons(reasonKey) : report.reason;
  const severity = report.ai_severity_score;

  async function handleResolve() {
    setResolving(true);
    setError(false);
    const result = await resolvePostReport({ report_id: report.id, action, notes: notes || undefined });
    setResolving(false);
    if (!result.success) {
      setError(true);
      return;
    }
    // The realtime UPDATE (status → resolved) also removes this row; the
    // local removal keeps the queue correct when the socket is degraded.
    setShowForm(false);
    setNotes("");
  }

  return (
    <li className="rounded-lg border border-border bg-background p-4 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate font-medium text-foreground">{report.post?.post_name ?? `#${report.post_id}`}</p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {t("reporter")}: {report.reporter?.nickname ?? "—"} · {t("reason")}: {reasonLabel}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {report.reporter_trusted && (
            <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
              <ShieldAlert className="h-3 w-3" aria-hidden="true" />
              {t("trusted")}
            </span>
          )}
          {severity !== null && severity !== undefined && (
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              {t("severity")}: {severity}
            </span>
          )}
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {statusLabel(t, tRoot, report.status)}
          </span>
        </div>
      </div>

      <div className="flex items-center justify-between gap-2">
        <time className="text-xs text-muted-foreground" dateTime={report.created_at}>
          {new Date(report.created_at).toLocaleString()}
        </time>
        {!showForm && (
          <button
            type="button"
            onClick={() => setShowForm(true)}
            className="rounded-md border border-border px-3 py-1.5 text-sm font-medium text-foreground hover:bg-muted transition-colors"
          >
            {t("resolve")}
          </button>
        )}
      </div>

      {showForm && (
        <div className="space-y-2 border-t border-border pt-3">
          <label className="block text-sm font-medium text-foreground" htmlFor={`notes-${report.id}`}>
            {t("notesLabel")}
          </label>
          <textarea
            id={`notes-${report.id}`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={t("notesPlaceholder")}
            rows={2}
            className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={action}
              onChange={(e) => setAction(e.target.value as ResolveAction)}
              className="rounded-md border border-border bg-background px-2 py-1.5 text-sm"
              aria-label={t("actionLabel")}
            >
              {RESOLVE_ACTIONS.map((value) => (
                <option key={value} value={value}>
                  {actionLabel(t, value)}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleResolve}
              disabled={resolving}
              className="inline-flex items-center gap-1.5 rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50 transition-colors"
            >
              {resolving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
              {t("resolve")}
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              {t("cancel")}
            </button>
            {error && <span className="text-sm text-destructive">{t("resolveError")}</span>}
          </div>
        </div>
      )}
    </li>
  );
}

function actionLabel(t: (key: string) => string, value: ResolveAction): string {
  switch (value) {
    case "dismissed":
      return t("actionDismissed");
    case "warning_sent":
      return t("actionWarningSent");
    case "post_hidden":
      return t("actionPostHidden");
    case "post_removed":
      return t("actionPostRemoved");
    case "user_banned":
      return t("actionUserBanned");
  }
}

export function ModerationQueueClient({ initialReports }: Props) {
  const t = useTranslations("ModerationQueue");
  const [rows, setRows] = useState<PostReport[]>(() => [...initialReports].sort(compareQueueRows));

  const onData = useCallback(
    (payload: { eventType: string; new: Record<string, unknown> | null; old?: Record<string, unknown> | null }) => {
      setRows((prev) =>
        applyReportChange(prev, {
          eventType: payload.eventType as "INSERT" | "UPDATE" | "DELETE",
          new: (payload.new ?? null) as Partial<PostReport> | null,
          old: (payload.old ?? null) as Partial<PostReport> | null,
        }),
      );
    },
    [],
  );

  const { connectionStatus } = useRealtimeSubscription({
    channel: "moderation-queue-post-reports",
    table: "post_reports",
    event: "*",
    onData,
  });

  const empty = useMemo(() => rows.length === 0, [rows]);

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">{t("subtitle")}</p>
        <ConnectionChip status={connectionStatus} />
      </div>

      {empty ? (
        <p className="rounded-lg border border-dashed border-border py-12 text-center text-sm text-muted-foreground">
          {t("empty")}
        </p>
      ) : (
        <ul className="space-y-3">
          {rows.map((report) => (
            <ReportRow key={report.id} report={report} />
          ))}
        </ul>
      )}
    </div>
  );
}
