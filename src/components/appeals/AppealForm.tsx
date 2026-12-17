"use client";

import { submitAppeal } from "@/app/actions/appeals";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useTranslations } from "next-intl";
import { useFormStatus } from "react-dom";
import { useState } from "react";

function SubmitButton({
  label,
  pendingLabel,
}: {
  label: string;
  pendingLabel: string;
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="min-w-[140px]">
      {pending ? pendingLabel : label}
    </Button>
  );
}

type Status = "idle" | "success" | "error";

/**
 * The public appeal form — the remedy path for every enforcement action
 * (T&S playbook P1, gap G3). Public by design: no session required, because
 * an appellant whose account was closed must still be able to appeal.
 *
 * Abuse control lives server-side (edge rate limit, honeypot, schema bounds);
 * this component only collects the fields and shows the outcome. The
 * honeypot input follows the signup trap's convention: mundane name, no
 * human can see or reach it, any value is rejected.
 */
export function AppealForm({
  initialAction,
  initialReference,
}: {
  /** Pre-typed appeal class from a transparency-notice link (t_9a2157dc).
   * Seeded initial state only — the edge endpoint's schema is the rule. */
  initialAction?: string;
  /** Pre-filled reference (the moderation action id from the notice link). */
  initialReference?: string;
} = {}) {
  const t = useTranslations("Appeals");
  const [actionType, setActionType] = useState(initialAction ?? "");
  const [referenceId, setReferenceId] = useState(initialReference ?? "");
  const [contactEmail, setContactEmail] = useState("");
  const [message, setMessage] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [errorMessage, setErrorMessage] = useState("");
  const [appealId, setAppealId] = useState("");

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setStatus("idle");
    setErrorMessage("");

    const formData = new FormData(e.currentTarget);
    const result = await submitAppeal({
      action_type: actionType as
        | "content_removal"
        | "content_hidden"
        | "suspension"
        | "account_closure"
        | "other",
      reference_id: referenceId || undefined,
      contact_email: contactEmail || undefined,
      message,
      website: (formData.get("website") as string) ?? undefined,
    });

    if (result.success) {
      setAppealId(result.data.id);
      setStatus("success");
    } else {
      setErrorMessage(result.error.message);
      setStatus("error");
    }
  };

  if (status === "success") {
    return (
      <div
        className="rounded-xl border border-border/60 bg-card p-6 text-center"
        role="status"
      >
        <h2 className="text-lg font-semibold text-foreground mb-2">
          {t("success_title")}
        </h2>
        <p className="text-sm text-muted-foreground">{t("success_body")}</p>
        <p className="mt-3 text-xs text-muted-foreground font-mono break-all">
          {appealId}
        </p>
      </div>
    );
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <p className="text-sm text-muted-foreground">{t("intro")}</p>

      <FormField label={t("field_action")} required>
        <Select value={actionType} onValueChange={setActionType} required>
          <SelectTrigger className="w-full">
            <SelectValue placeholder={t("field_action")} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="content_removal">
              {t("action_removal")}
            </SelectItem>
            <SelectItem value="content_hidden">{t("action_hidden")}</SelectItem>
            <SelectItem value="suspension">{t("action_suspension")}</SelectItem>
            <SelectItem value="account_closure">
              {t("action_closure")}
            </SelectItem>
            <SelectItem value="other">{t("action_other")}</SelectItem>
          </SelectContent>
        </Select>
      </FormField>

      <FormField label={t("field_reference")} description={t("reference_hint")}>
        <Input
          value={referenceId}
          onChange={(e) => setReferenceId(e.target.value)}
          maxLength={200}
          autoComplete="off"
        />
      </FormField>

      <FormField
        label={t("field_email")}
        description={t("email_hint")}
        required
      >
        <Input
          type="email"
          value={contactEmail}
          onChange={(e) => setContactEmail(e.target.value)}
          maxLength={254}
          autoComplete="email"
          inputMode="email"
        />
      </FormField>

      <FormField
        label={t("field_message")}
        description={t("message_hint")}
        required
      >
        <Textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          minLength={10}
          maxLength={2000}
          rows={6}
          required
        />
      </FormField>

      {/* Honeypot — the signup trap's convention: mundane name, invisible and
          unreachable for humans, any value means bot. Server-side enforcement
          is the rule; this markup is the trap. */}
      <div
        className="absolute -start-[9999px] top-auto h-px w-px overflow-hidden"
        aria-hidden="true"
      >
        <label htmlFor="appeal-website">Website</label>
        <input
          id="appeal-website"
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="off"
        />
      </div>

      {status === "error" && (
        <p className="text-sm text-destructive" role="alert">
          {errorMessage}
        </p>
      )}

      <SubmitButton label={t("submit")} pendingLabel={t("submitting")} />
    </form>
  );
}
