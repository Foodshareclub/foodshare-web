import { AppealForm } from "@/components/appeals/AppealForm";
import { PageHeader } from "@/components/navigation/PageHeader";
import { generatePageMetadata } from "@/lib/metadata";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

export async function generateMetadata(): Promise<Metadata> {
  const [t, locale] = await Promise.all([
    getTranslations("Appeals"),
    getLocale(),
  ]);

  return generatePageMetadata({
    title: t("meta_title"),
    description: t("meta_description"),
    keywords: ["appeal", "moderation", "remedy", "safety"],
    path: "/appeal",
    locale,
  });
}

/**
 * Public appeal form — the remedy path for every enforcement action
 * (T&S playbook P1, gap G3; REPORTING_AND_APPEALS.md defines the flow).
 * Public by design: appellants whose account was closed must still be able
 * to appeal, so no session is required.
 */
export default async function AppealPage() {
  const t = await getTranslations("Appeals");

  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background">
      <PageHeader title={t("title")} />

      <div className="container mx-auto max-w-2xl py-8 px-4">
        <div className="bg-card rounded-2xl shadow-sm p-8 md:p-10">
          <AppealForm />
          <p className="mt-6 text-xs text-muted-foreground">
            {t("privacy_note")}
          </p>
        </div>
      </div>
    </div>
  );
}
