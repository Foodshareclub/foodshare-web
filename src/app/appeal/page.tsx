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

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

// The enforcement classes the appeal form accepts — the same vocabulary the
// action schema validates. A query value outside this set is ignored, never
// trusted (the form field remains the rule).
const APPEAL_ACTIONS = new Set([
  "content_removal",
  "content_hidden",
  "suspension",
  "account_closure",
  "other",
]);

/**
 * Public appeal form — the remedy path for every enforcement action
 * (T&S playbook P1, gap G3; REPORTING_AND_APPEALS.md defines the flow).
 * Public by design: appellants whose account was closed must still be able
 * to appeal, so no session is required.
 *
 * Optional prefill (t_9a2157dc): the listing transparency notice links here
 * with `?action=<class>&ref=<moderation action id>` so the appeal arrives
 * pre-typed. The values only seed the form's initial state — the edge
 * endpoint's schema validation stays the rule.
 */
export default async function AppealPage({ searchParams }: PageProps) {
  const t = await getTranslations("Appeals");
  const params = await searchParams;

  const rawAction = typeof params.action === "string" ? params.action : "";
  const initialAction = APPEAL_ACTIONS.has(rawAction) ? rawAction : undefined;
  const rawRef = typeof params.ref === "string" ? params.ref : "";
  const initialReference = rawRef ? rawRef.slice(0, 200) : undefined;

  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background">
      <PageHeader title={t("title")} />

      <div className="container mx-auto max-w-2xl py-8 px-4">
        <div className="bg-card rounded-2xl shadow-sm p-8 md:p-10">
          <AppealForm
            initialAction={initialAction}
            initialReference={initialReference}
          />
          <p className="mt-6 text-xs text-muted-foreground">
            {t("privacy_note")}
          </p>
        </div>
      </div>
    </div>
  );
}
