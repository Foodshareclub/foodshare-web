import { getUser } from "@/app/actions/auth";
import { generateNoIndexMetadata } from "@/lib/metadata";
import { redirect } from "next/navigation";
import { AppearanceClient } from "./AppearanceClient";

export const metadata = generateNoIndexMetadata("Appearance", "Customize theme and display settings");

export default async function AppearancePage() {
  const user = await getUser();
  if (!user) {
    redirect("/auth/login?from=/settings/appearance");
  }

  return <AppearanceClient />;
}
