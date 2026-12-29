import { LISTING_CONTAINER } from "@/components/productCard/listing-layout";
import { cn } from "@/lib/utils";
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

function SocialButton({ children, label, href, w, h, target }: SocialButtonProps) {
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
      <div className="transition-transform duration-300 group-hover:scale-110">{children}</div>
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
    <footer id="site-footer" className="relative mt-auto border-t border-border/60 bg-background">
      <div className={cn(LISTING_CONTAINER, "py-8 lg:py-10")}>
        <div className="flex flex-col gap-6 pb-6 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-2">
            <div className="flex items-center gap-2">
              <Heart className="size-5 fill-primary text-primary" aria-hidden="true" />
              <span className="text-base font-semibold tracking-tight text-foreground">{"FoodShare"}</span>
            </div>
            <p className="max-w-md text-sm leading-relaxed text-muted-foreground">{t("footer_tagline")}</p>
          </div>

          <div className="flex flex-col items-start gap-4 sm:items-end">
            <div className="flex flex-wrap items-center gap-2.5">
              <SocialButton label="Twitter" href="https://twitter.com/foodshareclub">
                <TwitterSocialIcon className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
              </SocialButton>
              <SocialButton label="Facebook" href="https://www.facebook.com/foodshareclub">
                <FacebookSocialIcon className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
              </SocialButton>
              <SocialButton label="Instagram" href="https://www.instagram.com/foodshareclub/">
                <InstagramSocialIcon className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
              </SocialButton>
              <SocialButton label="LinkedIn" href="https://www.linkedin.com/company/37215158">
                <LinkedInSocialIcon className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
              </SocialButton>
              <SocialButton label="Telegram" href="https://t.me/foodshare_club">
                <TelegramSocialIcon className="size-4 text-muted-foreground transition-colors group-hover:text-foreground" />
              </SocialButton>
            </div>

            <div className="flex flex-wrap items-center gap-5 text-sm">
              <a
                href={PATH.feedbackPage}
                className="inline-flex min-h-9 items-center gap-1.5 text-muted-foreground transition-colors hover:text-foreground"
              >
                <MessageSquarePlus className="size-4" aria-hidden="true" />
                <span>{"Feedback"}</span>
              </a>
              <a
                href={PATH.donationPage}
                className="inline-flex min-h-9 items-center gap-1.5 font-medium text-primary transition-colors hover:text-primary/80"
              >
                <Heart className="size-4 fill-primary text-primary" aria-hidden="true" />
                {t("footer_donate")}
              </a>
            </div>
          </div>
        </div>

        <div className="flex flex-col items-start justify-between gap-4 border-t border-border/60 pt-6 text-xs text-muted-foreground md:flex-row md:items-center">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>{`© ${currentYear} Foodshare Club, Limited.`}</span>
            <span aria-hidden="true">{"·"}</span>
            <a href="/privacy" className="hover:underline hover:text-foreground transition-colors">
              <span>{"Privacy"}</span>
            </a>
            <span aria-hidden="true">{"·"}</span>
            <a href="/terms" className="hover:underline hover:text-foreground transition-colors">
              <span>{"Terms"}</span>
            </a>
            <span aria-hidden="true">{"·"}</span>
            <a href="/guidelines" className="hover:underline hover:text-foreground transition-colors">
              <span>{"Community"}</span>
            </a>
            <span aria-hidden="true">{"·"}</span>
            <a href="/report" className="hover:underline hover:text-foreground transition-colors">
              <span>{"Reporting"}</span>
            </a>
            <span aria-hidden="true">{"·"}</span>
            <a href="/appeal" className="hover:underline hover:text-foreground transition-colors">
              <span>{"Appeals"}</span>
            </a>
            <span aria-hidden="true">{"·"}</span>
            <a href="/contact" className="hover:underline hover:text-foreground transition-colors">
              <span>{"Contact"}</span>
            </a>
            <span aria-hidden="true">{"·"}</span>
            <a
              href="https://status.foodshare.club"
              target="_blank"
              rel="noopener noreferrer"
              className="hover:underline hover:text-foreground transition-colors"
            >
              <span>{"Status"}</span>
            </a>
            <span aria-hidden="true">{"·"}</span>
            <div className="flex items-center gap-1">
              <span>{t("footer_made_with")}</span>
              <Heart className="size-3 text-primary fill-primary" aria-hidden="true" />
              <span>{t("footer_for_community")}</span>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <LanguageSelector />
          </div>
        </div>
      </div>
    </footer>
  );
}
