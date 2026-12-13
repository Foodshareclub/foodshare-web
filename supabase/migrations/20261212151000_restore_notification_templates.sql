-- Repair: the production database lost public.notification_templates even
-- though its creation migration (20260214120000) is recorded as applied.
-- The localization migrations that follow (20261212152000 onward) insert into
-- it, so the 2026-12-12 deploy failed on the first INSERT:
--   ERROR: relation "public.notification_templates" does not exist
--
-- Restore the table, its trigger, its read policy and the three base rows.
-- Every statement is idempotent: a fresh database already has these objects,
-- keeps its data, and this migration is a no-op there.

CREATE TABLE IF NOT EXISTS public.notification_templates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  type TEXT NOT NULL DEFAULT 'system_announcement',
  title_template TEXT NOT NULL,
  body_template TEXT NOT NULL,
  channels TEXT[] NOT NULL DEFAULT ARRAY['push', 'in_app'],
  priority TEXT NOT NULL DEFAULT 'normal',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notification_templates_name_active
  ON public.notification_templates (name) WHERE is_active = TRUE;

CREATE OR REPLACE FUNCTION public.update_notification_templates_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_notification_templates_updated_at
  ON public.notification_templates;
CREATE TRIGGER trg_notification_templates_updated_at
  BEFORE UPDATE ON public.notification_templates
  FOR EACH ROW
  EXECUTE FUNCTION public.update_notification_templates_updated_at();

ALTER TABLE public.notification_templates ENABLE ROW LEVEL SECURITY;

-- 20261108240000 dropped the service-role policy on this table; do not bring
-- it back. Service role bypasses RLS, and authenticated reads stay limited to
-- active templates.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    DROP POLICY IF EXISTS "Authenticated users can read active templates"
      ON public.notification_templates;
    CREATE POLICY "Authenticated users can read active templates"
      ON public.notification_templates FOR SELECT
      TO authenticated
      USING (is_active = TRUE);
  END IF;
END
$$;

-- Base rows are the routing/priority source for every localized template.
INSERT INTO public.notification_templates
  (name, type, title_template, body_template, channels, priority)
VALUES
  (
    'welcome',
    'welcome',
    'Welcome to FoodShare, {{username}}!',
    'Hi {{username}}, thanks for joining FoodShare! Start sharing food with your community today.',
    ARRAY['push', 'email', 'in_app'],
    'normal'
  ),
  (
    'new_message',
    'new_message',
    'New message from {{sender_name}}',
    '{{sender_name}} sent you a message: "{{message_preview}}"',
    ARRAY['push', 'in_app'],
    'high'
  ),
  (
    'listing_nearby',
    'new_listing_nearby',
    'New listing near you!',
    '{{poster_name}} just posted "{{listing_title}}" {{distance}} away.',
    ARRAY['push', 'in_app'],
    'normal'
  )
ON CONFLICT (name) DO NOTHING;
