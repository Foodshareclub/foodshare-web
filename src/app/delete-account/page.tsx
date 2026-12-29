import Link from "next/link";
import { redirect } from "next/navigation";
import { apiDelete } from "@/lib/api/client";
import { generateNoIndexMetadata } from "@/lib/metadata";
import { createClient } from "@/lib/supabase/server";

export const metadata = generateNoIndexMetadata(
  "Delete your account",
  "Request permanent deletion of your FoodShare account.",
);

const signInPath = "/auth/login?from=%2Fdelete-account";

async function deleteAccount(formData: FormData) {
  "use server";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect(signInPath);
  if (formData.get("confirm") !== "yes") redirect("/delete-account?status=confirm");

  const result = await apiDelete("api-v1-profile", { action: "account" });
  if (!result.success) redirect("/delete-account?status=failed");

  await supabase.auth.signOut({ scope: "local" });
  redirect("/delete-account?status=submitted");
}

const DELETE_COPY = {
  heading: "Delete your FoodShare account",
  lead: "Deleting your account is permanent. You will lose access to your account and profile.",
  privacyPrefix: "Read our",
  privacyLink: "Privacy Policy",
  privacySuffix: "for information about data retention.",
  submitted: "We signed you out. If you still have access to your account, contact FoodShare through Help.",
  failed: "FoodShare could not confirm deletion. Try again or contact us through Help.",
  confirm: "Confirm that you want to delete your account.",
  checkboxLabel: "I want to permanently delete my FoodShare account.",
  submitButton: "Delete my account",
  signInLink: "Sign in to request account deletion",
  helpLink: "FoodShare Help",
} as const;

export default async function DeleteAccountPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const supabase = await createClient();
  const [
    { status },
    {
      data: { user },
    },
  ] = await Promise.all([searchParams, supabase.auth.getUser()]);

  return (
    <div className="mx-auto max-w-xl space-y-5 px-5 py-12">
      <h1 className="text-3xl font-semibold">{DELETE_COPY.heading}</h1>
      <p>{DELETE_COPY.lead}</p>
      <p>
        {`${DELETE_COPY.privacyPrefix} `}
        <Link className="underline" href="/privacy">
          {DELETE_COPY.privacyLink}
        </Link>
        {` ${DELETE_COPY.privacySuffix}`}
      </p>
      {status === "submitted" && <p>{DELETE_COPY.submitted}</p>}
      {status === "failed" && <p role="alert">{DELETE_COPY.failed}</p>}
      {status === "confirm" && <p role="alert">{DELETE_COPY.confirm}</p>}
      {user ? (
        <form action={deleteAccount} className="space-y-4">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="confirm" value="yes" required />
            <span>{DELETE_COPY.checkboxLabel}</span>
          </label>
          <button type="submit" className="rounded-md border border-destructive px-4 py-2 text-destructive">
            {DELETE_COPY.submitButton}
          </button>
        </form>
      ) : (
        <Link className="underline" href={signInPath}>
          {DELETE_COPY.signInLink}
        </Link>
      )}
      <p>
        <Link className="underline" href="/help">
          {DELETE_COPY.helpLink}
        </Link>
      </p>
    </div>
  );
}
