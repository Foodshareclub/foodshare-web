"use server";

import { apiCall } from "@/lib/api/client";
import { type ActionResult, validateWithSchema, withErrorHandling } from "@/lib/errors";
import { createClient } from "@/lib/supabase/server";
import { z } from "zod";

// ============================================================================
// Appeals — the public remedy path (T&S playbook P1, gap G3)
// ============================================================================
//
// The form is public by design: an appellant whose account was closed must
// still be able to appeal. The edge endpoint (api-v1-appeals) is the
// enforcement point — IP rate limit, honeypot, schema bounds, anonymous
// contact requirement — and the `appeals` table has no client-facing write
// path at all. This action adds two things the raw endpoint cannot know:
//
//  1. The server-side session check: when a session exists, the verified
//     user id rides along as `appellant_user_id` (a moderator hint, never an
//     identity proof — the edge documents it as self-attested).
//  2. A first-line honeypot rejection mirroring the signup trap, so a filled
//     trap never reaches the edge at all.

const APPEAL_ACTION_TYPES = [
  "content_removal",
  "content_hidden",
  "suspension",
  "account_closure",
  "other",
] as const;

const submitAppealSchema = z.object({
  action_type: z.enum(APPEAL_ACTION_TYPES, { message: "Invalid appeal type" }),
  reference_id: z.string().max(200).optional(),
  contact_email: z.string().email("Enter a valid email address").max(254).optional(),
  message: z.string().min(10, "Tell us a little more (at least 10 characters)").max(2000),
  // Honeypot: any value means bot. Mirrors the signup trap's rule — a
  // client-side check is a suggestion, this is the rule.
  website: z.string().max(0, "Invalid appeal submission").optional(),
});

export type SubmitAppealInput = z.infer<typeof submitAppealSchema>;

export interface SubmitAppealResult {
  id: string;
}

/**
 * File a moderation appeal. Public — no session required.
 */
export async function submitAppeal(
  input: SubmitAppealInput,
): Promise<ActionResult<SubmitAppealResult>> {
  const validation = validateWithSchema(submitAppealSchema, input);
  if (!validation.success) {
    return validation;
  }

  return withErrorHandling(async () => {
    // Best-effort session attachment: a closed or signed-out appellant has
    // none, and the anonymous path is the point of the public form.
    let appellantUserId: string | undefined;
    try {
      const supabase = await createClient();
      const {
        data: { user },
      } = await supabase.auth.getUser();
      appellantUserId = user?.id;
    } catch {
      // No session plumbing is fine here — the edge accepts anonymous appeals.
    }

    const result = await apiCall<SubmitAppealResult>("api-v1-appeals", {
      method: "POST",
      skipAuth: true,
      body: {
        action_type: validation.data.action_type,
        reference_id: validation.data.reference_id,
        contact_email: validation.data.contact_email,
        message: validation.data.message,
        // Never forward the trap field; the session id is the only extra.
        appellant_user_id: appellantUserId,
      },
    });

    if (!result.success) {
      // Edge messages are user-facing (validation, rate limit); withErrorHandling
      // preserves Error messages, so the caller sees the real reason.
      throw new Error(result.error.message);
    }

    return result.data;
  }, "submitAppeal");
}