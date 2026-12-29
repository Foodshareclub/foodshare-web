import { PageHeader } from "@/components/navigation/PageHeader";
import { getAllGuideSlugs, getGuide } from "@/lib/guides";
import { generateArticleJsonLd, safeJsonLdStringify } from "@/lib/jsonld";
import { generatePageMetadata } from "@/lib/metadata";
import Link from "next/link";
import { notFound } from "next/navigation";
import { FoodSafetyGuide } from "./components/food-safety";
import { SafeSharingGuide } from "./components/safe-sharing";
import { SharingGuidelinesGuide } from "./components/sharing-guidelines";
import { WhatCanIShareGuide } from "./components/what-can-i-share";
import { ExpiryDatesGuide } from "./components/expiry-dates";
import { BorrowGuide } from "./components/borrow";
import { CookiePolicyGuide } from "./components/cookie-policy";

interface Params {
  slug: string;
}

export async function generateStaticParams() {
  return getAllGuideSlugs().map((slug) => ({ slug }));
}

export async function generateMetadata({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const g = getGuide(slug);
  if (!g) return {};
  return generatePageMetadata({
    title: g.title,
    description: g.description,
    keywords: g.keywords,
    path: `/guides/${slug}`,
  });
}

function GuideContent({ slug }: { slug: string }) {
  switch (slug) {
    case "food-safety":
      return <FoodSafetyGuide />;
    case "safe-sharing":
      return <SafeSharingGuide />;
    case "sharing-guidelines":
      return <SharingGuidelinesGuide />;
    case "what-can-i-share":
      return <WhatCanIShareGuide />;
    case "expiry-dates":
      return <ExpiryDatesGuide />;
    case "borrow":
      return <BorrowGuide />;
    case "cookie-policy":
      return <CookiePolicyGuide />;
    default:
      return null;
  }
}

export default async function GuidePage({ params }: { params: Promise<Params> }) {
  const { slug } = await params;
  const guide = getGuide(slug);
  if (!guide) notFound();

  const jsonLd = generateArticleJsonLd({
    title: guide.title,
    description: guide.description,
    datePublished: "2026-09-03",
    dateModified: guide.updatedAt,
    authorName: "FoodShare",
    url: `https://foodshare.club/guides/${slug}`,
  });

  return (
    <>
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: JSON-LD needs a raw script tag; safeJsonLdStringify escapes angle brackets and ampersands so a script-tag breakout is impossible
        dangerouslySetInnerHTML={{ __html: safeJsonLdStringify(jsonLd) }}
      />
      <div className="min-h-screen bg-muted/30 dark:bg-background">
        <PageHeader title={guide.title} headingAs="p" />
        <div className="container mx-auto max-w-4xl py-8 px-4">
          <div className="bg-card rounded-2xl shadow-sm p-8 md:p-12">
            <div className="prose prose-gray dark:prose-invert max-w-none">
              <p className="text-sm text-muted-foreground mb-2">
                <Link href="/guides" className="hover:underline">
                  Guides
                </Link>{" "}
                › {guide.category}
              </p>
              <h1 className="text-2xl font-bold mb-2">{guide.title}</h1>
              <p className="text-muted-foreground mb-8">{guide.description}</p>
              <GuideContent slug={slug} />
              <div className="mt-10 pt-6 border-t flex justify-between text-sm">
                <Link href="/guides" className="text-primary hover:underline">
                  ← All guides
                </Link>
                <Link href="/help" className="text-primary hover:underline">
                  Help Center →
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}
