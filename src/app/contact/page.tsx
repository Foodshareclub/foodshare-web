import { PageHeader } from "@/components/navigation/PageHeader";
import { CONTACT_EMAIL, CONTACT_MAILTO } from "@/lib/contact";
import { getPublishedRepresentative } from "@/lib/data/dsa-representative";
import { generatePageMetadata } from "@/lib/metadata";
import type { Metadata } from "next";
import { getLocale, getTranslations } from "next-intl/server";
import Link from "next/link";
import { Suspense } from "react";

export async function generateMetadata(): Promise<Metadata> {
  const [t, locale] = await Promise.all([getTranslations("Contact"), getLocale()]);

  return generatePageMetadata({
    title: t("meta_title"),
    description: t("meta_description"),
    keywords: ["contact", "point of contact", "authorities", "regulators", "support"],
    path: "/contact",
    locale,
  });
}

/**
 * The single public point of contact (t_ee39c631).
 *
 * One page, one electronic channel, for users and authorities alike — the
 * shape the Digital Services Act asks of intermediary services (points of
 * contact for recipients and for Member States' authorities) and the shape
 * the footer's legal links already set. Static by design: the structured
 * paths (report, appeal, feedback) carry the writes, so this surface adds no
 * form, no PII intake and no new abuse surface. The legal name lives in the
 * component, not the catalog — the same way the footer prints it.
 */
export default async function ContactPage() {
  const t = await getTranslations("Contact");

  return (
    <div className="min-h-screen bg-muted/30 dark:bg-background">
      <PageHeader title={t("title")} />

      <div className="container mx-auto max-w-4xl py-8 px-4">
        <div className="bg-card rounded-2xl shadow-sm p-8 md:p-12">
          <p className="text-muted-foreground text-sm mb-6">{t("last_updated")}</p>

          <p className="text-foreground/80 mb-8 leading-relaxed">{t("intro")}</p>

          <section className="mb-8">
            <p className="text-xs uppercase tracking-wide text-muted-foreground mb-2">{t("channel_label")}</p>
            <a
              href={CONTACT_MAILTO}
              className="text-lg font-medium text-primary underline underline-offset-4 break-all"
            >
              {CONTACT_EMAIL}
            </a>
            <p className="text-sm text-muted-foreground mt-2">{t("response_time")}</p>
          </section>

          <section className="mb-8">
            <h2 className="text-xl font-semibold text-foreground mb-3">{t("users_title")}</h2>
            <p className="text-foreground/80 mb-3">{t("users_body")}</p>
            <ul className="list-disc list-inside text-foreground/80 space-y-2 ms-4">
              <li>
                <Link href="/report" className="text-primary underline underline-offset-4">
                  {t("report_link")}
                </Link>
              </li>
              <li>
                <Link href="/appeal" className="text-primary underline underline-offset-4">
                  {t("appeal_link")}
                </Link>
              </li>
              <li>
                <Link href="/feedback" className="text-primary underline underline-offset-4">
                  {t("feedback_link")}
                </Link>
              </li>
            </ul>
          </section>

          <section className="mb-8">
            <h2 className="text-xl font-semibold text-foreground mb-3">{t("authorities_title")}</h2>
            <p className="text-foreground/80 leading-relaxed">{t("authorities_body")}</p>
          </section>

          <Suspense fallback={null}>
            <RepresentativeSection />
          </Suspense>

          <p className="text-sm text-muted-foreground mb-6">{t("no_data_collected")}</p>

          <p className="text-sm text-muted-foreground">FoodShare Club Ltd · UK company number 14023669</p>
        </div>
      </div>
    </div>
  );
}

/**
 * Conditional DSA Art. 13 representative block. Kept behind its own
 * Suspense boundary: the read is uncached service-role data, so it must
 * not block the static shell's prerender. Fail-closed — the data layer
 * returns null on any error, and no published row renders nothing.
 */
async function RepresentativeSection() {
  const representative = await getPublishedRepresentative();
  if (!representative) return null;

  return (
    <section className="mb-8" aria-label="Legal representative">
      <h2 className="text-xl font-semibold text-foreground mb-3">Legal representative</h2>
      <dl className="space-y-2 text-foreground/80">
        <div>
          <dt className="text-sm text-muted-foreground">Name</dt>
          <dd>{representative.rep_name}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Postal address</dt>
          <dd>{representative.postal_address}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Email</dt>
          <dd>
            <a href={`mailto:${representative.email}`} className="text-primary underline underline-offset-4 break-all">
              {representative.email}
            </a>
          </dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Telephone</dt>
          <dd>{representative.phone}</dd>
        </div>
        <div>
          <dt className="text-sm text-muted-foreground">Member State</dt>
          <dd>{representative.member_state}</dd>
        </div>
      </dl>
    </section>
  );
}
