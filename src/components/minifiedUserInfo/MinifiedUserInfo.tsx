import { cn } from "@/lib/utils";
import { User } from "lucide-react";
import * as React from "react";

type MinifiedUserInfoType = {
  userId?: string;
  src?: string;
  firstName?: string;
  secondName?: string;
  onGetCurrentUserMessages?: () => void;
  roomId?: string;
  roomIDFromUrl?: string;
  newMessageRoomId?: string;
  description?: string;
  lastUserSeen?: string;
};

export function MinifiedUserInfo({
  src,
  firstName,
  secondName,
  description,
  onGetCurrentUserMessages,
  roomId,
  roomIDFromUrl,
  userId,
  lastUserSeen,
}: MinifiedUserInfoType) {
  const onClick = async () => {
    if (onGetCurrentUserMessages) {
      onGetCurrentUserMessages();
    }
  };

  const isActive = roomIDFromUrl === roomId;

  return (
    <button
      type="button"
      className={cn(
        "cursor-pointer rounded-xl py-2 px-2 flex items-center gap-4 transition-all duration-300 ease-[cubic-bezier(0.4,0,0.2,1)] gpu w-full text-start",
        isActive ? "glass" : "glass-subtle hover:opacity-90",
      )}
      onClick={onClick}
    >
      <div className="relative">
        {src ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={src}
            alt={`${firstName ?? ""} ${secondName ?? ""}`.trim() || "User avatar"}
            className="size-12 rounded-full object-cover"
            loading="lazy"
            decoding="async"
          />
        ) : (
          <div className="flex size-12 items-center justify-center rounded-full bg-muted text-muted-foreground">
            <User className="size-6" aria-hidden="true" />
          </div>
        )}
        {lastUserSeen !== userId && (
          <div className="absolute bottom-0 end-0 size-4 rounded-full border-2 border-background bg-emerald-400" />
        )}
      </div>

      <div className={`transition-opacity duration-200 ${isActive ? "opacity-100" : "opacity-60"}`}>
        <h4 className="text-sm font-semibold">{description}</h4>
        <p className="text-sm text-muted-foreground">
          {firstName} {secondName}
        </p>
      </div>
    </button>
  );
}
