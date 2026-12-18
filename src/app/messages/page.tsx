import { generateNoIndexMetadata } from "@/lib/metadata";
import { redirect } from "next/navigation";

export const metadata = generateNoIndexMetadata("Messages", "FoodShare messaging");

/**
 * Messages Page - Redirects to unified chat
 * Forum conversations are now part of the unified chat system
 */
export default function MessagesPage() {
  redirect("/chat");
}
