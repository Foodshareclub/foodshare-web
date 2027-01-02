"use client";

import { FOODWASTELYTICS_UI as UI } from "@/lib/foodwastelytics/data";
import { Sparkles } from "lucide-react";
import { AdvisorChat } from "@/components/foodlytics/advisor-chat";
import type { ChatMessage } from "@/lib/foodlytics/types";
import type { LandingSectionsProps } from "./types";

type AiAdvisorSectionProps = Pick<
  LandingSectionsProps,
  "chatMessages" | "chatInput" | "isChatLoading" | "onSetChatInput" | "onSendChatMessage" | "onClearChat"
>;

export function AiAdvisorSection({
  chatMessages,
  chatInput,
  isChatLoading,
  onSetChatInput,
  onSendChatMessage,
  onClearChat,
}: AiAdvisorSectionProps) {
  return (
    <section className="space-y-6">
      <div className="border-b border-border/40 pb-4">
        <h2 className="text-xl sm:text-2xl font-black text-foreground flex items-center gap-2.5">
          <Sparkles className="size-6 text-emerald-500" aria-hidden="true" />
          <span>{UI.advisorTitle}</span>
        </h2>
        <p className="text-xs sm:text-sm text-muted-foreground mt-1">{UI.advisorSubtitle}</p>
      </div>

      <AdvisorChat
        chatMessages={chatMessages}
        chatInput={chatInput}
        isChatLoading={isChatLoading}
        apiWarning={null}
        onSetChatInput={onSetChatInput}
        onSendChatMessage={onSendChatMessage}
        onClearChat={onClearChat}
      />
    </section>
  );
}
