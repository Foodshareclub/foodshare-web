-- Migration: community events surface — volunteer shifts + pickup windows (t_34fb71eb)
--
-- 1. community_events: org-hosted events (volunteer shifts, pickup windows).
--    Owned by an organization; created/managed by org owners/admins or
--    platform admins.
-- 2. event_rsvps: one RSVP per (event, profile); responses going/not_going/
--    waitlist. A BEFORE trigger enforces capacity and scheduled-status.
-- 3. RLS: events readable by authenticated users; writable by org
--    owner/admins (membership read is covered by the existing
--    organization_members SELECT policy) or platform admins. RSVPs readable
--    by the attendee and by org admins of the event (coordination),
--    writable by the attendee only.
-- 4. get_community_events_feed(): SECURITY DEFINER feed function exposing
--    events with going-count and the caller's own RSVP status (a
--    security_invoker view cannot count RSVP rows the invoker may not
--    see). Filterable by org and event_type for the volunteer-coordination
--    surface.
-- 5. event_reminder notification type + dispatch_event_reminders() pg_cron
--    job: one user_notifications row per going attendee per event, at most
--    (idempotent via data->>'eventId' NOT EXISTS), when the event is within
--    24h. Pure-SQL housekeeping -> pg_cron-direct (AGENTS.md rule 16: only
--    jobs posting to edge functions belong in the Rust worker).
--
-- Timestamp 20261218010000: verified free against origin/main and every
-- remote branch at authoring time (only 20261218000000 held the 20261218
-- prefix, already on main).

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Tables
-- ---------------------------------------------------------------------------

CREATE TABLE public.community_events (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    organization_id uuid NOT NULL,
    created_by uuid NOT NULL,
    title text NOT NULL,
    description text,
    event_type text DEFAULT 'other'::text NOT NULL,
    location_name text,
    address text,
    latitude double precision,
    longitude double precision,
    starts_at timestamp with time zone NOT NULL,
    ends_at timestamp with time zone,
    capacity integer,
    status text DEFAULT 'scheduled'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT community_events_pkey PRIMARY KEY (id),
    CONSTRAINT community_events_organization_id_fkey FOREIGN KEY (organization_id)
        REFERENCES public.organizations(id) ON DELETE CASCADE,
    CONSTRAINT community_events_created_by_fkey FOREIGN KEY (created_by)
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT community_events_event_type_check CHECK ((event_type = ANY (ARRAY[
        'volunteer_shift'::text, 'pickup_window'::text, 'other'::text]))),
    CONSTRAINT community_events_status_check CHECK ((status = ANY (ARRAY[
        'scheduled'::text, 'cancelled'::text, 'completed'::text]))),
    CONSTRAINT community_events_capacity_check CHECK ((capacity IS NULL) OR (capacity > 0)),
    CONSTRAINT community_events_time_window_check CHECK (
        (ends_at IS NULL) OR (ends_at > starts_at)
    )
);

CREATE TABLE public.event_rsvps (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    event_id uuid NOT NULL,
    profile_id uuid NOT NULL,
    response text DEFAULT 'going'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT event_rsvps_pkey PRIMARY KEY (id),
    CONSTRAINT event_rsvps_event_id_fkey FOREIGN KEY (event_id)
        REFERENCES public.community_events(id) ON DELETE CASCADE,
    CONSTRAINT event_rsvps_profile_id_fkey FOREIGN KEY (profile_id)
        REFERENCES public.profiles(id) ON DELETE CASCADE,
    CONSTRAINT event_rsvps_response_check CHECK ((response = ANY (ARRAY[
        'going'::text, 'not_going'::text, 'waitlist'::text]))),
    CONSTRAINT event_rsvps_event_profile_key UNIQUE (event_id, profile_id)
);

