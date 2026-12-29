import Link from "next/link";
import { redirect } from "next/navigation";
import { apiGet, apiPost } from "@/lib/api/client";
import { generateNoIndexMetadata } from "@/lib/metadata";
import { createClient } from "@/lib/supabase/server";

export const metadata = generateNoIndexMetadata(
  "Your data (DSAR)",
  "Request a copy of the personal data FoodShare holds about you.",
);

const signInPath = "/auth/login?from=%2Fdsar";

interface DsarRequest {
  id: string;
  status: string;
  channel: string;
  received_at: string;
  due_at: string;
  completed_at: string | null;
  daysRemaining: number;
}

interface DsarListResponse {
  requests: DsarRequest[];
}

interface DsarExportResponse {
  export: {
    payload: unknown;
    payload_md5: string;
    created_at: string;
  };
}

async function submitDsar(formData: FormData) {
  "use server";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(signInPath);

  const notes = String(formData.get("notes") ?? "").trim();
  const result = await apiPost("api-v1-privacy", notes ? { notes } : {});
  if (!result.success) redirect("/dsar?status=failed");
  redirect("/dsar?status=submitted");
}

const DSAR_COPY = {
  heading: "Your personal data",
  lead: "You can request a copy of the personal data FoodShare holds about you — your profile, listings, messages, reviews, notifications and activity. The export is generated automatically once your identity is confirmed, and you have up to 30 days by law (GDPR Art. 15).",
  identityNote:
    "You are signed in, so your identity is confirmed by this session. Requests made by email are verified against the email address on your account before any data is released.",
  notesLabel: "Anything we should include or explain? (optional)",
  notesPlaceholder: "Optional notes for the team handling your request",
  submitButton: "Request my data",
  existingHeading: "Your requests",
  noRequests: "No requests yet.",
  statusLabels: {
    pending: "Awaiting identity confirmation",
    identity_verified: "Confirmed — export queued",
    processing: "Export being generated",
    completed: "Completed",
    rejected: "Rejected",
    failed: "Failed — the team has been notified",
  } as Record<string, string>,
  daysRemaining: (n: number) => (n <= 0 ? "due now" : `${n} day${n === 1 ? "" : "s"} left in the 30-day window`),
  viewExport: "View your latest export",
  exportHeading: "Your data export",
  exportNote:
    "This is the machine-readable copy of your personal data (JSON). Your browser can save it; the fingerprint below identifies the exact bytes FoodShare generated.",
  exportNotReady: "no export is ready yet.",
  exportFingerprint: "Export fingerprint (MD5)",
  receivedOn: (d: string) => `Received ${d}`,
  backToRequests: "Back to your requests",
  submitted:
    "Your request is registered. The export is generated automatically — you will be able to download it from this page, and we will notify you when it is ready.",
  failed: "FoodShare could not submit your request. Try again or contact us through Help.",
  privacyPrefix: "Read our",
  privacyLink: "Privacy Policy",
  privacySuffix: "for information about data retention.",
  signInLink: "Sign in to request your data",
  helpLink: "FoodShare Help",
} as const;

export default async function DsarPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; view?: string }>;
}) {
  const supabase = await createClient();
  const [
    { status, view },
    {
      data: { user },
    },
  ] = await Promise.all([searchParams, supabase.auth.getUser()]);

  let requests: DsarRequest[] = [];
  let exportData: DsarExportResponse | null = null;
  if (user) {
    if (view === "export") {
      const result = await apiGet<DsarExportResponse>("api-v1-privacy", {
        action: "export",
      });
      exportData = result.success ? (result.data as DsarExportResponse) : null;
    } else {
      const result = await apiGet<DsarListResponse>("api-v1-privacy");
      requests = result.success ? ((result.data as DsarListResponse).requests ?? []) : [];
    }
  }

  const completed = requests.some((r) => r.status === "completed");

  return (
    <div className="mx-auto max-w-xl space-y-5 px-5 py-12">
      <h1 className="text-3xl font-semibold">{DSAR_COPY.heading}</h1>
      <p>{DSAR_COPY.lead}</p>
      <p>
        {`${DSAR_COPY.privacyPrefix} `}
        <Link className="underline" href="/privacy">
          {DSAR_COPY.privacyLink}
        </Link>
        {` ${DSAR_COPY.privacySuffix}`}
      </p>

      {!user ? (
        <Link className="underline" href={signInPath}>
          {DSAR_COPY.signInLink}
        </Link>
      ) : view === "export" ? (
        <div className="space-y-4">
          <h2 className="text-xl font-semibold">{DSAR_COPY.exportHeading}</h2>
          {exportData ? (
            <>
              <p>{DSAR_COPY.exportNote}</p>
              <p className="text-sm">
                {DSAR_COPY.exportFingerprint}: <code className="break-all">{exportData.export.payload_md5}</code>
              </p>
              <pre className="max-h-96 overflow-auto rounded-md border p-3 text-xs">
                {JSON.stringify(exportData.export.payload, null, 2)}
              </pre>
            </>
          ) : (
            <p role="alert">
              {DSAR_COPY.exportNote} — {DSAR_COPY.exportNotReady}
            </p>
          )}
          <Link className="underline" href="/dsar">
            {DSAR_COPY.backToRequests}
          </Link>
        </div>
      ) : (
        <div className="space-y-5">
          {status === "submitted" && <p>{DSAR_COPY.submitted}</p>}
          {status === "failed" && <p role="alert">{DSAR_COPY.failed}</p>}

          {requests.length > 0 && (
            <div className="space-y-2">
              <h2 className="text-xl font-semibold">{DSAR_COPY.existingHeading}</h2>
              {requests.map((r) => (
                <div key={r.id} className="rounded-md border p-3 text-sm">
                  <p className="font-medium">{DSAR_COPY.statusLabels[r.status] ?? r.status}</p>
                  <p>
                    {DSAR_COPY.receivedOn(new Date(r.received_at).toLocaleDateString())} —{" "}
                    {DSAR_COPY.daysRemaining(r.daysRemaining)}
                  </p>
                </div>
              ))}
              {completed && (
                <Link className="underline" href="/dsar?view=export">
                  {DSAR_COPY.viewExport}
                </Link>
              )}
            </div>
          )}

          <form action={submitDsar} className="space-y-4">
            <p className="text-sm">{DSAR_COPY.identityNote}</p>
            <label className="block space-y-1">
              <span className="text-sm">{DSAR_COPY.notesLabel}</span>
              <textarea
                name="notes"
                rows={3}
                maxLength={2000}
                placeholder={DSAR_COPY.notesPlaceholder}
                className="w-full rounded-md border p-2 text-sm"
              />
            </label>
            <button type="submit" className="rounded-md border px-4 py-2">
              {DSAR_COPY.submitButton}
            </button>
          </form>
        </div>
      )}

      <p>
        <Link className="underline" href="/help">
          {DSAR_COPY.helpLink}
        </Link>
      </p>
    </div>
  );
}
