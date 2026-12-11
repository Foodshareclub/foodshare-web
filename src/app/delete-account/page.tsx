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
  if (formData.get("confirm") !== "yes")
    redirect("/delete-account?status=confirm");

  const result = await apiDelete("api-v1-profile", { action: "account" });
  if (!result.success) redirect("/delete-account?status=failed");

  await supabase.auth.signOut({ scope: "local" });
  redirect("/delete-account?status=submitted");
}

export default async function DeleteAccountPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string }>;
}) {
  const supabase = await createClient();
  const [
    { status },
    {
      data: { user },
    },
  ] = await Promise.all([searchParams, supabase.auth.getUser()]);

  return (
    <main className="mx-auto max-w-xl space-y-4 px-5 py-12">
      <h1 className="text-3xl font-semibold">Delete your FoodShare account</h1>
      <p>
        Deleting your account is permanent. You will lose access to your account
        and profile.
      </p>
      <p>
        Read our{" "}
        <Link className="underline" href="/privacy">
          Privacy Policy
        </Link>{" "}
        for information about data retention.
      </p>
      {status === "submitted" && (
        <p>
          We signed you out. If you still have access to your account, contact
          FoodShare through Help.
        </p>
      )}
      {status === "failed" && (
        <p role="alert">
          FoodShare could not confirm deletion. Try again or contact us through
          Help.
        </p>
      )}
      {status === "confirm" && (
        <p role="alert">Confirm that you want to delete your account.</p>
      )}
      {user ? (
        <form action={deleteAccount} className="space-y-4">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="confirm" value="yes" required />I want
            to permanently delete my FoodShare account.
          </label>
          <button
            type="submit"
            className="rounded-md border border-destructive px-4 py-2 text-destructive"
          >
            Delete my account
          </button>
        </form>
      ) : (
        <Link className="underline" href={signInPath}>
          Sign in to request account deletion
        </Link>
      )}
      <p>
        <Link className="underline" href="/help">
          FoodShare Help
        </Link>
      </p>
    </main>
  );
}
