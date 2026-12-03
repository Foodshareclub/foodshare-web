-- GoTrue's admin user list fails on any page that reaches the system user.
--
-- GoTrue v2.186.0 (compose.yaml) scans auth.users into its User struct, where
-- ConfirmationToken, RecoveryToken, EmailChangeTokenCurrent,
-- EmailChangeTokenNew, EmailChange, PhoneChange, PhoneChangeToken and
-- ReauthenticationToken are Go `string`s, and EmailChangeConfirmStatus is an
-- `int`. database/sql cannot scan NULL into either, so FindUsers returns
-- `Database error finding users` for the whole page.
--
-- Exactly one row carried NULLs: the system user inserted by
-- 20260207000003_migrate_community_fridges.sql, which names only
-- confirmation_token and leaves recovery_token, email_change and
-- email_change_token_new unset. It is 39th in GoTrue's `created_at desc`
-- order, so `page=4&per_page=10` (offsets 30..39), `page=1&per_page=40`
-- (offsets 0..39) and `page=1&per_page=200` (offsets 0..199) returned 500,
-- while `page=1&per_page=30` (0..29), `page=7&per_page=10` (60..69) and the
-- single-user lookup did not.
--
-- Backfill the NULLs to GoTrue's own empty-string value, then default every
-- token column so a row inserted outside GoTrue cannot reintroduce one. Both
-- statements are idempotent: COALESCE leaves an existing '' alone, and
-- SET DEFAULT is a no-op when the default is already ''.
UPDATE auth.users
SET confirmation_token = COALESCE(confirmation_token, ''),
    recovery_token = COALESCE(recovery_token, ''),
    email_change_token_current = COALESCE(email_change_token_current, ''),
    email_change_token_new = COALESCE(email_change_token_new, ''),
    email_change = COALESCE(email_change, ''),
    phone_change = COALESCE(phone_change, ''),
    phone_change_token = COALESCE(phone_change_token, ''),
    reauthentication_token = COALESCE(reauthentication_token, ''),
    email_change_confirm_status = COALESCE(email_change_confirm_status, 0)
WHERE confirmation_token IS NULL
   OR recovery_token IS NULL
   OR email_change_token_current IS NULL
   OR email_change_token_new IS NULL
   OR email_change IS NULL
   OR phone_change IS NULL
   OR phone_change_token IS NULL
   OR reauthentication_token IS NULL
   OR email_change_confirm_status IS NULL;

ALTER TABLE auth.users
  ALTER COLUMN confirmation_token SET DEFAULT '',
  ALTER COLUMN recovery_token SET DEFAULT '',
  ALTER COLUMN email_change_token_current SET DEFAULT '',
  ALTER COLUMN email_change_token_new SET DEFAULT '',
  ALTER COLUMN email_change SET DEFAULT '',
  ALTER COLUMN phone_change SET DEFAULT '',
  ALTER COLUMN phone_change_token SET DEFAULT '',
  ALTER COLUMN reauthentication_token SET DEFAULT '';
