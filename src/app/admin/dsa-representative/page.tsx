import { generateNoIndexMetadata } from "@/lib/metadata";
import { listRepresentatives } from "@/lib/data/dsa-representative";

export const metadata = generateNoIndexMetadata(
  "DSA Legal Representative",
  "Admin view of the Digital Services Act Article 13 legal-representative record.",
);

/**
 * Admin view of the DSA Art. 13 legal-representative record (t_69212efa).
 * Inherits the AdminLayout server-side isAdmin gate. Read-only: writes go
 * through the service-role edge function `api-v1-dsa-representative`
 * (admin-session checked), which enforces the singleton-active invariant,
 * evidence guards, and the append-only audit trail. No public form exists
 * and none is rendered here.
 */
export default async function DsaRepresentativeAdminPage() {
  const representatives = await listRepresentatives();
  const active = representatives.find((r) => r.status === "notified" || r.status === "published");

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-foreground">DSA Legal Representative</h1>
        <p className="text-sm text-muted-foreground mt-1">
          Article 13 record only. Appointments, DSC notifications, and publication happen through the
          admin-session-checked <code>api-v1-dsa-representative</code> function — there is no public registration form.
        </p>
      </div>

      {active ? (
        <p className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-3 text-sm text-foreground">
          Active record: {active.rep_name} ({active.member_state}) — status {active.status}, version {active.version}.
        </p>
      ) : (
        <p className="rounded-lg border border-muted-foreground/30 bg-muted/30 px-4 py-3 text-sm text-muted-foreground">
          No active legal representative. The /contact page shows no representative block.
        </p>
      )}

      <div className="overflow-x-auto rounded-2xl border border-border bg-card shadow-sm">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th className="px-4 py-3 font-medium">Representative</th>
              <th className="px-4 py-3 font-medium">Member State</th>
              <th className="px-4 py-3 font-medium">Status</th>
              <th className="px-4 py-3 font-medium">Version</th>
              <th className="px-4 py-3 font-medium">Created</th>
            </tr>
          </thead>
          <tbody>
            {representatives.map((r) => (
              <tr key={r.id} className="border-b border-border/60 last:border-0">
                <td className="px-4 py-3 text-foreground">{r.rep_name}</td>
                <td className="px-4 py-3 text-foreground">{r.member_state}</td>
                <td className="px-4 py-3 text-foreground">{r.status}</td>
                <td className="px-4 py-3 text-foreground">{r.version}</td>
                <td className="px-4 py-3 text-muted-foreground">{new Date(r.created_at).toISOString().slice(0, 10)}</td>
              </tr>
            ))}
            {representatives.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-6 text-center text-muted-foreground">
                  No records yet.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
