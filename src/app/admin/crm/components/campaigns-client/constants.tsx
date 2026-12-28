import { AlertCircle, Calendar, CheckCircle2, Clock, FileText, Pause } from "lucide-react";
import type React from "react";

export const STATUS_COLORS = {
  slate: {
    active: "bg-slate-600 text-white",
    inactive: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
  },
  blue: {
    active: "bg-blue-600 text-white",
    inactive: "bg-blue-100 text-blue-600 dark:bg-blue-900/30 dark:text-blue-400",
  },
  amber: {
    active: "bg-amber-600 text-white",
    inactive: "bg-amber-100 text-amber-600 dark:bg-amber-900/30 dark:text-amber-400",
  },
  emerald: {
    active: "bg-emerald-600 text-white",
    inactive: "bg-emerald-100 text-emerald-600 dark:bg-emerald-900/30 dark:text-emerald-400",
  },
} as const;

export const STAT_COLORS = {
  blue: "bg-blue-500/10 text-blue-600",
  emerald: "bg-emerald-500/10 text-emerald-600",
  violet: "bg-violet-500/10 text-violet-600",
  amber: "bg-amber-500/10 text-amber-600",
} as const;

export const CAMPAIGN_STATUS_CONFIG: Record<string, { bg: string; text: string; icon: React.ReactNode }> = {
  draft: {
    bg: "bg-slate-100 dark:bg-slate-800",
    text: "text-slate-600 dark:text-slate-400",
    icon: <FileText className="h-3 w-3" />,
  },
  scheduled: {
    bg: "bg-blue-100 dark:bg-blue-900/30",
    text: "text-blue-600 dark:text-blue-400",
    icon: <Calendar className="h-3 w-3" />,
  },
  sending: {
    bg: "bg-amber-100 dark:bg-amber-900/30",
    text: "text-amber-600 dark:text-amber-400",
    icon: <Clock className="h-3 w-3" />,
  },
  sent: {
    bg: "bg-emerald-100 dark:bg-emerald-900/30",
    text: "text-emerald-600 dark:text-emerald-400",
    icon: <CheckCircle2 className="h-3 w-3" />,
  },
  paused: {
    bg: "bg-orange-100 dark:bg-orange-900/30",
    text: "text-orange-600 dark:text-orange-400",
    icon: <Pause className="h-3 w-3" />,
  },
  cancelled: {
    bg: "bg-rose-100 dark:bg-rose-900/30",
    text: "text-rose-600 dark:text-rose-400",
    icon: <AlertCircle className="h-3 w-3" />,
  },
};