CREATE INDEX idx_community_events_org ON public.community_events USING btree (organization_id);
CREATE INDEX idx_community_events_starts_at ON public.community_events USING btree (starts_at);
-- No standalone event_id index: event_rsvps_event_profile_key (event_id,
-- profile_id) covers the event_id prefix (contract-drift redundant-index
-- check). profile_id is not a prefix of that key, so it keeps its own.
CREATE INDEX idx_event_rsvps_profile ON public.event_rsvps USING btree (profile_id);

-- Phase-0 client privilege containment for the new tables (the one-shot
-- REVOKE in 20261127230000 only covered the tables that existed then; the
-- platform default privileges hand destructive grants to every new public
-- table). anon/authenticated keep the basic arwd set, as on organizations;
-- RLS remains the row-level authority.
REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.community_events FROM anon, authenticated;
REVOKE TRUNCATE, REFERENCES, TRIGGER, MAINTAIN ON public.event_rsvps FROM anon, authenticated;

-- updated_at triggers (baseline per-table function idiom).
CREATE OR REPLACE FUNCTION public.update_community_events_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_event_rsvps_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'public', 'pg_temp'
    AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

CREATE TRIGGER community_events_set_updated_at BEFORE UPDATE ON public.community_events
    FOR EACH ROW EXECUTE FUNCTION public.update_community_events_updated_at();
CREATE TRIGGER event_rsvps_set_updated_at BEFORE UPDATE ON public.event_rsvps
    FOR EACH ROW EXECUTE FUNCTION public.update_event_rsvps_updated_at();

-- ---------------------------------------------------------------------------
-- 2. RSVP integrity trigger: scheduled events only, capacity on 'going'.
--    SECURITY DEFINER so the count sees all RSVP rows regardless of RLS.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.enforce_event_rsvp_integrity() RETURNS trigger
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_event public.community_events%ROWTYPE;
  v_going integer;
BEGIN
  SELECT * INTO v_event FROM public.community_events WHERE id = NEW.event_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'event_not_found' USING ERRCODE = '23503';
  END IF;

  IF v_event.status <> 'scheduled' THEN
    RAISE EXCEPTION 'event_not_scheduled' USING ERRCODE = '23514';
  END IF;

  IF NEW.response = 'going' AND v_event.capacity IS NOT NULL THEN
    SELECT COUNT(*) INTO v_going
    FROM public.event_rsvps
    WHERE event_id = NEW.event_id
      AND response = 'going'
      AND id IS DISTINCT FROM NEW.id;

    IF v_going >= v_event.capacity THEN
      -- Full: park on the waitlist instead of failing the write when the
      -- caller asked for 'going' explicitly? No — fail loudly so the client
      -- can offer the waitlist choice; waitlist is a separate response.
      RAISE EXCEPTION 'event_at_capacity' USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.enforce_event_rsvp_integrity() FROM PUBLIC, anon, authenticated;

CREATE TRIGGER event_rsvps_integrity BEFORE INSERT OR UPDATE OF response ON public.event_rsvps
    FOR EACH ROW EXECUTE FUNCTION public.enforce_event_rsvp_integrity();

-- ---------------------------------------------------------------------------
-- 3. RLS
-- ---------------------------------------------------------------------------

ALTER TABLE public.community_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_rsvps ENABLE ROW LEVEL SECURITY;

-- Events: readable by authenticated users (org events are public surfaces).
CREATE POLICY "Authenticated users can read community events"
  ON public.community_events FOR SELECT TO authenticated
  USING (true);

-- Events: org owner/admins of the event's organization, or platform admins.
-- The membership subquery reads organization_members under its existing
-- SELECT policy (user_id = auth.uid() OR is_admin()), which admits the
-- caller's own membership rows.
CREATE POLICY "Org owners and admins can create community events"
  ON public.community_events FOR INSERT TO authenticated
  WITH CHECK (
    created_by = auth.uid()
    AND (
      public.is_admin()
      OR EXISTS (
        SELECT 1 FROM public.organization_members om
        WHERE om.organization_id = community_events.organization_id
          AND om.user_id = auth.uid()
          AND om.role IN ('owner', 'admin')
      )
    )
  );

