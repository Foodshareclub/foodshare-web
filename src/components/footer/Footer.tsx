import { GlassCard } from "@/components/ui/glass-card";
import { OrganicShapes } from "@/components/ui/organic-shapes";
import { PATH } from "@/utils";
import { Heart, MessageSquarePlus } from "lucide-react";
import type { ReactNode } from "react";
import {
  FacebookSocialIcon,
  InstagramSocialIcon,
  LinkedInSocialIcon,
  TelegramSocialIcon,
  TwitterSocialIcon,
} from "./SocialIcons";

import LanguageSelector from "@/components/languageSelector/LanguageSelector";
import { CACHE_TAGS } from "@/lib/data/cache-keys";
import { getTranslations } from "next-intl/server";
import { cacheLife, cacheTag } from "next/cache";

type SocialButtonProps = {
  children: ReactNode;
  label: string;
  href: string;
  w?: number;
  h?: number;
  target?: string;
};

function SocialButton({
  children,
  label,
  href,
  w,
  h,
  target,
}: SocialButtonProps) {
  return (
    <a
      href={href}
      target={target || "_blank"}
      rel="noopener noreferrer"
      className="group inline-flex size-11 items-center justify-center rounded-full border border-border/50 bg-background/50 backdrop-blur-sm transition-all duration-300 motion-reduce:transition-none hover:scale-110 hover:border-primary/30 hover:bg-primary/5 hover:shadow-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      aria-label={label}
      style={{
        width: w ? `${w * 0.25}rem` : undefined,
        height: h ? `${h * 0.25}rem` : undefined,
      }}
    >
      <div className="transition-transform duration-300 group-hover:scale-110">
        {children}
      </div>
    </a>
  );
}

/**
 * The year the copyright is written for.
 *
 * A clock read is an unstable value and a prerender refuses one, so the
 * year is cached rather than read on every render. It changes once a
 * year, and the cache is refreshed every hour, so the only year anyone
 * can see the wrong one is an hour of 31 December.
 */
async function getCurrentYear(): Promise<number> {
  "use cache";
  cacheLife("year");
  cacheTag(CACHE_TAGS.YEAR);
  return new Date().getFullYear();
}

export default async function Footer() {
  const t = await getTranslations("Home");
  const currentYear = await getCurrentYear();

  return (
    <footer
      id="site-footer"
      className="relative mt-auto border-t border-border/50 bg-background/80 backdrop-blur-xl"
    >
      <OrganicShapes variant="subtle" />

      <div className="relative z-10 mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="flex flex-col items-center gap-8">
          <div className="flex flex-col items-center gap-6 text-center">
            <div className="flex items-center gap-2">
              <Heart className="size-5 text-primary fill-primary" />
              <span className="text-lg font-semibold text-foreground">
                FoodShare
              </span>
            </div>
            <p className="max-w-md text-sm text-muted-foreground leading-relaxed">
              {t("footer_tagline")}
            </p>
          </div>

          <GlassCard
            hover={false}
            intensity="subtle"
            className="w-full max-w-2xl p-6"
          >
            <div className="flex flex-col items-center gap-6">
              <div className="flex flex-wrap items-center justify-center gap-3">
                <SocialButton
                  label="Twitter"
                  href="https://twitter.com/foodshareclub"
                >
                  <TwitterSocialIcon className="size-5 text-muted-foreground transition-colors group-hover:text-foreground" />
                </SocialButton>
                <SocialButton
                  label="Facebook"
                  href="https://www.facebook.com/foodshareclub"
                >
                  <FacebookSocialIcon className="size-5 text-muted-foreground transition-colors group-hover:text-foreground" />
                </SocialButton>
                <SocialButton
                  label="Instagram"
                  href="https://www.instagram.com/foodshareclub/"
                >
                  <InstagramSocialIcon className="size-5 text-muted-foreground transition-colors group-hover:text-foreground" />
                </SocialButton>
                <SocialButton
                  label="LinkedIn"
                  href="https://www.linkedin.com/company/37215158"
                >
                  <LinkedInSocialIcon className="size-5 text-muted-foreground transition-colors group-hover:text-foreground" />
                </SocialButton>
                <SocialButton
                  label="Telegram"
                  href="https://t.me/foodshare_club"
                >
                  <TelegramSocialIcon className="size-5 text-muted-foreground transition-colors group-hover:text-foreground" />
                </SocialButton>
              </div>

              <div className="h-px w-full bg-border/50" />

              <div className="flex flex-wrap items-center justify-center gap-6 text-sm">
                <a
                  href={PATH.feedbackPage}
                  className="flex items-center gap-2 text-muted-foreground transition-colors duration-200 hover:text-foreground"
                >
                  <MessageSquarePlus className="size-4" aria-hidden="true" />
                  Feedback
                </a>
                <a
                  href={PATH.donationPage}
                  className="flex items-center gap-2 text-primary transition-colors duration-200 hover:text-primary/80"
                >
                  <Heart
                    className="size-4 fill-primary text-primary"
                    aria-hidden="true"
                  />
                  {t("footer_donate")}
                </a>
              </div>
            </div>
          </GlassCard>

          <div className="w-full pt-6 border-t border-border/40 flex flex-col md:flex-row items-center justify-between gap-4 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center justify-center md:justify-start gap-2">
              <span>{`© ${currentYear} Foodshare Club, Limited.`}</span>
              <span aria-hidden="true">{"·"}</span>
              <a
                href="/privacy"
                className="hover:underline hover:text-foreground transition-colors"
              >
                <span>{"Privacy"}</span>
              </a>
              <span aria-hidden="true">{"·"}</span>
              <a
                href="/terms"
                className="hover:underline hover:text-foreground transition-colors"
              >
                <span>{"Terms"}</span>
              </a>
              <span aria-hidden="true">{"·"}</span>
              <a
                href="/guidelines"
                className="hover:underline hover:text-foreground transition-colors"
              >
                <span>{"Community"}</span>
              </a>
              <span aria-hidden="true">{"·"}</span>
              <a
                href="/report"
                className="hover:underline hover:text-foreground transition-colors"
              >
                <span>{"Reporting"}</span>
              </a>
              <span aria-hidden="true">{"·"}</span>
              <a
                href="/appeal"
                className="hover:underline hover:text-foreground transition-colors"
              >
                <span>{"Appeals"}</span>
              </a>
              <span aria-hidden="true">{"·"}</span>
              <div className="flex items-center gap-1">
                <span>{t("footer_made_with")}</span>
                <Heart className="size-3 text-primary fill-primary" />
                <span>{t("footer_for_community")}</span>
              </div>
            </div>
            <div className="flex items-center gap-3">
              <LanguageSelector />
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
}
