"use client";

import { Mail } from "lucide-react";

import type { EmailEditorController } from "./types";

interface EmailClientHeaderProps {
  editor: EmailEditorController;
  to: string;
  subject: string;
}

export function EmailClientHeader({ editor, to, subject }: EmailClientHeaderProps) {
  const { settings, device } = editor;

  return (
    <div
      className="p-4 border-b"
      style={{
        backgroundColor: settings.darkMode ? "#1f1f23" : "#f8f8f8",
        borderColor: settings.darkMode ? "#27272a" : "#e5e5e5",
      }}
    >
      <div className="flex items-center gap-3 mb-3">
        <div
          className="h-10 w-10 rounded-full flex items-center justify-center"
          style={{ backgroundColor: `${settings.headerColor}20` }}
        >
          <Mail className="h-5 w-5" style={{ color: settings.headerColor }} />
        </div>
        <div className="flex-1 min-w-0">
          <p className="font-medium text-sm truncate" style={{ color: settings.darkMode ? "#fff" : "#1a1a1a" }}>
            FoodShare
          </p>
          <p className="text-xs truncate" style={{ color: settings.darkMode ? "#a1a1aa" : "#666" }}>
            contact@foodshare.club
          </p>
        </div>
        <div className="text-xs" style={{ color: settings.darkMode ? "#71717a" : "#888" }}>
          {new Date().toLocaleDateString()}
        </div>
      </div>
      <div className="space-y-1">
        <p className="text-xs" style={{ color: settings.darkMode ? "#71717a" : "#888" }}>
          To: <span style={{ color: settings.darkMode ? "#d4d4d8" : "#333" }}>{to || "recipient@example.com"}</span>
        </p>
        <p
          className="font-semibold"
          style={{
            color: settings.darkMode ? "#fff" : "#1a1a1a",
            fontSize: device === "mobile" ? "14px" : "16px",
          }}
        >
          {subject || "No subject"}
        </p>
      </div>
    </div>
  );
}
