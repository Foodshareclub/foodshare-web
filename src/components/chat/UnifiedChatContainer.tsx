"use client";

/**
 * UnifiedChatContainer Component
 * Chat interface for food sharing conversations
 * Features: typing indicators, image upload, real-time messages
 */

import {
  acceptRequestAndShareAddress,
  completeExchange,
  markFoodChatAsRead,
  sendFoodChatMessage,
} from "@/app/actions/chat";
import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { useActionToast } from "@/hooks/useActionToast";
import { useChatOutbox, type DeliverOutcome } from "@/hooks/useChatOutbox";
import { useUnifiedChat } from "@/hooks/useUnifiedChat";
import type { QueuedChatMessage } from "@/lib/chat/offlineOutbox";
import { cn } from "@/lib/utils";
import { AnimatePresence, motion } from "framer-motion";
import { AlertCircle, ArrowLeft, ImageIcon, MoreVertical, RotateCcw, Send, Smile } from "lucide-react";
import { useTranslations } from "next-intl";
import Image from "next/image";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { ChatExchangeBanners } from "./ChatExchangeBanners";
import { ChatMessageBubble, type ChatMessageItem } from "./ChatMessageBubble";

// Icon aliases for consistency
const FiSend = Send;
const FiImage = ImageIcon;
const FiMoreVertical = MoreVertical;
const FiArrowLeft = ArrowLeft;
const FiSmile = Smile;
import type { UnifiedChatRoom } from "@/lib/data/chat";

const CHAT_MESSAGE_SKELETON_KEYS = ["a", "b", "c", "d", "e"] as const;

type Message = ChatMessageItem;

type UnifiedChatContainerProps = {
  userId: string;
  userName?: string;
  userAvatar?: string;
  chatRoom: UnifiedChatRoom;
  initialMessages?: Message[];
  onBack?: () => void;
  isLoadingMessages?: boolean;
};

const EMOJI_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

