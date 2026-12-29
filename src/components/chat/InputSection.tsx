"use client";

import { sendFoodChatMessage } from "@/app/actions/chat";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import type { KeyboardEvent } from "react";
import React, { useState } from "react";

type InputSectionType = {
  roomId: string;
  userID: string;
};

/**
 * InputSection Component
 * Chat message input with send functionality
 * Uses Server Actions for message operations
 */
export function InputSection({ roomId, userID: _userID }: InputSectionType) {
  const t = useTranslations();
  const router = useRouter();
  const [val, setVal] = useState("");
  const [_isSending, setIsSending] = useState(false);

  const sendMessage = async () => {
    if (!val.trim()) return;

    setIsSending(true);
    try {
      const formData = new FormData();
      formData.set("roomId", roomId);
      formData.set("text", val);

      const result = await sendFoodChatMessage(formData);
      if (!result.success) {
        console.error("Failed to send message:", result.error);
        return;
      }

      setVal("");
      router.refresh();
    } catch (error) {
      console.error("Failed to send message:", error);
    } finally {
      setIsSending(false);
    }
  };

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter") {
      e.preventDefault();
      void sendMessage();
    }
  };

  return (
    <>
      <Input
        onKeyDown={(e) => keyDown(e)}
        type="text"
        enterKeyHint="send"
        placeholder="Enter..."
        value={val}
        onChange={(e) => setVal(e.target.value)}
        className="me-2 bg-background/80 backdrop-blur-md border border-border shadow-xs transition-all duration-300 motion-reduce:transition-none hover:bg-background/95 focus-visible:bg-background focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
      />
      <Button
        type="button"
        onClick={sendMessage}
        aria-label={t("Chat.sendMessage")}
        className="uppercase font-bold text-lg min-w-[50px] h-10 bg-emerald-500/15 backdrop-blur-md border border-emerald-500/30 shadow-md transition-all duration-300 motion-reduce:transition-none hover:bg-emerald-500/25 hover:border-emerald-500/40 motion-safe:hover:-translate-y-0.5"
      >
        +
      </Button>
    </>
  );
}
