"use client";

import { cn } from "@/lib/utils";
import { AnimatePresence, m } from "framer-motion";

import { EmailClientHeader } from "./EmailClientHeader";
import { transformHtmlWithSettings } from "./html-transform";
import type { EmailEditorController } from "./types";

interface EmailPreviewFrameProps {
  editor: EmailEditorController;
  to: string;
  subject: string;
  html: string;
}

export function EmailPreviewFrame({ editor, to, subject, html }: EmailPreviewFrameProps) {
  const { device, zoom, settings, isFullscreen, deviceConfig } = editor;

  return (
    <AnimatePresence mode="wait">
      <m.div
        key={`${device}-${zoom}`}
        initial={{ opacity: 0, scale: 0.98 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.98 }}
        transition={{ duration: 0.2 }}
        className="flex justify-center overflow-auto"
        style={{ transform: `scale(${zoom / 100})`, transformOrigin: "top center" }}
      >
        <div
          className={cn(
            "rounded-xl border-2 overflow-hidden shadow-2xl transition-all duration-300",
            settings.darkMode ? "border-zinc-700 bg-zinc-900" : "border-border/50 bg-white",
          )}
          style={{
            width: deviceConfig.width,
            maxWidth: "100%",
            borderRadius: `${settings.borderRadius}px`,
          }}
        >
          <EmailClientHeader editor={editor} to={to} subject={subject} />

          {/* Email Template Container */}
          <div
            className="overflow-auto"
            style={{
              backgroundColor: settings.darkMode ? "#18181b" : settings.backgroundColor,
              maxHeight: isFullscreen ? "calc(100vh - 280px)" : "500px",
            }}
          >
            {/* Email Template Header */}
            {settings.showHeader && (
              <div
                style={{
                  backgroundColor: settings.headerColor,
                  padding: device === "mobile" ? "30px 20px" : "40px 30px",
                  textAlign: "center",
                }}
              >
                <div
                  className="inline-flex items-center justify-center rounded-full bg-white/20 p-3 mb-3"
                  style={{ border: "3px solid rgba(255,255,255,0.3)" }}
                >
                  <svg
                    aria-hidden="true"
                    className="h-8 w-8 text-white"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                  >
                    <path d="M12 2L2 7l10 5 10-5-10-5z" />
                    <path d="M2 17l10 5 10-5" />
                    <path d="M2 12l10 5 10-5" />
                  </svg>
                </div>
                <h1
                  style={{
                    margin: 0,
                    color: "#ffffff",
                    fontSize: device === "mobile" ? "20px" : "24px",
                    fontWeight: 700,
                    letterSpacing: "-0.5px",
                  }}
                >
                  {subject || "Email Preview"}
                </h1>
              </div>
            )}

            {/* Email Body - Reflects Visual Settings */}
            <div
              className="prose prose-sm max-w-none"
              style={{
                fontFamily: settings.fontFamily,
                fontSize: `${settings.fontSize}px`,
                lineHeight: settings.lineHeight,
                letterSpacing: `${settings.letterSpacing}px`,
                color: settings.darkMode ? "#e4e4e7" : settings.textColor,
                textAlign: settings.textAlign,
                padding: `${settings.padding}px`,
                backgroundColor: settings.darkMode ? "#27272a" : "#fafafa",
              }}
              // biome-ignore lint/security/noDangerouslySetInnerHtml: admin-authored email preview, unsanitized by design; see the note below
              dangerouslySetInnerHTML={{
                __html: html
                  ? transformHtmlWithSettings(html, settings)
                  : `<p style="color: ${settings.darkMode ? "#71717a" : "#999"}; font-style: italic;">Start typing to see your email content here...</p>`,
              }}
            />

            {/* Email Template Footer */}
            {settings.showFooter && (
              <div
                style={{
                  backgroundColor: settings.headerColor,
                  padding: device === "mobile" ? "20px" : "24px",
                  textAlign: "center",
                }}
              >
                <p
                  style={{
                    margin: 0,
                    color: "rgba(255,255,255,0.9)",
                    fontSize: "13px",
                  }}
                >
                  FoodShare © {new Date().getFullYear()}
                </p>
                <p
                  style={{
                    margin: "8px 0 0",
                    color: "rgba(255,255,255,0.8)",
                    fontSize: "12px",
                  }}
                >
                  <span style={{ color: "#fff", textDecoration: "underline" }}>Privacy</span>
                  {" • "}
                  <span style={{ color: "#fff", textDecoration: "underline" }}>Terms</span>
                  {" • "}
                  <span style={{ color: "#fff", textDecoration: "underline" }}>Unsubscribe</span>
                </p>
              </div>
            )}
          </div>
        </div>
      </m.div>
    </AnimatePresence>
  );
}
