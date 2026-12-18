"use client";

import { sendManualEmail } from "@/app/actions/admin-email";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { CheckCircle2, Mail, Send } from "lucide-react";
import { useState, useTransition } from "react";

import type { EmailProvider, EmailType } from "@/lib/email/types";

const PROVIDERS: readonly { id: EmailProvider; label: string }[] = [
  { id: "resend", label: "Resend (Primary)" },
  { id: "brevo", label: "Brevo" },
  { id: "mailersend", label: "MailerSend" },
  { id: "aws_ses", label: "Amazon SES" },
];

const EMAIL_TEST_COPY = {
  title: "Send Diagnostic Test Email",
  subtitle: "Verify provider credentials, routing, and template delivery",
  recipientLabel: "Recipient email",
  providerLabel: "Provider",
  subjectLabel: "Subject",
  bodyLabel: "Message body",
  sendingLabel: "Sending...",
  sendLabel: "Send Test Email",
} as const;

type ProviderId = EmailProvider;
const DEFAULT_EMAIL_TYPE: EmailType = "announcement";

export function AdminEmailTestClient() {
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("FoodShare Email Provider Diagnostic Test");
  const [body, setBody] = useState("This is a diagnostic test message sent from the FoodShare Admin console.");
  const [provider, setProvider] = useState<ProviderId>("resend");
  const [statusMessage, setStatusMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();

  const handleSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setStatusMessage(null);
    const trimmedTo = to.trim();
    if (!trimmedTo) return;

    startTransition(async () => {
      const safeBody = body
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\n/g, "<br/>");
      const result = await sendManualEmail({
        to: trimmedTo,
        subject: subject.trim() || "FoodShare Diagnostic Test",
        html: `<p>${safeBody}</p>`,
        emailType: DEFAULT_EMAIL_TYPE,
        provider,
      });

      if (result.success) {
        setStatusMessage({
          ok: true,
          text: `Test email queued via ${provider}${result.data?.messageId ? ` (ID: ${result.data.messageId})` : ""}.`,
        });
      } else {
        setStatusMessage({
          ok: false,
          text: result.error || "Failed to dispatch test email.",
        });
      }
    });
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="max-w-2xl space-y-5 rounded-2xl border border-border bg-card p-6 shadow-xs"
    >
      <div className="flex items-center gap-3 border-b border-border pb-4">
        <div className="rounded-xl bg-primary/10 p-2.5 text-primary">
          <Mail className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h2 className="text-base font-semibold text-foreground">{EMAIL_TEST_COPY.title}</h2>
          <p className="text-xs text-muted-foreground">{EMAIL_TEST_COPY.subtitle}</p>
        </div>
      </div>

      {statusMessage && (
        <div
          role={statusMessage.ok ? "status" : "alert"}
          className={
            statusMessage.ok
              ? "flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-sm text-emerald-700 dark:text-emerald-300"
              : "rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-sm text-destructive"
          }
        >
          {statusMessage.ok && <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
          <span>{statusMessage.text}</span>
        </div>
      )}

      <div className="space-y-2">
        <Label htmlFor="email-test-to">{EMAIL_TEST_COPY.recipientLabel}</Label>
        <Input
          id="email-test-to"
          name="to"
          type="email"
          required
          autoComplete="email"
          inputMode="email"
          enterKeyHint="next"
          placeholder="admin@foodshare.club"
          value={to}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="email-test-provider">{EMAIL_TEST_COPY.providerLabel}</Label>
        <select
          id="email-test-provider"
          name="provider"
          value={provider}
          onChange={(e) => setProvider(e.target.value as ProviderId)}
          className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground ring-offset-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {PROVIDERS.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-2">
        <Label htmlFor="email-test-subject">{EMAIL_TEST_COPY.subjectLabel}</Label>
        <Input
          id="email-test-subject"
          name="subject"
          type="text"
          required
          enterKeyHint="next"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="email-test-body">{EMAIL_TEST_COPY.bodyLabel}</Label>
        <Textarea
          id="email-test-body"
          name="body"
          rows={4}
          required
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
      </div>

      <Button type="submit" disabled={isPending} className="gap-2">
        <Send className="h-4 w-4" aria-hidden="true" />
        <span>{isPending ? EMAIL_TEST_COPY.sendingLabel : EMAIL_TEST_COPY.sendLabel}</span>
      </Button>
    </form>
  );
}