export function UnifiedChatContainer({
  userId,
  userName = "",
  userAvatar = "",
  chatRoom,
  initialMessages = [],
  onBack,
  isLoadingMessages = false,
}: UnifiedChatContainerProps) {
  const t = useTranslations("Chat");
  // Two more namespaces, because `t` above is already bound to "Chat": next-intl
  // resolves `t("AuthFlow.goBack")` as `Chat.AuthFlow.goBack`, and a test renders
  // that key path on screen rather than the sentence.
  const tAuthFlow = useTranslations("AuthFlow");
  const tChat = useTranslations("Chat");

  // Threaded into memoized children, which cannot call useTranslations
  // themselves. No try/catch: next-intl returns the key path for a missing key
  // rather than throwing, so a catch would be unreachable, and English is
  // layered under every locale (see src/i18n/merge.ts).
  const getText = t;

  const [messages, setMessages] = useState<Message[]>(initialMessages);
  const [inputValue, setInputValue] = useState("");
  const [isPending, startTransition] = useTransition();
  const [showEmojiPicker, setShowEmojiPicker] = useState(false);
  const [isAccepting, setIsAccepting] = useState(false);
  const [localIsAccepted, setLocalIsAccepted] = useState(chatRoom.isAccepted ?? false);
  const [isCompleting, setIsCompleting] = useState(false);
  const [isCompleted, setIsCompleted] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toast = useActionToast();

  const { typingUsers, onlineUsers, sendTypingIndicator, sendReadReceipt } = useUnifiedChat({
    userId,
    userName,
    userAvatar,
    roomId: chatRoom.id,
    onNewFoodMessage: (msg) => {
      const newMessage: Message = {
        id: msg.id || crypto.randomUUID(),
        text: msg.text,
        senderId: msg.profile_id,
        timestamp: msg.timestamp || new Date().toISOString(),
        image: msg.image,
        isOwn: msg.profile_id === userId,
      };
      setMessages((prev) => [...prev, newMessage]);
      if (!newMessage.isOwn) sendReadReceipt(newMessage.id);
    },
    onMessageRead: (messageId, readBy) => {
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, readBy: [...(m.readBy || []), readBy] } : m)),
      );
    },
  });

  useEffect(() => {
    setTimeout(() => {
      setMessages(initialMessages);
    }, 0);
  }, [initialMessages]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `messages` is the trigger — the body only touches the ref, and every incoming message must scroll the view to the bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  useEffect(() => {
    if (chatRoom.hasUnread) {
      markFoodChatAsRead(chatRoom.id);
    }
  }, [chatRoom.id, chatRoom.hasUnread]);

  // Offline resilience (t_9fa2d559): failed sends park in a persistent
  // outbox and drain on the next `online` event. Permanent rejections
  // (auth/validation/forbidden/not-found) drop the entry — retrying those
  // can never succeed; rate-limit/database/transport failures stay queued.
  const deliverQueuedMessage = useCallback(async (entry: QueuedChatMessage): Promise<DeliverOutcome> => {
    const formData = new FormData();
    formData.set("roomId", entry.roomId);
    formData.set("text", entry.text);
    if (entry.image) formData.set("image", entry.image);
    // Carry the stored clientId as the idempotency key so a flush retry that
    // follows an ambiguous failure collapses to the original row server-side
    // instead of duplicating it (t_743b04fa).
    formData.set("clientMessageId", entry.clientId);
    try {
      const result = await sendFoodChatMessage(formData);
      if (result.success) return "sent";
      const code = result.error?.code;
      if (code === "VALIDATION_ERROR" || code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "NOT_FOUND") {
        return "drop";
      }
      return "retry";
    } catch {
      return "retry";
    }
  }, []);

  const {
    pending: queuedMessages,
    isFlushing: isOutboxFlushing,
    enqueue: enqueueOutboxMessage,
    flushNow: flushOutbox,
  } = useChatOutbox({ roomId: chatRoom.id, deliver: deliverQueuedMessage });

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setInputValue(e.target.value);
    sendTypingIndicator(e.target.value.length > 0);
  };

  const handleSendMessage = useCallback(async () => {
    const messageText = inputValue.trim();
    if (!messageText || isPending) return;

    setInputValue("");
    sendTypingIndicator(false);

    // One clientId per logical message: the optimistic bubble, the outbox
    // entry and every retry share it, so a message can never be queued or
    // delivered twice by the client.
    const clientId = crypto.randomUUID();
    const optimisticMessage: Message = {
      id: clientId,
      text: messageText,
      senderId: userId,
      timestamp: new Date().toISOString(),
      isOwn: true,
    };
    setMessages((prev) => [...prev, optimisticMessage]);

    const queueEntry = {
      clientId,
      roomId: chatRoom.id,
      text: messageText,
      image: null,
      createdAt: Date.now(),
    };

    if (typeof navigator !== "undefined" && !navigator.onLine) {
      // Offline: park it now; the online event (or the next mount) drains.
      setMessages((prev) => prev.filter((m) => m.id !== clientId));
      enqueueOutboxMessage(queueEntry);
      inputRef.current?.focus();
      return;
    }

    startTransition(async () => {
      const formData = new FormData();
      formData.set("roomId", chatRoom.id);
      formData.set("text", messageText);
      // First attempt carries the same key the outbox retry will use, so an
      // ambiguous failure (committed server-side, response lost) collapses on
      // replay instead of duplicating (t_743b04fa).
      formData.set("clientMessageId", clientId);
      let outcome: DeliverOutcome;
      try {
        const result = await sendFoodChatMessage(formData);
        if (result.success) {
          outcome = "sent";
        } else {
          const code = result.error?.code;
          outcome =
            code === "VALIDATION_ERROR" || code === "UNAUTHORIZED" || code === "FORBIDDEN" || code === "NOT_FOUND"
              ? "drop"
              : "retry";
        }
      } catch {
        outcome = "retry";
      }
      if (outcome === "sent") return;
      // Remove optimistic message; the queued strip carries it from here.
      setMessages((prev) => prev.filter((m) => m.id !== clientId));
      if (outcome === "retry") {
        enqueueOutboxMessage(queueEntry);
        toast.error("Failed to send message", "Tap retry to try again");
      }
    });
    inputRef.current?.focus();
  }, [chatRoom.id, enqueueOutboxMessage, inputValue, isPending, sendTypingIndicator, toast, userId]);

  // Accept request and share address
  const handleAcceptAndShareAddress = async () => {
    if (isAccepting || localIsAccepted) return;

    setIsAccepting(true);
    try {
      const result = await acceptRequestAndShareAddress(chatRoom.id);
      if (result.success) {
        setLocalIsAccepted(true);
        toast.success("Request accepted!", "Your pickup address has been shared with the requester.");
      } else {
        toast.error("Failed to accept request", result.error?.message || "Please try again.");
      }
    } catch {
      toast.error("Failed to accept request", "Please try again.");
    } finally {
      setIsAccepting(false);
    }
  };

  // Mark exchange as complete and send emails to both parties
  const handleCompleteExchange = async () => {
    if (isCompleting || isCompleted) return;

    setIsCompleting(true);
    try {
      const result = await completeExchange(chatRoom.id);
      if (result.success) {
        setIsCompleted(true);
        toast.success("Exchange complete!", "Completion emails have been sent to both parties.");
      } else {
        toast.error("Failed to complete exchange", result.error?.message || "Please try again.");
      }
    } catch {
      toast.error("Failed to complete exchange", "Please try again.");
    } finally {
      setIsCompleting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  // Memoize grouped messages for performance
  const groupedMessages = useMemo(
    () => Object.groupBy(messages, (message) => new Date(message.timestamp).toDateString()),
    [messages],
  );

  const formatDateHeader = (dateString: string) => {
    const date = new Date(dateString);
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);
    if (date.toDateString() === today.toDateString()) return getText("today");
    if (date.toDateString() === yesterday.toDateString()) return getText("yesterday");
    return date.toLocaleDateString(undefined, {
      weekday: "long",
      month: "short",
      day: "numeric",
    });
  };

  const otherParticipant = chatRoom.participants[0];
  const isOtherOnline = onlineUsers.some((u) => u.id === otherParticipant?.id);

  return (
    <div className="flex flex-col h-full overflow-hidden bg-card">
      {/* Header */}
      <header className="flex items-center gap-3 px-4 py-3 border-b border-border bg-card/95 backdrop-blur-xl flex-shrink-0 shadow-sm">
        {onBack && (
          <Button
            variant="ghost"
            size="icon"
            className="lg:hidden -ms-2 hover:bg-muted transition-colors"
            onClick={onBack}
            aria-label={tAuthFlow("goBack")}
          >
            <FiArrowLeft className="h-5 w-5 text-muted-foreground" />
          </Button>
        )}

        {/* Food sharing chat avatar */}
        {chatRoom.postImage && (
          <div className="relative h-11 w-11 rounded-xl overflow-hidden flex-shrink-0 ring-2 ring-green-500/30 shadow-md">
            <Image src={chatRoom.postImage} alt={chatRoom.postName || ""} fill sizes="44px" className="object-cover" />
          </div>
        )}

        {/* Chat info */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5">
            <h2 className="font-semibold truncate text-foreground">{chatRoom.title}</h2>
            {/* Role badge - shows if user is the sharer or requester */}
            <span
              className={cn(
                "px-1.5 py-0.5 text-[10px] font-medium rounded-md flex-shrink-0",
                chatRoom.isSharer
                  ? "bg-blue-100 dark:bg-blue-900/40 text-blue-700 dark:text-blue-400"
                  : "bg-orange-100 dark:bg-orange-900/40 text-orange-700 dark:text-orange-400",
              )}
            >
              {chatRoom.isSharer ? "Your listing" : "Requested"}
            </span>
          </div>
          {/* Other participant name - prominently displayed */}
          {otherParticipant && (
            <div className="flex items-center gap-1.5 mt-0.5">
              <span className="text-xs text-muted-foreground">{chatRoom.isSharer ? "Requester:" : "Owner:"}</span>
              <span className="text-xs font-medium text-foreground truncate">
                {otherParticipant.firstName} {otherParticipant.secondName}
              </span>
              {isOtherOnline && (
                <span className="flex items-center gap-1 text-[10px] text-green-500 font-medium">
                  <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
                  {getText("online")}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Header actions */}
        <TooltipProvider>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground hover:text-foreground"
                aria-label="More options"
              >
                <FiMoreVertical className="h-4 w-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>More options</TooltipContent>
          </Tooltip>
        </TooltipProvider>
      </header>

      <ChatExchangeBanners
        isSharer={Boolean(chatRoom.isSharer)}
        isAccepted={localIsAccepted}
        isAccepting={isAccepting}
        isCompleting={isCompleting}
        isCompleted={isCompleted}
        otherParticipantFirstName={otherParticipant?.firstName}
        onAcceptAndShareAddress={handleAcceptAndShareAddress}
        onCompleteExchange={handleCompleteExchange}
      />

      {/* Messages Area */}
      <div className="flex-1 overflow-y-auto px-4 py-4 scroll-smooth relative bg-muted/30">
        {isLoadingMessages ? (
          <div className="space-y-4">
            {CHAT_MESSAGE_SKELETON_KEYS.map((k, i) => (
              <div key={k} className={cn("flex", i % 2 === 0 ? "justify-start" : "justify-end")}>
                <Skeleton className={cn("h-14 rounded-2xl", i % 2 === 0 ? "w-48" : "w-56")} />
              </div>
            ))}
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-center py-12">
            <div className="w-16 h-16 rounded-full bg-muted flex items-center justify-center mb-4">
              <FiSend className="h-7 w-7 text-muted-foreground" />
            </div>
            <h3 className="text-lg font-medium text-foreground mb-1">Start the conversation</h3>
            <p className="text-sm text-muted-foreground max-w-xs">
              Send a message to begin chatting about this food item
            </p>
          </div>
        ) : (
          <div className="space-y-1">
            {Object.entries(groupedMessages).map(([date, dateMessages = []]) => (
              <div key={date}>
                <div className="flex items-center justify-center my-4 sticky top-0 z-10">
                  <span className="px-3 py-1.5 text-xs font-medium text-muted-foreground bg-background/90 backdrop-blur-sm rounded-full shadow-sm border border-border">
                    {formatDateHeader(date)}
                  </span>
                </div>
                <AnimatePresence>
                  {dateMessages.map((message) => (
                    <ChatMessageBubble key={message.id} message={message} otherParticipant={otherParticipant} />
                  ))}
                </AnimatePresence>
              </div>
            ))}

            {/* Queued / failed messages with retry (persistent outbox) */}
            <AnimatePresence>
              {queuedMessages.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -10 }}
                  className="space-y-2 py-2"
                >
                  {queuedMessages.map((entry) => (
                    <div key={entry.clientId} className="flex items-center justify-end gap-2">
                      <div className="flex items-center gap-2 max-w-[75%] sm:max-w-[65%]">
                        <div className="rounded-2xl px-4 py-2.5 bg-destructive/10 border border-destructive/30 rounded-br-md">
                          <p className="text-sm text-destructive break-words">{entry.text}</p>
                          <div className="flex items-center gap-1.5 mt-1.5 justify-end">
                            <AlertCircle className="h-3 w-3 text-destructive" />
                            <span className="text-[10px] text-destructive font-medium">
                              Failed to send {entry.attempts > 1 ? `(${entry.attempts})` : ""}
                            </span>
                          </div>
                        </div>
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8 text-destructive hover:text-destructive hover:bg-destructive/10"
                          onClick={() => flushOutbox()}
                          disabled={isPending || isOutboxFlushing}
                          aria-label="Retry sending message"
                        >
                          <RotateCcw className={cn("h-4 w-4", (isPending || isOutboxFlushing) && "animate-spin")} />
                        </Button>
                      </div>
                    </div>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>

            {/* Typing indicator */}
            <AnimatePresence>
              {typingUsers.length > 0 && (
                <motion.div
                  initial={{ opacity: 0, y: 10, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.95 }}
                  className="flex items-center gap-2 py-2"
                >
                  <Avatar className="h-7 w-7 ring-2 ring-border">
                    <AvatarImage src={typingUsers[0]?.avatarUrl || otherParticipant?.avatarUrl || ""} />
                    <AvatarFallback className="text-xs bg-muted text-muted-foreground">
                      {typingUsers[0]?.name?.[0] || "?"}
                    </AvatarFallback>
                  </Avatar>
                  <div className="bg-card rounded-2xl px-4 py-2.5 shadow-sm border border-border">
                    <div className="flex gap-1.5 items-center">
                      <span
                        className="w-2 h-2 bg-primary/60 rounded-full animate-bounce"
                        style={{ animationDelay: "0ms" }}
                      />
                      <span
                        className="w-2 h-2 bg-primary/60 rounded-full animate-bounce"
                        style={{ animationDelay: "150ms" }}
                      />
                      <span
                        className="w-2 h-2 bg-primary/60 rounded-full animate-bounce"
                        style={{ animationDelay: "300ms" }}
                      />
                    </div>
                  </div>
                  <span className="text-xs text-muted-foreground italic">
                    {typingUsers[0]?.name || "Someone"} is typing...
                  </span>
                </motion.div>
              )}
            </AnimatePresence>
            <div ref={messagesEndRef} />
          </div>
        )}
      </div>

      {/* Input Area */}
      <div className="px-4 py-3 border-t border-border bg-card/95 backdrop-blur-xl flex-shrink-0">
        <div className="flex items-center gap-2">
          <input ref={fileInputRef} type="file" accept="image/*" className="hidden" onChange={() => {}} />
          <TooltipProvider>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="flex-shrink-0 text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                  onClick={() => fileInputRef.current?.click()}
                  aria-label="Attach image"
                >
                  <FiImage className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Attach image</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon"
                  className="flex-shrink-0 text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors"
                  onClick={() => setShowEmojiPicker(!showEmojiPicker)}
                  aria-label="Add emoji"
                >
                  <FiSmile className="h-5 w-5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>Add emoji</TooltipContent>
            </Tooltip>
          </TooltipProvider>

          <div className="flex-1 relative">
            <Input
              ref={inputRef}
              value={inputValue}
              onChange={handleInputChange}
              onKeyDown={handleKeyDown}
              placeholder={getText("typeMessage")}
              className="w-full bg-muted border-0 rounded-xl py-2.5 px-4 focus-visible:ring-2 focus-visible:ring-primary/30 placeholder:text-muted-foreground transition-all"
              disabled={isPending}
            />
            {/* Quick emoji picker */}
            <AnimatePresence>
              {showEmojiPicker && (
                <motion.div
                  initial={{ opacity: 0, y: 10, scale: 0.95 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 10, scale: 0.95 }}
                  className="absolute bottom-full mb-2 start-0 bg-card rounded-xl shadow-xl border border-border p-2 flex gap-1 z-20"
                >
                  {EMOJI_REACTIONS.map((emoji) => (
                    <button
                      type="button"
                      key={emoji}
                      onClick={() => {
                        setInputValue((prev) => prev + emoji);
                        setShowEmojiPicker(false);
                        inputRef.current?.focus();
                      }}
                      className="hover:scale-125 transition-transform text-xl p-1.5 rounded-lg hover:bg-muted"
                    >
                      {emoji}
                    </button>
                  ))}
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <motion.div
            animate={{
              scale: inputValue.trim() ? 1 : 0.9,
              opacity: inputValue.trim() ? 1 : 0.5,
            }}
          >
            <Button
              onClick={() => handleSendMessage()}
              disabled={!inputValue.trim() || isPending}
              size="icon"
              aria-label={tChat("sendMessage")}
              className={cn(
                "flex-shrink-0 rounded-xl transition-all duration-200",
                inputValue.trim()
                  ? "bg-primary hover:bg-primary/90 shadow-md shadow-primary/25"
                  : "bg-muted text-muted-foreground",
              )}
            >
              <FiSend className={cn("h-4 w-4 transition-transform", inputValue.trim() && "translate-x-0.5")} />
            </Button>
          </motion.div>
        </div>
      </div>
    </div>
  );
}
