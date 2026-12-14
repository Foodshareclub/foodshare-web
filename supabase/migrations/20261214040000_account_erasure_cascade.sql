-- GDPR Art. 17 account erasure: normalize user-identity FKs to ON DELETE CASCADE.
--
-- The account-deletion handler (api-v1-profile deleteAccount) removes the user's
-- storage folders and then calls auth.admin.deleteUser(). The database half of
-- erasure then depends entirely on FK cascade behavior. Two defect classes were
-- found (t_6cddad2a):
--
--   1. NO ACTION (blocks deletion): the PG 15→17 restore migration
--      (20260210000001) re-added the user-content FKs WITHOUT their ON DELETE
--      clauses, and the baseline's address/views/enrollment/campaign FKs were
--      always NO ACTION. Deleting any user who owns a post, comment, forum row,
--      report, room, address row, etc. fails with an FK violation — erasure
--      cannot complete at all.
--   2. SET NULL (leaves rows behind): post_activity_logs.actor_id and
--      forum_messages.sender_id anonymize instead of erasing; the card's
--      acceptance (posts, images, messages, logs must be REMOVED) requires
--      deletion for rows the user owns.
--
-- Classification rule applied:
--   - Rows the user OWNS (author/sender/reporter/recipient/owner) → CASCADE.
--   - Rows OTHERS own that reference the user → stay SET NULL (anonymize;
--     deleting them would destroy another user's content).
--   - Security/audit trails (audit_logs, email_audit_log, device_attestations,
--     moderation_queue) → stay SET NULL by design (legitimate-interest basis;
--     recorded in the T&S Playbook as the open remainder).
--
-- Idempotent drop+add (restore-migration pattern). ADD validates existing rows;
-- a violation here means real orphan data and should surface, not hide.

-- Anchor of the chain: profiles.id must cascade from auth.users. The restore
-- migration did not re-add it (it re-added only PKs and six FKs); guarantee it.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'profiles_id_fkey') THEN
    ALTER TABLE public.profiles
      ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id)
      ON DELETE CASCADE;
  END IF;
END $$;

-- User-content ownership FKs → CASCADE -----------------------------------------

ALTER TABLE public.posts DROP CONSTRAINT IF EXISTS posts_profile_id_profiles_fkey;
ALTER TABLE public.posts ADD CONSTRAINT posts_profile_id_profiles_fkey
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.comments DROP CONSTRAINT IF EXISTS comments_user_id_profiles_fkey;
ALTER TABLE public.comments ADD CONSTRAINT comments_user_id_profiles_fkey
  FOREIGN KEY (user_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.forum DROP CONSTRAINT IF EXISTS forum_profile_id_profiles_fkey;
ALTER TABLE public.forum ADD CONSTRAINT forum_profile_id_profiles_fkey
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.reports DROP CONSTRAINT IF EXISTS post_reports_reporter_id_fkey;
ALTER TABLE public.reports ADD CONSTRAINT post_reports_reporter_id_fkey
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

-- Rooms are a bilateral arrangement (sharer + requester, both NOT NULL). CASCADE
-- on either side voids the room when one party is erased; the counterpart loses
-- the room shell and its chat rows (room_participants cascades via room_id).
-- SET NULL is impossible (NOT NULL columns) and NO ACTION blocks erasure, so
-- CASCADE is the only compliant option — trade-off recorded in the Playbook.
ALTER TABLE public.rooms DROP CONSTRAINT IF EXISTS rooms_requester_fkey;
ALTER TABLE public.rooms ADD CONSTRAINT rooms_requester_fkey
  FOREIGN KEY (requester) REFERENCES public.profiles(id) ON DELETE CASCADE;
ALTER TABLE public.rooms DROP CONSTRAINT IF EXISTS rooms_sharer_fkey;
ALTER TABLE public.rooms ADD CONSTRAINT rooms_sharer_fkey
  FOREIGN KEY (sharer) REFERENCES public.profiles(id) ON DELETE CASCADE;

-- User PII/ownership rows → CASCADE --------------------------------------------

ALTER TABLE public.address DROP CONSTRAINT IF EXISTS fk_address_profiles;
ALTER TABLE public.address ADD CONSTRAINT fk_address_profiles
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.views DROP CONSTRAINT IF EXISTS fk_views_profile_id;
ALTER TABLE public.views ADD CONSTRAINT fk_views_profile_id
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.automation_enrollments DROP CONSTRAINT IF EXISTS automation_enrollments_profile_id_fkey;
ALTER TABLE public.automation_enrollments ADD CONSTRAINT automation_enrollments_profile_id_fkey
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.campaign_recipients DROP CONSTRAINT IF EXISTS campaign_recipients_profile_id_fkey;
ALTER TABLE public.campaign_recipients ADD CONSTRAINT campaign_recipients_profile_id_fkey
  FOREIGN KEY (profile_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

-- Logs/messages the user owns → CASCADE (were SET NULL: anonymize ≠ erase) -----

ALTER TABLE public.post_activity_logs DROP CONSTRAINT IF EXISTS post_activity_logs_actor_id_fkey;
ALTER TABLE public.post_activity_logs ADD CONSTRAINT post_activity_logs_actor_id_fkey
  FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

ALTER TABLE public.forum_messages DROP CONSTRAINT IF EXISTS forum_messages_sender_id_fkey;
ALTER TABLE public.forum_messages ADD CONSTRAINT forum_messages_sender_id_fkey
  FOREIGN KEY (sender_id) REFERENCES public.profiles(id) ON DELETE CASCADE;

-- Intentionally NOT changed (recorded in Playbook):
--   post_activity_logs.related_profile_id, user_notifications.actor_id,
--   forum_conversations.created_by, all audit/moderation/analytics SET NULL FKs:
--   rows other users own or security trails — anonymize, do not delete.
--   rooms.last_message_seen_by/sent_by: NOT NULL metadata pointers; rows only
--   reference participants, and those rooms are already removed by the
--   requester/sharer cascade above.
-- Storage objects (avatars, post images, forum/challenge/room media) are removed
-- by the handler's recursive folder sweep BEFORE deleteUser; that half is not
-- testable from SQL and is asserted by the handler's own error path.