CREATE POLICY "Org owners and admins can update community events"
  ON public.community_events FOR UPDATE TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.organization_members om
      WHERE om.organization_id = community_events.organization_id
        AND om.user_id = auth.uid()
        AND om.role IN ('owner', 'admin')
    )
  )
  WITH CHECK (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.organization_members om
      WHERE om.organization_id = community_events.organization_id
        AND om.user_id = auth.uid()
        AND om.role IN ('owner', 'admin')
    )
  );

CREATE POLICY "Org owners and admins can delete community events"
  ON public.community_events FOR DELETE TO authenticated
  USING (
    public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.organization_members om
      WHERE om.organization_id = community_events.organization_id
        AND om.user_id = auth.uid()
        AND om.role IN ('owner', 'admin')
    )
  );

-- RSVPs: own rows + org admins of the event's org (volunteer coordination
-- needs the attendee list).
CREATE POLICY "Users can read own RSVPs or org admins can read event RSVPs"
  ON public.event_rsvps FOR SELECT TO authenticated
  USING (
    profile_id = auth.uid()
    OR public.is_admin()
    OR EXISTS (
      SELECT 1
      FROM public.community_events ce
      JOIN public.organization_members om
        ON om.organization_id = ce.organization_id
      WHERE ce.id = event_rsvps.event_id
        AND om.user_id = auth.uid()
        AND om.role IN ('owner', 'admin')
    )
  );

CREATE POLICY "Users can RSVP themselves"
  ON public.event_rsvps FOR INSERT TO authenticated
  WITH CHECK (profile_id = auth.uid());

CREATE POLICY "Users can update own RSVPs"
  ON public.event_rsvps FOR UPDATE TO authenticated
  USING (profile_id = auth.uid())
  WITH CHECK (profile_id = auth.uid());

CREATE POLICY "Users can delete own RSVPs"
  ON public.event_rsvps FOR DELETE TO authenticated
  USING (profile_id = auth.uid());

-- ---------------------------------------------------------------------------
-- 4. Coordination feed function
-- ---------------------------------------------------------------------------

-- SECURITY DEFINER because going-count and the caller's RSVP status must be
-- computed across rows the invoker cannot SELECT directly. Only public event
-- fields + counts + the caller's own response are exposed; other attendees'
-- identities are NOT part of this surface (the org-admin attendee list stays
-- behind the event_rsvps SELECT policy).
CREATE OR REPLACE FUNCTION public.get_community_events_feed(
  p_org_id uuid DEFAULT NULL,
  p_event_type text DEFAULT NULL,
  p_include_past boolean DEFAULT false,
  p_limit integer DEFAULT 50
) RETURNS TABLE(
  id uuid,
  organization_id uuid,
  organization_name text,
  title text,
  description text,
  event_type text,
  location_name text,
  address text,
  starts_at timestamp with time zone,
  ends_at timestamp with time zone,
  capacity integer,
  status text,
  going_count integer,
  my_response text
)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  SELECT
    e.id,
    e.organization_id,
    o.name,
    e.title,
    e.description,
    e.event_type,
    e.location_name,
    e.address,
    e.starts_at,
    e.ends_at,
    e.capacity,
    e.status,
    (SELECT COUNT(*)::integer
       FROM public.event_rsvps r
       WHERE r.event_id = e.id AND r.response = 'going') AS going_count,
    (SELECT r.response
       FROM public.event_rsvps r
       WHERE r.event_id = e.id AND r.profile_id = auth.uid()) AS my_response
  FROM public.community_events e
  JOIN public.organizations o ON o.id = e.organization_id
  WHERE (p_org_id IS NULL OR e.organization_id = p_org_id)
    AND (p_event_type IS NULL OR e.event_type = p_event_type)
    AND e.status <> 'cancelled'
    AND (p_include_past OR e.starts_at >= now())
  ORDER BY e.starts_at ASC
  LIMIT least(greatest(p_limit, 1), 200);
$$;

