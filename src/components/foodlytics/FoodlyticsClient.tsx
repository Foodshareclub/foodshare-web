"use client";

import { FloatingOrbs } from "@/components/gpu/FloatingOrbs";
import { MotionScope } from "@/components/motion/MotionScope";
import { FOODLYTICS_COPY, type FoodlyticsTabId } from "@/lib/foodlytics/constants";
import { type UsCategoryRow, fetchUsFoodCategories, invokeAiAdvisory } from "@/lib/foodlytics/queries";
import type { ChatMessage } from "@/lib/foodlytics/types";
import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { FoodlyticsHeader } from "./FoodlyticsHeader";
import { FoodlyticsSidebar } from "./FoodlyticsSidebar";
import { ImpactDashboardTab } from "./ImpactDashboardTab";

const TabFallback = ({ text }: { text: string }) => (
  <div className="py-16 text-center text-xs font-semibold text-stone-400">{text}</div>
);

const DynamicCampaignTracker = dynamic(
  () => import("@/components/foodlytics/campaign-tracker").then((m) => m.CampaignTracker),
  { loading: () => <TabFallback text={FOODLYTICS_COPY.loadingCampaign} />, ssr: false },
);
const DynamicPriorityQueue = dynamic(
  () => import("@/components/foodlytics/priority-queue").then((m) => m.PriorityQueue),
  { loading: () => <TabFallback text={FOODLYTICS_COPY.loadingQueue} />, ssr: false },
);
const DynamicUsWasteTracker = dynamic(
  () => import("@/components/foodlytics/us-waste-tracker").then((m) => m.UsWasteTracker),
  { loading: () => <TabFallback text={FOODLYTICS_COPY.loadingUsWaste} />, ssr: false },
);
const DynamicAdvisorChat = dynamic(() => import("@/components/foodlytics/advisor-chat").then((m) => m.AdvisorChat), {
  loading: () => <TabFallback text={FOODLYTICS_COPY.loadingAdvisor} />,
  ssr: false,
});

function createWelcomeMessage(): ChatMessage {
  return {
    id: "welcome",
    role: "model",
    text: FOODLYTICS_COPY.welcomeMessage,
    timestamp: FOODLYTICS_COPY.welcomeTimePlaceholder,
  };
}

/**
 * Interactive Foodlytics workspace client shell with code-split secondary modules.
 *
 * Household food-waste logging was removed from this page — it is owned by
 * the `api-v1-waste` edge function (real-time CO2 & water impact computed
 * server-side). This page keeps global scale benchmarks, US sector
 * breakdown, campaign tracker, priority queue and the AI advisor.
 */
export function FoodlyticsClient() {
  const [activeTab, setActiveTab] = useState<FoodlyticsTabId>("dashboard");
  const [usCategories, setUsCategories] = useState<UsCategoryRow[]>([]);
  const [isLoadingUsCategories, setIsLoadingUsCategories] = useState(true);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>(() => [createWelcomeMessage()]);
  const [chatInput, setChatInput] = useState("");
  const [isChatLoading, setIsChatLoading] = useState(false);
  const [apiWarning, setApiWarning] = useState<string | null>(null);

  useEffect(() => {
    void (async () => {
      const fetchedCategories = await fetchUsFoodCategories().catch(() => [] as UsCategoryRow[]);
      setUsCategories(fetchedCategories);
      setIsLoadingUsCategories(false);
    })();
  }, []);

  const handleSendChatMessage = async (textToSend: string) => {
    if (!textToSend.trim() || isChatLoading) return;

    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: "user",
      text: textToSend,
      timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
    };

    setChatMessages((prev) => [...prev, userMsg]);
    setChatInput("");
    setIsChatLoading(true);
    setApiWarning(null);

    try {
      const { reply, error } = await invokeAiAdvisory(
        textToSend,
        "You are Foodlytics Household Preservation Advisor. Give practical food storage, shelf-life extension, and scrap-cooking advice.",
      );
      if (error) throw error;

      const replyText = reply || FOODLYTICS_COPY.emptyReplyFallback;
      const modelMsg: ChatMessage = {
        id: crypto.randomUUID(),
        role: "model",
        text: replyText,
        timestamp: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
      };
      setChatMessages((prev) => [...prev, modelMsg]);
    } catch (err) {
      setApiWarning(err instanceof Error ? err.message : FOODLYTICS_COPY.edgeFunctionError);
    } finally {
      setIsChatLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground font-sans antialiased flex flex-col flex-1 pb-12">
      <FloatingOrbs opacity={0.15} />
      <FoodlyticsHeader />

      <section
        aria-label={FOODLYTICS_COPY.brandTitle}
        className="max-w-7xl mx-auto px-4 sm:px-6 py-8 w-full flex-1 flex flex-col md:flex-row gap-6 justify-start"
      >
        <FoodlyticsSidebar activeTab={activeTab} onSelectTab={setActiveTab} />

        <div className="flex-1 min-w-0 flex flex-col justify-start">
          {activeTab === "dashboard" && (
            <ImpactDashboardTab
              usCategories={usCategories}
              isLoadingUsCategories={isLoadingUsCategories}
              onOpenUsWaste={() => setActiveTab("us-waste")}
              onOpenAdvisor={() => setActiveTab("advisor")}
            />
          )}

          {activeTab === "campaign" && (
            <DynamicCampaignTracker
              initialCategories={isLoadingUsCategories ? undefined : usCategories}
              onReviewCandidates={() => setActiveTab("interventions")}
            />
          )}
          {activeTab === "interventions" && (
            <DynamicPriorityQueue initialCategories={isLoadingUsCategories ? undefined : usCategories} />
          )}
          {activeTab === "us-waste" && (
            <MotionScope>
              <DynamicUsWasteTracker initialCategories={isLoadingUsCategories ? undefined : usCategories} />
            </MotionScope>
          )}
          {activeTab === "advisor" && (
            <MotionScope>
              <DynamicAdvisorChat
                chatMessages={chatMessages}
                chatInput={chatInput}
                isChatLoading={isChatLoading}
                apiWarning={apiWarning}
                onSetChatInput={setChatInput}
                onSendChatMessage={handleSendChatMessage}
                onClearChat={() => setChatMessages([createWelcomeMessage()])}
              />
            </MotionScope>
          )}
        </div>
      </section>

      <footer className="max-w-7xl mx-auto px-6 py-6 border-t border-white/10 text-center text-xs text-stone-400 font-semibold space-y-1 mt-12 rounded-t-3xl w-full bg-black/15">
        <p>{FOODLYTICS_COPY.footerPrimary}</p>
        <p className="text-stone-500">{FOODLYTICS_COPY.footerSecondary}</p>
      </footer>
    </div>
  );
}
