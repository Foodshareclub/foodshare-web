import { AvocadoIcon } from "@/components/ui/avocado-icon";
import {
  Building2,
  Camera,
  Car,
  ChefHat,
  ClipboardList,
  Code,
  Gift,
  Globe,
  HandHelping,
  HeartHandshake,
  Landmark,
  Leaf,
  Recycle,
  Refrigerator,
  Smartphone,
  Trophy,
  Users,
  Wrench,
} from "lucide-react";

export const VOLUNTEER_SKILLS = [
  { id: "driving", label: "Driving/Delivery", Icon: Car },
  { id: "cooking", label: "Cooking", Icon: ChefHat },
  { id: "organizing", label: "Organizing", Icon: ClipboardList },
  { id: "social", label: "Social Media", Icon: Smartphone },
  { id: "photo", label: "Photography", Icon: Camera },
  { id: "translation", label: "Translation", Icon: Globe },
  { id: "tech", label: "Tech/Coding", Icon: Code },
  { id: "outreach", label: "Community Outreach", Icon: HeartHandshake },
] as const;

export const AVAILABILITY_OPTIONS = [
  { value: "weekdays", label: "Weekdays" },
  { value: "weekends", label: "Weekends" },
  { value: "evenings", label: "Evenings" },
  { value: "flexible", label: "Flexible" },
] as const;

export const POST_TYPE_OPTIONS = [
  {
    value: "food",
    label: "Food",
    Icon: AvocadoIcon,
    iconClass: "text-emerald-600 dark:text-emerald-400",
  },
  { value: "thing", label: "Things", Icon: Gift, iconClass: "text-purple-500" },
  {
    value: "borrow",
    label: "Borrow",
    Icon: Wrench,
    iconClass: "text-blue-500",
  },
  {
    value: "wanted",
    label: "Wanted",
    Icon: HandHelping,
    iconClass: "text-amber-500",
  },
  {
    value: "fridge",
    label: "Fridges",
    Icon: Refrigerator,
    iconClass: "text-cyan-500",
  },
  {
    value: "foodbank",
    label: "Food Banks",
    Icon: Landmark,
    iconClass: "text-indigo-500",
  },
  {
    value: "organisation",
    label: "Organisations",
    Icon: Building2,
    iconClass: "text-slate-500",
  },
  {
    value: "volunteer",
    label: "Volunteers",
    Icon: Users,
    iconClass: "text-emerald-500",
  },
  {
    value: "challenge",
    label: "Challenges",
    Icon: Trophy,
    iconClass: "text-yellow-500",
  },
  {
    value: "zerowaste",
    label: "Zero Waste",
    Icon: Recycle,
    iconClass: "text-green-500",
  },
  { value: "vegan", label: "Vegan", Icon: Leaf, iconClass: "text-lime-500" },
] as const;

export const ALLOWED_IMAGE_TYPES = ["image/png", "image/jpeg", "image/jpg", "image/webp", "image/gif"];
export const MAX_FILE_SIZE_MB = 10;
export const MAX_IMAGES = 3;

/**
 * Post types where the poster hands FOOD over at pickup/drop-off.
 *
 * The Good Samaritan not-unsafe-at-handover attestation (t_27ad8d44) applies
 * to these only: "thing"/"borrow"/"wanted" move objects, not food, and
 * "volunteer"/"challenge" are not handovers at all. Widening this list is a
 * trust-safety decision, not a UX tweak — community fridges and food banks
 * are included because their posters are food donors.
 */
export const FOOD_POST_TYPES = ["food", "fridge", "foodbank", "vegan"] as const;

export function requiresSafetyAttestation(postType: string): boolean {
  return (FOOD_POST_TYPES as readonly string[]).includes(postType);
}

export interface NewListingFormData {
  post_name: string;
  post_description: string;
  post_type: string;
  available_hours: string;
  transportation: string;
  post_address: string;
  post_stripped_address: string;
  volunteer_skills: string[];
  /** Food-safety fields (t_ca445aa1): ISO dates YYYY-MM-DD (date-only) + free text. */
  prepared_at: string;
  use_by: string;
  storage_instructions: string;
  /** Good Samaritan attestation: food was not unsafe at handover. */
  safety_attested: boolean;
}

/**
 * Listing types where food-safety metadata (prepared-at / use-by / storage)
 * applies. Non-food types keep the form clean and never send these fields.
 */
export const FOOD_SAFETY_POST_TYPES = new Set(["food", "vegan", "zerowaste", "foodbank", "fridge"]);

export function isFoodSafetyType(postType: string): boolean {
  return FOOD_SAFETY_POST_TYPES.has(postType);
}
