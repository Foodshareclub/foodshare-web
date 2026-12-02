import { FoodlyticsClient } from "@/components/foodlytics/FoodlyticsClient";
import { siteConfig } from "@/lib/metadata";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Foodlytics — Global Food Waste Intelligence & AI Advisor",
  description:
    "Explore global food waste scale, US sector benchmarks, and an AI preservation advisor. Household waste logging lives in the api-v1-waste edge function.",
  alternates: {
    canonical: `${siteConfig.url}/foodlytics`,
  },
};

export default function FoodlyticsPage() {
  return <FoodlyticsClient />;
}
