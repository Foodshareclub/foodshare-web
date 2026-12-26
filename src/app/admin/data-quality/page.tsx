/**
 * Admin Data Quality Page (t_fcf78b66)
 *
 * Dashboard surface over the post-write integrity ledger (t_10fad8c6):
 * per-rule-kind violation counts and the recent-violations table, served by
 * the api-v1-admin `data-checks` route. Read-only — the endpoint performs no
 * writes and no remediation. noindex and the admin session gate are inherited
 * from src/app/admin/layout.tsx.
 *
 * Structure follows the reports page: static shell + Suspense'd async content
 * (Cache Components renders the data hole at request time).
 */

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { getDataChecksAPI, type DataCheckViolation, type DataChecksResponse } from "@/lib/api/admin-data-checks";
import { io } from "next/cache";
import { Suspense } from "react";

const RULE_KINDS = ["null_rate", "unique_key", "fk_integrity"] as const;

const KIND_VARIANT: Record<string, "secondary" | "destructive"> = {
  null_rate: "secondary",
  unique_key: "secondary",
  fk_integrity: "destructive",
};

function formatTimestamp(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

function CountsCard({ data }: { data: DataChecksResponse }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Violations by rule kind</CardTitle>
      </CardHeader>
      <CardContent>
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th className="py-2 pr-4 font-medium">Rule kind</th>
              <th className="py-2 pr-4 font-medium">Last 24h</th>
              <th className="py-2 font-medium">Last 7d</th>
            </tr>
          </thead>
          <tbody>
            {RULE_KINDS.map((kind) => (
              <tr key={kind} className="border-b last:border-0">
                <td className="py-2 pr-4">
                  <Badge variant={KIND_VARIANT[kind] ?? "secondary"}>{kind}</Badge>
                </td>
                <td className="py-2 pr-4 tabular-nums">{data.counts.last24h[kind]}</td>
                <td className="py-2 tabular-nums">{data.counts.last7d[kind]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  );
}

function RecentCard({ rows }: { rows: DataCheckViolation[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Recent violations</CardTitle>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No violations recorded.</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th className="py-2 pr-4 font-medium">Detected</th>
                <th className="py-2 pr-4 font-medium">Rule kind</th>
                <th className="py-2 pr-4 font-medium">Table</th>
                <th className="py-2 pr-4 font-medium">Row</th>
                <th className="py-2 pr-4 font-medium">Write path</th>
                <th className="py-2 font-medium">Alerted</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b last:border-0">
                  <td className="py-2 pr-4 whitespace-nowrap">{formatTimestamp(row.detected_at)}</td>
                  <td className="py-2 pr-4">
                    <Badge variant={KIND_VARIANT[row.rule_kind] ?? "secondary"}>{row.rule_kind}</Badge>
                  </td>
                  <td className="py-2 pr-4">{row.table_name}</td>
                  <td className="py-2 pr-4 max-w-48 truncate" title={row.row_id}>
                    {row.row_id}
                  </td>
                  <td className="py-2 pr-4">{row.write_path ?? "—"}</td>
                  <td className="py-2">{row.alerted_at ? formatTimestamp(row.alerted_at) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </CardContent>
    </Card>
  );
}

export async function DataQualityContent() {
  // Cache Components: render this hole at request time (the API client reads
  // the current time for trace context, which prerender would otherwise block).
  await io();
  const result = await getDataChecksAPI();

  if (!result.success) {
    return (
      <Card>
        <CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">Unable to load integrity data: {result.error.message}</p>
        </CardContent>
      </Card>
    );
  }

  const data = result.data;
  const sweepSummary = `${data.sweep.totalRecorded} violation${data.sweep.totalRecorded === 1 ? "" : "s"} recorded`;

  return (
    <div className="space-y-6">
      <p className="text-muted-foreground">
        Post-write integrity ledger — {sweepSummary}
        {data.sweep.lastViolationAt ? `, last ${formatTimestamp(data.sweep.lastViolationAt)}` : ", none yet"}.
      </p>
      <CountsCard data={data} />
      <RecentCard rows={data.recent} />
    </div>
  );
}

function DataQualitySkeleton() {
  return (
    <div className="space-y-6">
      <Skeleton className="h-4 w-2/3 rounded" />
      <Skeleton className="h-48 rounded-lg" />
      <Skeleton className="h-64 rounded-lg" />
    </div>
  );
}

export default async function AdminDataQualityPage() {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-foreground">Data quality</h1>
        <p className="text-muted-foreground mt-1">
          Post-write integrity checks — violations by rule kind and recent activity
        </p>
      </div>

      <Suspense fallback={<DataQualitySkeleton />}>
        <DataQualityContent />
      </Suspense>
    </div>
  );
}
