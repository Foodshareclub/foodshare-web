-- The existing BEFORE UPDATE trigger stamps every queue transition.
ALTER TABLE public.notification_queue
  ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