COMMENT ON FUNCTION public.get_community_events_feed(uuid, text, boolean, integer) IS
  'Community events feed with going-count and caller RSVP status (t_34fb71eb). SECURITY DEFINER: counts cross RLS-scoped RSVP rows; exposes only public event fields + caller own response.';

GRANT EXECUTE ON FUNCTION public.get_community_events_feed(uuid, text, boolean, integer) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.get_community_events_feed(uuid, text, boolean, integer) FROM PUBLIC, anon;

-- ---------------------------------------------------------------------------
-- 5. Reminders: event_reminder notification type + pg_cron dispatch
-- ---------------------------------------------------------------------------

-- Widen the type CHECK additively (all 12 existing members kept + new one),
-- same idiom as 20261217090000.
ALTER TABLE public.user_notifications DROP CONSTRAINT IF EXISTS user_notifications_type_check;

ALTER TABLE public.user_notifications
  ADD CONSTRAINT user_notifications_type_check
  CHECK ((type = ANY (ARRAY[
    'new_message'::text, 'post_claimed'::text, 'post_arranged'::text,
    'review_received'::text, 'review_reminder'::text, 'post_expiring'::text,
    'nearby_post'::text, 'welcome'::text, 'system'::text,
    'arrangement_request'::text, 'arrangement_confirmed'::text,
    'arrangement_cancelled'::text,
    'event_reminder'::text
  ])));

CREATE OR REPLACE FUNCTION public.dispatch_event_reminders() RETURNS uuid[]
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_ids uuid[] := ARRAY[]::uuid[];
  v_notif_id uuid;
  v_row RECORD;
BEGIN
  FOR v_row IN
    SELECT r.profile_id, e.id AS event_id, e.title, e.starts_at,
           o.name AS org_name
    FROM public.event_rsvps r
    JOIN public.community_events e ON e.id = r.event_id
    JOIN public.organizations o ON o.id = e.organization_id
    WHERE r.response = 'going'
      AND e.status = 'scheduled'
      AND e.starts_at > now()
      AND e.starts_at <= now() + interval '24 hours'
      AND NOT EXISTS (
        SELECT 1 FROM public.user_notifications n
        WHERE n.recipient_id = r.profile_id
          AND n.type = 'event_reminder'
          AND n.data->>'eventId' = e.id::text
      )
    LOOP
      INSERT INTO public.user_notifications (
        recipient_id, actor_id, type, title, body, data
      ) VALUES (
        v_row.profile_id,
        NULL,
        'event_reminder',
        'Reminder: ' || v_row.title,
        pg_catalog.format('%s starts at %s.', v_row.org_name,
          pg_catalog.to_char(v_row.starts_at, 'HH12:MI AM "on" Month DD')),
        pg_catalog.jsonb_build_object('eventId', v_row.event_id::text)
      )
      RETURNING id INTO v_notif_id;

      v_ids := v_ids || v_notif_id;
    END LOOP;

  -- Return the inserted notification ids (audit trail in cron.job_run_details).
  RETURN v_ids;
END;
$$;

COMMENT ON FUNCTION public.dispatch_event_reminders() IS
  'Insert one event_reminder user_notification per going attendee per scheduled event starting within 24h; idempotent via data->>eventId NOT EXISTS. Schedule: */15 * * * * (pg_cron job event-reminder-dispatch). Returns inserted notification ids (t_34fb71eb).';

-- pg_cron runs as the scheduling superuser; no client path needs EXECUTE.
REVOKE EXECUTE ON FUNCTION public.dispatch_event_reminders() FROM PUBLIC, anon, authenticated;

-- Idempotent schedule (house idiom: 20261215080000).
DO $$
BEGIN
  IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
    PERFORM cron.unschedule(jobid)
    FROM cron.job
    WHERE jobname = 'event-reminder-dispatch';

    PERFORM cron.schedule(
      'event-reminder-dispatch',
      '*/15 * * * *',
      'SELECT public.dispatch_event_reminders();'
    );
  END IF;
END
$$;

COMMIT;