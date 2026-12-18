"use client";

/**
 * Onboarding checklist completion nudge (t_bdc0de17).
 *
 * Treatment-arm members see a dismissible three-step checklist on home:
 * profile name, location, first listing — the S2/S3/S5 stages the onboarding
 * funnel measurement (t_08666d7e) tracks. Opt-out persists via
 * setOnboardingNudgeOptOut; when every stage is complete the component fires
 * completeOnboardingAction once so profiles.onboarding_completed becomes the
 * measurable state-flag proxy for the web funnel.
 */

import { completeOnboardingAction } from "@/app/actions/profile";
import { setOnboardingNudgeOptOut } from "@/app/actions/onboarding-nudge";
import type { ChecklistState } from "@/lib/onboarding/checklist";
import { PATH } from "@/utils";
import { Check, X } from "lucide-react";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useEffect, useRef, useState, useTransition } from "react";

interface OnboardingChecklistNudgeProps {
  initialState: ChecklistState;
}

interface StepConfig {
  key: "profile" | "location" | "first_action";
  labelKey: string;
  ctaKey: string;
  href: string;
  done: (state: ChecklistState) => boolean;
}

const STEPS: StepConfig[] = [
  {
    key: "profile",
    labelKey: "step_profile",
    ctaKey: "cta_profile",
    href: PATH.personalInfoPage,
    done: (s) => s.profileComplete,
  },
  {
    key: "location",
    labelKey: "step_location",
    ctaKey: "cta_location",
    href: PATH.personalInfoPage,
    done: (s) => s.locationComplete,
  },
  {
    key: "first_action",
    labelKey: "step_first_action",
    ctaKey: "cta_first_action",
    href: "/new",
    done: (s) => s.firstActionComplete,
  },
];

export function OnboardingChecklistNudge({ initialState }: OnboardingChecklistNudgeProps) {
  const t = useTranslations("OnboardingChecklist");
  const [state, setState] = useState(initialState);
  const [dismissed, setDismissed] = useState(false);
  const [isPending, startTransition] = useTransition();
  const completionFiredRef = useRef(false);

  // Measurement write: when every stage is complete and the flag is not yet
  // set, mark onboarding complete once per mount (idempotent server-side).
  useEffect(() => {
    if (completionFiredRef.current) return;
    if (!state.allComplete || state.onboardingCompleted) return;
    completionFiredRef.current = true;
    void completeOnboardingAction().then((result) => {
      if (result.success) {
        setState((prev) => ({ ...prev, onboardingCompleted: true }));
        setDismissed(true);
      }
    });
  }, [state.allComplete, state.onboardingCompleted]);

  if (dismissed) return null;

  const handleOptOut = () => {
    startTransition(async () => {
      const result = await setOnboardingNudgeOptOut(true);
      if (result.success) {
        setState((prev) => ({ ...prev, optedOut: true }));
        setDismissed(true);
      }
    });
  };

  return (
    <aside
      aria-label={t("aria_label")}
      className="mx-auto w-full max-w-3xl rounded-2xl border border-emerald-200 bg-emerald-50 p-4 shadow-xs dark:border-emerald-900 dark:bg-emerald-950/40"
    >
      <div className="flex items-start justify-between gap-2">
        <h2 className="text-sm font-semibold text-emerald-900 dark:text-emerald-100">{t("title")}</h2>
        <button
          type="button"
          onClick={handleOptOut}
          disabled={isPending}
          aria-label={t("opt_out")}
          className="rounded-full p-1 text-emerald-700 hover:bg-emerald-100 dark:text-emerald-300 dark:hover:bg-emerald-900/50 cursor-pointer disabled:opacity-50"
        >
          <X className="size-4" aria-hidden="true" />
        </button>
      </div>
      <ul className="mt-2 space-y-1">
        {STEPS.map((step) => {
          const done = step.done(state);
          return (
            <li key={step.key}>
              <Link
                href={step.href}
                className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-emerald-100 dark:hover:bg-emerald-900/40"
              >
                <span
                  aria-hidden="true"
                  className={
                    done
                      ? "flex size-5 items-center justify-center rounded-full bg-emerald-600 text-white"
                      : "flex size-5 items-center justify-center rounded-full border border-emerald-400 text-transparent"
                  }
                >
                  <Check className="size-3" />
                </span>
                <span
                  className={
                    done
                      ? "text-emerald-700 line-through dark:text-emerald-300"
                      : "text-emerald-900 dark:text-emerald-100"
                  }
                >
                  {t(step.labelKey)}
                </span>
                {!done && (
                  <span className="ms-auto rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-medium text-white">
                    {t(step.ctaKey)}
                  </span>
                )}
              </Link>
            </li>
          );
        })}
      </ul>
      <p className="mt-1 px-2 text-xs text-emerald-700/80 dark:text-emerald-300/80">{t("opt_out_hint")}</p>
    </aside>
  );
}
