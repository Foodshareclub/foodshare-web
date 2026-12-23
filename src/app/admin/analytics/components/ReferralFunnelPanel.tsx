"use client";

/**
 * Referral growth funnel (card t_ad9d7d80).
 *
 * share → landing → signup funnel per week / ref code / channel, surfaced
 * in the existing admin analytics area. Data comes from the admin client
 * (service role) via fetchReferralFunnel — owner-read RLS cannot aggregate
 * across users. Counts are double-count-safe: landings dedupe to distinct
 * users per week, signups count referral_attributions rows (invitee_id
 * UNIQUE — one row per invitee is structural).
 */

import { useEffect, useState } from "react";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { fetchReferralFunnel } from "@/app/actions/analytics-data";
import { ChartCard, EmptyState } from "@/app/admin/analytics/components/ChartCard";
import { GlassPanel } from "@/components/ui/glass";
import type { ReferralFunnel } from "@/lib/data/analytics";

const CHART_COLORS = {
  shares: "#FF2D55",
  landings: "#00A699",
  signups: "#FC642D",
};

function pct(numerator: number, denominator: number): string {
  if (denominator <= 0) return "—";
  return `${Math.round((numerator / denominator) * 100)}%`;
}

function TotalChip({ label, value, sub }: { label: string; value: number; sub?: string }) {
  return (
    <div className="rounded-lg border bg-card/60 px-4 py-3">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">{label}</p>
      <p className="text-2xl font-semibold tabular-nums">{value.toLocaleString()}</p>
      {sub && <p className="text-xs text-muted-foreground">{sub}</p>}
    </div>
  );
}

export function ReferralFunnelPanel() {
  const [funnel, setFunnel] = useState<ReferralFunnel | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const result = await fetchReferralFunnel(90);
        if (!cancelled && result.success && result.data) setFunnel(result.data);
      } catch (err) {
        console.error("Failed to load referral funnel", err);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  if (loading) {
    return (
      <ChartCard title="Referral Funnel" subtitle="Loading…">
        <div className="h-[300px] animate-pulse rounded-lg bg-muted/20" />
      </ChartCard>
    );
  }

  if (!funnel || (funnel.totals.shares === 0 && funnel.totals.landings === 0 && funnel.totals.signups === 0)) {
    return (
      <ChartCard title="Referral Funnel" subtitle={`Last ${funnel?.windowDays ?? 90} days`}>
        <EmptyState message="No referral activity in this window yet — share events start flowing once the share instrumentation is live." />
      </ChartCard>
    );
  }

  const { totals } = funnel;
  const weekData = funnel.weeks.map((w) => ({
    week: w.week.slice(5), // MM-DD axis label
    Shares: w.shares,
    Landings: w.landings,
    Signups: w.signups,
  }));

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <TotalChip label="Shares" value={totals.shares} sub="share_initiated events" />
        <TotalChip
          label="Landings"
          value={totals.landings}
          sub={`${pct(totals.landings, totals.shares)} of shares (distinct users)`}
        />
        <TotalChip
          label="Signups"
          value={totals.signups}
          sub={`${pct(totals.signups, totals.landings)} of landings (unique invitees)`}
        />
        <TotalChip label="Codes minted" value={totals.codesMinted} sub={`last ${funnel.windowDays} days`} />
      </div>

      <ChartCard
        title="Referral Funnel"
        subtitle={`Share → landing → signup by week — last ${funnel.windowDays} days`}
        minHeight="360px"
      >
        <div className="h-[300px]">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={weekData}>
              <CartesianGrid strokeDasharray="3 3" className="stroke-muted" vertical={false} />
              <XAxis dataKey="week" tick={{ fontSize: 12 }} />
              <YAxis allowDecimals={false} tick={{ fontSize: 12 }} />
              <Tooltip />
              <Legend />
              <Bar dataKey="Shares" fill={CHART_COLORS.shares} radius={[4, 4, 0, 0]} />
              <Bar dataKey="Landings" fill={CHART_COLORS.landings} radius={[4, 4, 0, 0]} />
              <Bar dataKey="Signups" fill={CHART_COLORS.signups} radius={[4, 4, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      </ChartCard>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <ChartCard title="Top ref codes" subtitle="By signups, then landings" minHeight="280px">
          {funnel.codes.length === 0 ? (
            <EmptyState message="No ref-code activity yet." />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b text-start text-muted-foreground">
                    <th className="py-2 pe-4 font-medium">Code</th>
                    <th className="py-2 pe-4 font-medium tabular-nums">Shares</th>
                    <th className="py-2 pe-4 font-medium tabular-nums">Landings</th>
                    <th className="py-2 font-medium tabular-nums">Signups</th>
                  </tr>
                </thead>
                <tbody>
                  {funnel.codes.slice(0, 10).map((row) => (
                    <tr key={row.code} className="border-b last:border-0">
                      <td className="py-2 pe-4 font-mono text-xs">{row.code}</td>
                      <td className="py-2 pe-4 tabular-nums">{row.shares}</td>
                      <td className="py-2 pe-4 tabular-nums">{row.landings}</td>
                      <td className="py-2 tabular-nums">{row.signups}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ChartCard>

        <ChartCard title="Share channels" subtitle="Initiated vs completed" minHeight="280px">
          {funnel.channels.length === 0 ? (
            <EmptyState message="No share channel activity yet." />
          ) : (
            <ul className="space-y-2">
              {funnel.channels.map((row) => (
                <li
                  key={row.channel}
                  className="flex items-center justify-between rounded-lg border bg-card/60 px-4 py-2 text-sm"
                >
                  <span className="capitalize">{row.channel}</span>
                  <span className="text-muted-foreground tabular-nums">
                    {row.initiated} initiated · {row.completed} completed
                  </span>
                </li>
              ))}
            </ul>
          )}
        </ChartCard>
      </div>

      <GlassPanel className="px-4 py-3">
        <p className="text-xs text-muted-foreground">
          Landings dedupe to distinct users per week; signups count unique invitees from referral attributions (one per
          invitee, structural). Warehouse export stays aggregate-only per the t_f970a9f9 ruling — this panel is the
          in-estate row-level view.
        </p>
      </GlassPanel>
    </div>
  );
}
