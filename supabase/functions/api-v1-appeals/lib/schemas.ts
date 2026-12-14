import { z } from "zod";

/**
 * Appeal submission schema — api-v1-appeals.
 *
 * The appeal form is public by design (an appellant whose account was closed
 * must still be able to appeal), so the schema IS the input boundary:
 *
 * - `action_type` / `status`-shaped enums mirror the `appeals` table CHECKs,
 *   so a schema-valid row can never violate a constraint.
 * - `message` bounds match the table CHECK (10..2000 chars) — the same
 *   contract the signup honeypot and velocity gates follow: validate at the
 *   edge, enforce again in the database.
 * - `website` is the honeypot (same mundane field name as the signup trap,
 *   T&S playbook P0 / OWASP OAT-019): a human never sees or fills it;
 *   `max(0)` rejects any value, so a bot that fills every field is turned
 *   away with a generic validation error.
 * - `contact_email` is optional HERE (a signed-in appellant may have none to
 *   give); the handler requires it when `appellant_user_id` is absent — the
 *   anonymous-appeal path must always have a reply address.
 */

export const APPEAL_ACTION_TYPES = [
  "content_removal",
  "content_hidden",
  "suspension",
  "account_closure",
  "other",
] as const;

export const submitAppealSchema = z.object({
  action_type: z.enum(APPEAL_ACTION_TYPES),
  reference_id: z.string().max(200).optional(),
  appellant_user_id: z.uuid().optional(),
  contact_email: z.email().max(254).optional(),
  message: z.string().min(10).max(2000),
  // Honeypot: present-but-empty is fine; any value means bot.
  website: z.string().max(0).optional(),
});

export type SubmitAppealInput = z.infer<typeof submitAppealSchema>;
