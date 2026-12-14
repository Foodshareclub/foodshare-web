import { PageHeader } from "@/components/navigation/PageHeader";
import { generatePageMetadata } from "@/lib/metadata";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";

export async function generateMetadata(): Promise<Metadata> {
  const [t, locale] = await Promise.all([getTranslations("Community"), getLocale()]);

  return generatePageMetadata({
    title: t("meta_title"),
    description: t("meta_description"),
    keywords: ["community guidelines", "rules", "moderation", "safety"],
    path: "/guidelines",
    locale,
  });
}

/** @see src/app/privacy/page.tsx — the number is a reading aid, not copy. */
function SectionHeading({ n, children }: { n: number; children: React.ReactNode }) {
  return (
    <h2 className="text-xl font-semibold text-foreground mb-4">
      <span className="text-muted-foreground">{n}.</span> {children}
    </h2>
  );
}

export default async function CommunityPage() {
  const t = await getTranslations("Community");

  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background">
      <PageHeader title={t("title")} />

      <div className="container mx-auto max-w-4xl py-8 px-4">
        <div className="bg-card rounded-2xl shadow-sm p-8 md:p-12">
          <div className="prose prose-gray dark:prose-invert max-w-none">
            <p className="text-muted-foreground mb-6">{t("lastUpdated")}</p>

            <section className="mb-8">
              <SectionHeading n={1}>{t("s1_title")}</SectionHeading>
              <p className="text-foreground/80">{t("s1_body")}</p>
            </section>

            <section className="mb-8">
              <SectionHeading n={2}>{t("s2_title")}</SectionHeading>
              <p className="text-foreground/80 mb-4">{t("s2_intro")}</p>
              <ul className="list-disc list-inside text-foreground/80 space-y-2 ms-4">
                <li>{t("s2_accurate")}</li>
                <li>{t("s2_unique")}</li>
                <li>{t("s2_availability")}</li>
                <li>{t("s2_no_sale")}</li>
                <li>{t("s2_safety")}</li>
              </ul>
            </section>

            <section className="mb-8">
              <SectionHeading n={3}>{t("s3_title")}</SectionHeading>
              <p className="text-foreground/80 mb-4">{t("s3_intro")}</p>
              <ul className="list-disc list-inside text-foreground/80 space-y-2 ms-4">
                <li>{t("s3_real")}</li>
                <li>{t("s3_cite")}</li>
                <li>{t("s3_fundraising")}</li>
              </ul>
            </section>

            <section className="mb-8">
              <SectionHeading n={4}>{t("s4_title")}</SectionHeading>
              <p className="text-foreground/80 mb-4">{t("s4_intro")}</p>
              <ul className="list-disc list-inside text-foreground/80 space-y-2 ms-4">
                <li>{t("s4_commit")}</li>
                <li>{t("s4_no_exploitation")}</li>
                <li>{t("s4_public")}</li>
              </ul>
            </section>

            <section className="mb-8">
              <SectionHeading n={5}>{t("s5_title")}</SectionHeading>
              <p className="text-foreground/80 mb-4">{t("s5_intro")}</p>
              <ul className="list-disc list-inside text-foreground/80 space-y-2 ms-4">
                <li>{t("s5_harassment")}</li>
                <li>{t("s5_private")}</li>
                <li>{t("s5_contact")}</li>
                <li>{t("s5_spam")}</li>
                <li>{t("s5_minors")}</li>
              </ul>
            </section>

            <section className="mb-8">
              <SectionHeading n={6}>{t("s6_title")}</SectionHeading>
              <p className="text-foreground/80">{t("s6_body")}</p>
            </section>

            <section>
              <SectionHeading n={7}>{t("s7_title")}</SectionHeading>
              <p className="text-foreground/80">{t("s7_body")}</p>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
}
