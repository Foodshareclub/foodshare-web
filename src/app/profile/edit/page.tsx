import { generateNoIndexMetadata } from "@/lib/metadata";
import { redirect } from "next/navigation";

export const metadata = generateNoIndexMetadata("Personal Info", "Update your personal information");

/**
 * Legacy `/profile/edit` route redirects to `/settings/personal-info`.
 */
export default function ProfileEditRedirectPage() {
  redirect("/settings/personal-info");
}
