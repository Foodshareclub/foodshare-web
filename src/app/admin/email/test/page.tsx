import { generateNoIndexMetadata } from "@/lib/metadata";
import { AdminEmailTestClient } from "./AdminEmailTestClient";

export const metadata = generateNoIndexMetadata(
  "Email Provider Diagnostics",
  "Test FoodShare email delivery providers",
);

const PAGE_COPY = {
  heading: "Email Provider Diagnostics",
  subtitle: "Dispatch a controlled test email to verify provider routing, quotas, and circuit-breaker state.",
} as const;

export default function AdminEmailTestPage() {
  return (
    <div className="space-y-6 py-2">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-foreground">{PAGE_COPY.heading}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{PAGE_COPY.subtitle}</p>
      </div>

      <AdminEmailTestClient />
    </div>
  );
}
