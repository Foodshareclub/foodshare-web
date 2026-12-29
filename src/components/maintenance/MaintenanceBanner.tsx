"use client";

import { cn } from "@/lib/utils";
import type { TimerHandle } from "@/types/timer.types";
import { Wrench } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";

interface HealthStatus {
  status: "healthy" | "degraded" | "maintenance";
  database: boolean;
  message?: string;
  retryAfter?: number;
}

const INITIAL_POLL_INTERVAL = 300000; // 5 minutes (was 60s) - only check occasionally
const MAX_POLL_INTERVAL = 600000; // 10 minutes max
const CONSECUTIVE_FAILURES_THRESHOLD = 3; // Only show banner after 3 consecutive failures
const INITIAL_DELAY_MS = 2000;

interface MaintenanceBannerProps {
  /** Delay before the first health check; tests inject a short value. */
  initialDelayMs?: number;
  /** Poll interval baseline; tests inject a short value. */
  initialPollIntervalMs?: number;
}

export function MaintenanceBanner({
  initialDelayMs = INITIAL_DELAY_MS,
  initialPollIntervalMs = INITIAL_POLL_INTERVAL,
}: MaintenanceBannerProps = {}): React.ReactElement | null {
  const t = useTranslations();
  const [status, setStatus] = useState<HealthStatus | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [pollInterval, setPollInterval] = useState(initialPollIntervalMs);
  const consecutiveFailures = useRef(0);
  const [showBanner, setShowBanner] = useState(false);
  const checkHealthRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    let mounted = true;
    let timeoutId: TimerHandle;

    const checkHealth = async (): Promise<void> => {
      setIsChecking(true);
      try {
        const res = await fetch("/api/health", {
          cache: "no-store",
          signal: AbortSignal.timeout(60000),
        });

        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          consecutiveFailures.current += 1;

          setStatus({
            status: "maintenance",
            database: false,
            message: data.message,
            retryAfter: data.retryAfter || 30,
          });

          if (consecutiveFailures.current >= CONSECUTIVE_FAILURES_THRESHOLD) {
            setShowBanner(true);
          }

          setPollInterval(Math.min(pollInterval * 1.5, MAX_POLL_INTERVAL));
          return;
        }

        const data: HealthStatus = await res.json();
        setStatus(data);

        if (data.status === "healthy") {
          consecutiveFailures.current = 0;
          setShowBanner(false);
          setDismissed(false);
          setPollInterval(initialPollIntervalMs);
        } else {
          consecutiveFailures.current += 1;
          if (consecutiveFailures.current >= CONSECUTIVE_FAILURES_THRESHOLD) {
            setShowBanner(true);
          }
          const nextInterval = data.retryAfter
            ? data.retryAfter * 1000
            : Math.min(pollInterval * 1.5, MAX_POLL_INTERVAL);
          setPollInterval(nextInterval);
        }
      } catch {
        consecutiveFailures.current += 1;

        if (consecutiveFailures.current >= CONSECUTIVE_FAILURES_THRESHOLD) {
          setStatus({
            status: "maintenance",
            database: false,
            retryAfter: 30,
          });
          setShowBanner(true);
        }

        setPollInterval(Math.min(pollInterval * 1.5, MAX_POLL_INTERVAL));
      } finally {
        setIsChecking(false);
      }
    };

    checkHealthRef.current = checkHealth;

    const poll = async (): Promise<void> => {
      if (!mounted) return;
      await checkHealth();
      if (mounted) {
        timeoutId = setTimeout(poll, pollInterval);
      }
    };

    const initialDelay = setTimeout(() => {
      poll();
    }, initialDelayMs);

    return () => {
      mounted = false;
      clearTimeout(timeoutId);
      clearTimeout(initialDelay);
    };
  }, [pollInterval]);

  // Don't show if healthy, dismissed, or not enough consecutive failures
  if (!showBanner || !status || status.status === "healthy" || dismissed) {
    return null;
  }

  const isMaintenance = status.status === "maintenance";

  return (
    <div
      role="alert"
      aria-live="polite"
      className={cn(
        "relative z-[101] w-full",
        "bg-gradient-to-r from-amber-500 via-orange-500 to-amber-500",
        "shadow-md",
      )}
    >
      <div className="max-w-4xl mx-auto px-4 py-3">
        <div className="flex items-center justify-center gap-3">
          {/* Icon */}
          <div className="flex-shrink-0">
            <Wrench className="size-5 text-white" aria-hidden="true" />
          </div>

          {/* Message */}
          <div className="flex-1 text-center">
            <p className="text-white font-medium text-sm sm:text-base drop-shadow-sm">
              {isMaintenance ? (
                <>
                  <span className="hidden sm:inline">We&apos;re sprucing things up! </span>
                  <span className="sm:hidden">Maintenance in progress </span>
                  <span className="opacity-90">Back shortly — thanks for your patience!</span>
                </>
              ) : (
                <>
                  Things might be a bit slow right now. <span className="opacity-90"> We&apos;re on it!</span>
                </>
              )}
            </p>
          </div>

          {/* Actions */}
          <div className="flex items-center gap-1 flex-shrink-0">
            {/* Refresh button */}
            <button
              type="button"
              onClick={() => checkHealthRef.current?.()}
              disabled={isChecking}
              className={cn(
                "p-2 rounded-full transition-all duration-200",
                "hover:bg-white/20 active:scale-95",
                "text-white/90 hover:text-white",
              )}
              aria-label={t("Common.refresh")}
            >
              <svg
                aria-hidden="true"
                className={cn("w-4 h-4", isChecking && "animate-spin")}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
            </button>

            {/* Dismiss button */}
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className={cn(
                "p-2 rounded-full transition-all duration-200",
                "hover:bg-white/20 active:scale-95",
                "text-white/90 hover:text-white",
              )}
              aria-label={t("Common.dismiss")}
            >
              <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        {/* Progress indicator */}
        {isMaintenance && (
          <div className="mt-2 h-1 bg-white/20 rounded-full overflow-hidden">
            <div className="h-full bg-white/60 rounded-full animate-pulse" style={{ width: "60%" }} />
          </div>
        )}
      </div>
    </div>
  );
}
