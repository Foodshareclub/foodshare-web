import { generateNoIndexMetadata } from "@/lib/metadata";
import { redirect } from "next/navigation";

export const metadata = generateNoIndexMetadata("Conversation", "FoodShare conversation");

type Params = Promise<{ id: string }>;

/**
 * Forum Conversation Page - Redirects to unified chat
 * Forum conversations are now part of the unified chat system
 */
export default async function ForumConversationPage({ params }: { params: Params }) {
  const { id } = await params;
  redirect(`/chat?room=${id}`);
}
