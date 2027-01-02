import {
  AlertCircle,
  Calendar,
  CheckCircle,
  Clock,
  GitBranch,
  Hand,
  Heart,
  Mail,
  MapPin,
  MessageCircle,
  Package,
  Star,
  Trophy,
  UserPlus,
  Users,
  Zap,
} from "lucide-react";
import type React from "react";

import type { StepConfig, StepType } from "./types";

export const STEP_CONFIGS: Record<StepType, StepConfig> = {
  email: {
    type: "email",
    icon: <Mail className="h-4 w-4" />,
    label: "Send Email",
    color: "text-blue-600 dark:text-blue-400",
    bgColor: "bg-blue-500/10",
  },
  delay: {
    type: "delay",
    icon: <Clock className="h-4 w-4" />,
    label: "Wait",
    color: "text-amber-600 dark:text-amber-400",
    bgColor: "bg-amber-500/10",
  },
  condition: {
    type: "condition",
    icon: <GitBranch className="h-4 w-4" />,
    label: "Condition",
    color: "text-violet-600 dark:text-violet-400",
    bgColor: "bg-violet-500/10",
  },
  action: {
    type: "action",
    icon: <Zap className="h-4 w-4" />,
    label: "Action",
    color: "text-emerald-600 dark:text-emerald-400",
    bgColor: "bg-emerald-500/10",
  },
};

export const TRIGGER_ICONS: Record<string, React.ReactNode> = {
  user_signup: <UserPlus className="h-4 w-4" />,
  first_listing: <Package className="h-4 w-4" />,
  first_share: <Heart className="h-4 w-4" />,
  inactivity: <Clock className="h-4 w-4" />,
  food_listed_nearby: <MapPin className="h-4 w-4" />,
  food_reserved: <CheckCircle className="h-4 w-4" />,
  food_collected: <Star className="h-4 w-4" />,
  message_received: <MessageCircle className="h-4 w-4" />,
  profile_incomplete: <AlertCircle className="h-4 w-4" />,
  milestone_reached: <Trophy className="h-4 w-4" />,
  segment_entry: <Users className="h-4 w-4" />,
  manual: <Hand className="h-4 w-4" />,
  scheduled: <Calendar className="h-4 w-4" />,
};

export const DELAY_PRESETS = [
  { label: "1 hour", minutes: 60 },
  { label: "6 hours", minutes: 360 },
  { label: "1 day", minutes: 1440 },
  { label: "2 days", minutes: 2880 },
  { label: "3 days", minutes: 4320 },
  { label: "1 week", minutes: 10080 },
  { label: "2 weeks", minutes: 20160 },
  { label: "30 days", minutes: 43200 },
];
