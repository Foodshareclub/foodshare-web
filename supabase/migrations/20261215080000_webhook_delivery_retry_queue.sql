-- Webhook delivery retry queue with dead-letter (t_4181562d).
--
-- Problem: dispatch_notification_trigger posts each event webhook with pg_net
-- fire-and-forget (20261203130000). A non-2xx answer, a timeout, or a lost
-- response means the notification is never delivered and nothing records it —
-- the transport-layer sibling of the "new signup notified nobody" failure.
--
-- Design (additive; the dispatch contract is unchanged):
--   1. dispatch_notification_trigger still POSTs immediately and still returns
--      the pg_net request id. scripts/instack-canary.sh pins both (numeric id
--      + net._http_response polling + empty return on a missing Vault
--      secret), so the function body keeps its shape and only gains a
--      guarded delivery-log record after a successful POST. The record is
--      exception-guarded: a logging failure warns and never rolls back the
--      triggering write.
--   2. A pg_cron job (webhook-delivery-reconcile, every minute) reconciles
--      the log:
--        - rows without a request id (fresh replay) are POSTed first;
--        - rows with a request id get a verdict from net._http_response:
--            2xx                        -> delivered
--            timed out / 408 / 429 / 5xx
--            or no response past grace -> transient failure
--            any other 4xx             -> deterministic failure
--        - transient failure: attempts + 1; under max_attempts (5) the body
--          is re-posted with exponential backoff (30s, 60s, 120s, 240s,
--          capped at 30m); at max_attempts the row becomes dead_letter.
--        - deterministic failure dead-letters immediately: the same body
--          cannot succeed on retry (e.g. the canary probe's 400 "Missing
--          record data" lands once in the DLQ instead of retrying five
--          times).
--        - first-attempt grace: a row younger than 120 s whose pg_net
--          response has not landed is deferred 30 s without counting an
--          attempt (pg_net's own timeout is 10 s; this only absorbs worker
--          backlog).
--        - the re-post reads INTERNAL_SERVICE_SECRET from the Vault at retry
--          time; no secret is stored in a row. A missing secret warns and
--          defers 5 minutes without counting attempts — the same
--          never-block, never-silently-swallow rule as the dispatcher.
--   3. Manual replay: replay_dead_letter_webhooks(ids) resets dead-letter
--      rows to pending with a fresh attempt budget and no request id (the
--      next sweep POSTs them); list_dead_letter_webhooks is the read
--      surface. Mirrors the email DLQ conventions (move_to_dead_letter_queue
--      / retry_dlq_email, 20260128195318 baseline).
--   4. Retention: delivered rows past 30 days and dead-letter rows past 90
--      days are pruned by the same cron job (the canary probe dead-letters
--      one row per deploy; the email DLQ's keep-forever rule does not fit a
--      synthetic-probe tenant).
--
-- RLS: enabled with zero policies — default-deny for anon/authenticated;
-- service_role reaches the table only through the SECURITY DEFINER RPCs
-- (same shape as listing_enrich_queue, 20261120000000). Payloads contain the
-- event record (profile fields for new-user events): same exposure class as
-- email_queue payloads, hence default-deny.
--
-- Idempotent: CREATE TABLE IF NOT EXISTS / CREATE OR REPLACE / guarded
-- grants; CONCURRENTLY indexes run outside the transaction block
-- (20261120010000 layout).

-- ---------------------------------------------------------------------------
-- 1. Delivery log table.
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.webhook_delivery_log (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    request_id bigint,
    trigger_path text NOT NULL,
    payload jsonb NOT NULL DEFAULT '{}'::jsonb,
    status text NOT NULL DEFAULT 'pending'
        CHECK (status IN ('pending', 'delivered', 'dead_letter')),
    attempts integer NOT NULL DEFAULT 0,
    max_attempts integer NOT NULL DEFAULT 5,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public.webhook_delivery_log IS
    'Outbound event-webhook delivery log: pg_net request id + POST body per '
    'dispatch, reconciled by webhook-delivery-reconcile cron (retry with '
    'backoff, dead-letter after max_attempts or a deterministic 4xx).';

CREATE INDEX CONCURRENTLY IF NOT EXISTS webhook_delivery_log_pending_idx
    ON public.webhook_delivery_log (next_attempt_at)
    WHERE status = 'pending';

CREATE INDEX CONCURRENTLY IF NOT EXISTS webhook_delivery_log_status_idx
    ON public.webhook_delivery_log (status, updated_at);

ALTER TABLE public.webhook_delivery_log ENABLE ROW LEVEL SECURITY;

-- Default privileges hand anon/authenticated every write privilege on new
-- public tables; the table is reachable only through the SECURITY DEFINER
-- RPCs below (20261118000001 pattern). Without this the rls-audit flags a
-- client write path that does not exist in intent.
REVOKE ALL ON TABLE public.webhook_delivery_log FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Record a dispatch. Called by dispatch_notification_trigger after a
--    successful pg_net POST; exception-guarded there so a logging failure can
--    never roll back the triggering write.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.record_webhook_dispatch(
    p_request_id bigint,
    p_trigger_path text,
    p_payload jsonb
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
    v_id uuid;
BEGIN
    INSERT INTO public.webhook_delivery_log (
        request_id, trigger_path, payload
    ) VALUES (
        p_request_id, p_trigger_path, p_payload
    )
    RETURNING id INTO v_id;
    RETURN v_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- 3. Reconcile: verdict, backoff + re-post, dead-letter, retention prune.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.reconcile_webhook_deliveries(
    p_batch_limit integer DEFAULT 50,
    p_retention_days integer DEFAULT 30
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public', 'net', 'vault'
AS $$
DECLARE
    v_row record;
    v_found boolean;
    v_status integer;
    v_timed_out boolean;
    v_error text;
    v_secret text;
    v_url constant text :=
        'http://kong:8000/functions/v1/api-v1-notifications/trigger/';
    v_checked integer := 0;
    v_delivered integer := 0;
    v_retried integer := 0;
    v_dead_lettered integer := 0;
    v_pruned integer := 0;
    v_new_request_id bigint;
    v_attempts integer;
BEGIN
    -- The re-post needs the same credential the dispatcher uses. Missing
    -- secret: warn and defer without counting attempts (never block, never
    -- silently swallow — 20261203130000 degradation rule).
    SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets
    WHERE name = 'INTERNAL_SERVICE_SECRET'
    LIMIT 1;

    IF v_secret IS NULL THEN
        RAISE WARNING
            '[webhook-delivery-reconcile] INTERNAL_SERVICE_SECRET is not readable in the Vault; re-posts deferred';
    END IF;

    FOR v_row IN
        SELECT w.id, w.request_id, w.trigger_path, w.payload,
               w.attempts, w.max_attempts, w.created_at, w.updated_at
        FROM public.webhook_delivery_log w
        WHERE w.status = 'pending'
          AND w.next_attempt_at <= now()
        ORDER BY w.next_attempt_at, w.id
        LIMIT p_batch_limit
        FOR UPDATE OF w SKIP LOCKED
    LOOP
        v_checked := v_checked + 1;
        v_error := NULL;
        v_status := NULL;
        v_timed_out := NULL;
        v_found := false;

        -- ------------------------------------------------------------------
        -- No request id: fresh row from a replay — POST it first.
        -- ------------------------------------------------------------------
        IF v_row.request_id IS NULL THEN
            IF v_secret IS NULL THEN
                UPDATE public.webhook_delivery_log
                SET next_attempt_at = now() + interval '5 minutes',
                    last_error = 'deferred: INTERNAL_SERVICE_SECRET missing',
                    updated_at = now()
                WHERE id = v_row.id AND status = 'pending';
                CONTINUE;
            END IF;

            v_new_request_id := public.post_webhook_payload(
                v_url, v_row.trigger_path, v_row.payload, v_secret
            );

            IF v_new_request_id IS NULL THEN
                -- pg_net refused the POST: defer without a verdict and keep
                -- the row pending (request_id stays NULL, so the next sweep
                -- POSTs again).
                UPDATE public.webhook_delivery_log
                SET next_attempt_at = now() + interval '5 minutes',
                    last_error = 'pg_net POST failed; deferred',
                    updated_at = now()
                WHERE id = v_row.id AND status = 'pending';
                CONTINUE;
            END IF;

            UPDATE public.webhook_delivery_log
            SET request_id = v_new_request_id,
                next_attempt_at = now() + interval '30 seconds',
                last_error = NULL,
                updated_at = now()
            WHERE id = v_row.id AND status = 'pending';
            CONTINUE;
        END IF;

        -- ------------------------------------------------------------------
        -- Verdict on the outstanding POST.
        -- ------------------------------------------------------------------
        BEGIN
            SELECT r.status_code, r.timed_out, r.error_msg
            INTO v_status, v_timed_out, v_error
            FROM net._http_response r
            WHERE r.id = v_row.request_id;
            v_found := FOUND;
        EXCEPTION WHEN undefined_table THEN
            -- net._http_response is absent only outside the Supabase runtime
            -- (oracle stubs); treat as "no response yet" and let the grace
            -- window decide.
            v_found := false;
        END;

        IF NOT v_found THEN
            IF v_row.attempts = 0
               AND v_row.created_at > now() - interval '120 seconds' THEN
                -- Original POST may still be in flight; recheck without
                -- counting an attempt.
                UPDATE public.webhook_delivery_log
                SET next_attempt_at = now() + interval '30 seconds',
                    updated_at = now()
                WHERE id = v_row.id AND status = 'pending';
                CONTINUE;
            END IF;
            v_error := 'no pg_net response';
            v_timed_out := true; -- lost response counts as transient
        ELSIF v_timed_out IS NOT TRUE
              AND v_status IS NOT NULL
              AND v_status >= 200 AND v_status < 300 THEN
            UPDATE public.webhook_delivery_log
            SET status = 'delivered', updated_at = now()
            WHERE id = v_row.id AND status = 'pending';
            v_delivered := v_delivered + 1;
            CONTINUE;
        ELSIF v_timed_out IS NOT TRUE
              AND v_status IS NOT NULL
              AND v_status >= 400 AND v_status < 500
              AND v_status NOT IN (408, 429) THEN
            -- Deterministic 4xx: the same body cannot succeed on retry.
            UPDATE public.webhook_delivery_log
            SET status = 'dead_letter',
                last_error = 'HTTP ' || v_status::text || coalesce(
                    ': ' || left(nullif(v_error, ''), 200), ''),
                updated_at = now()
            WHERE id = v_row.id AND status = 'pending';
            v_dead_lettered := v_dead_lettered + 1;
            CONTINUE;
        END IF;

        -- ------------------------------------------------------------------
        -- Transient failure: count, then dead-letter or back off + re-post.
        -- ------------------------------------------------------------------
        v_attempts := v_row.attempts + 1;

        IF v_attempts >= v_row.max_attempts THEN
            UPDATE public.webhook_delivery_log
            SET status = 'dead_letter',
                attempts = v_attempts,
                last_error = coalesce(
                    nullif(v_error, ''),
                    CASE WHEN v_status IS NOT NULL
                         THEN 'HTTP ' || v_status::text
                         ELSE 'transient failure' END),
                updated_at = now()
            WHERE id = v_row.id AND status = 'pending';
            v_dead_lettered := v_dead_lettered + 1;
            CONTINUE;
        END IF;

        IF v_secret IS NULL THEN
            UPDATE public.webhook_delivery_log
            SET attempts = v_attempts,
                next_attempt_at = now() + interval '5 minutes',
                last_error = coalesce(
                    nullif(v_error, ''),
                    CASE WHEN v_status IS NOT NULL
                         THEN 'HTTP ' || v_status::text
                         ELSE 'transient failure' END)
                    || ' (deferred: INTERNAL_SERVICE_SECRET missing)',
                updated_at = now()
            WHERE id = v_row.id AND status = 'pending';
            CONTINUE;
        END IF;

        v_new_request_id := public.post_webhook_payload(
            v_url, v_row.trigger_path, v_row.payload, v_secret
        );

        UPDATE public.webhook_delivery_log
        SET attempts = v_attempts,
            request_id = v_new_request_id,
            next_attempt_at = now() + make_interval(
                secs => least(1800, 30 * power(2, v_attempts - 1))
            ),
            last_error = coalesce(
                nullif(v_error, ''),
                CASE WHEN v_status IS NOT NULL
                     THEN 'HTTP ' || v_status::text
                     ELSE 'transient failure' END),
            updated_at = now()
        WHERE id = v_row.id AND status = 'pending';
        v_retried := v_retried + 1;
    END LOOP;

    -- Retention: delivered rows past the window and dead-letter rows past
    -- 90 days are pruned (the canary probe dead-letters one row per deploy).
    DELETE FROM public.webhook_delivery_log
    WHERE (status = 'delivered'
           AND updated_at < now() - make_interval(days => p_retention_days))
       OR (status = 'dead_letter'
           AND updated_at < now() - interval '90 days');
    GET DIAGNOSTICS v_pruned = ROW_COUNT;

    RETURN jsonb_build_object(
        'checked', v_checked,
        'delivered', v_delivered,
        'retried', v_retried,
        'dead_lettered', v_dead_lettered,
        'pruned', v_pruned
    );
END;
$$;

-- ---------------------------------------------------------------------------
-- 4. Shared POST helper (dispatcher re-post path and replay path). Kept
--    separate so the two call sites cannot drift on headers or timeout.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.post_webhook_payload(
    p_base_url text,
    p_trigger_path text,
    p_payload jsonb,
    p_secret text
) RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public', 'net'
AS $$
DECLARE
    v_request_id bigint;
BEGIN
    BEGIN
        SELECT net.http_post(
            url := p_base_url || p_trigger_path,
            headers := jsonb_build_object(
                'Content-Type', 'application/json',
                'Authorization', 'Bearer ' || p_secret
            ),
            body := p_payload,
            timeout_milliseconds := 10000
        ) INTO v_request_id;
    EXCEPTION WHEN OTHERS THEN
        v_request_id := NULL;
        RAISE WARNING '[webhook-delivery-reconcile] pg_net POST failed for %: %',
            p_trigger_path, SQLERRM;
    END;
    RETURN v_request_id;
END;
$$;

-- ---------------------------------------------------------------------------
-- 5. Operator surfaces: list dead letters, replay them (mirrors the email
--    DLQ RPCs: list + retry_dlq_email).
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.list_dead_letter_webhooks(
    p_limit integer DEFAULT 50
) RETURNS SETOF public.webhook_delivery_log
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = 'public'
AS $$
    SELECT *
    FROM public.webhook_delivery_log
    WHERE status = 'dead_letter'
    ORDER BY updated_at DESC
    LIMIT greatest(1, least(coalesce(p_limit, 50), 500));
$$;

CREATE OR REPLACE FUNCTION public.replay_dead_letter_webhooks(
    p_ids uuid[] DEFAULT NULL
) RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public'
AS $$
DECLARE
    v_count integer;
BEGIN
    UPDATE public.webhook_delivery_log
    SET status = 'pending',
        attempts = 0,
        request_id = NULL,
        next_attempt_at = now(),
        updated_at = now()
    WHERE status = 'dead_letter'
      AND (p_ids IS NULL OR id = ANY (p_ids));
    GET DIAGNOSTICS v_count = ROW_COUNT;
    RETURN v_count;
END;
$$;

-- ---------------------------------------------------------------------------
-- 6. Rewire the dispatcher: same POST, same return value, same degradation
--    rule, plus a guarded delivery-log record. The canary contract (numeric
--    request id, net._http_response polling, empty return on missing Vault
--    secret, WARNING text) is unchanged.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.dispatch_notification_trigger(
    p_path text,
    p_record jsonb,
    p_type text,
    p_table text,
    p_schema text
) RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = 'public', 'net', 'vault'
AS $$
DECLARE
    v_secret text;
    v_request_id bigint;
    v_body jsonb;
BEGIN
    SELECT decrypted_secret INTO v_secret
    FROM vault.decrypted_secrets
    WHERE name = 'INTERNAL_SERVICE_SECRET'
    LIMIT 1;

    -- A missing credential must never block the write that fired the
    -- trigger: a signup still succeeds, it just cannot notify. The canary
    -- fails loudly when the credential is absent, and the deploy proof
    -- reports the endpoint's answer.
    IF v_secret IS NULL THEN
        RAISE WARNING
            'INTERNAL_SERVICE_SECRET is not readable in the Vault; notification trigger % not dispatched',
            p_path;
        RETURN NULL;
    END IF;

    v_body := jsonb_build_object(
        'type', p_type,
        'table', p_table,
        'schema', p_schema,
        'record', p_record
    );

    SELECT net.http_post(
        url := 'http://kong:8000/functions/v1/api-v1-notifications/trigger/' || p_path,
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || v_secret
        ),
        body := v_body,
        timeout_milliseconds := 10000
    ) INTO v_request_id;

    -- Record the dispatch for reconciliation. Guarded: a logging failure
    -- must never roll back the triggering write (the POST already went out).
    BEGIN
        PERFORM public.record_webhook_dispatch(v_request_id, p_path, v_body);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING '[webhook-delivery-log] record failed for %: %',
            p_path, SQLERRM;
    END;

    RETURN v_request_id;
END;
$$;

COMMENT ON FUNCTION public.dispatch_notification_trigger(text, jsonb, text, text, text) IS
    'Posts a database event to api-v1-notifications/trigger/<path> with the internal service secret and records it in webhook_delivery_log for retry/dead-letter reconciliation.';

-- ---------------------------------------------------------------------------
-- 7. Grants: EXECUTE to postgres + service_role only, revoked from
--    PUBLIC/anon/authenticated with pg_roles guards (20261020000000 pattern).
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    r text;
BEGIN
    FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = r) THEN
            EXECUTE format('REVOKE ALL ON FUNCTION public.post_webhook_payload(text, text, jsonb, text) FROM %I', r);
            EXECUTE format('REVOKE ALL ON FUNCTION public.record_webhook_dispatch(bigint, text, jsonb) FROM %I', r);
            EXECUTE format('REVOKE ALL ON FUNCTION public.reconcile_webhook_deliveries(integer, integer) FROM %I', r);
            EXECUTE format('REVOKE ALL ON FUNCTION public.list_dead_letter_webhooks(integer) FROM %I', r);
            EXECUTE format('REVOKE ALL ON FUNCTION public.replay_dead_letter_webhooks(uuid[]) FROM %I', r);
        END IF;
    END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.post_webhook_payload(text, text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_webhook_dispatch(bigint, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.reconcile_webhook_deliveries(integer, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_dead_letter_webhooks(integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.replay_dead_letter_webhooks(uuid[]) FROM PUBLIC;

GRANT EXECUTE ON FUNCTION public.post_webhook_payload(text, text, jsonb, text) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.record_webhook_dispatch(bigint, text, jsonb) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_webhook_deliveries(integer, integer) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.list_dead_letter_webhooks(integer) TO postgres, service_role;
GRANT EXECUTE ON FUNCTION public.replay_dead_letter_webhooks(uuid[]) TO postgres, service_role;

-- ---------------------------------------------------------------------------
-- 8. pg_cron: reconcile every minute (20261120010000 unschedule-by-jobname
--    idiom so re-apply is safe).
-- ---------------------------------------------------------------------------

DO $$
DECLARE
    job record;
BEGIN
    IF to_regprocedure('cron.schedule(text, text)') IS NOT NULL THEN
        FOR job IN
            SELECT jobid
            FROM cron.job
            WHERE jobname = 'webhook-delivery-reconcile'
        LOOP
            BEGIN
                PERFORM cron.unschedule(job.jobid);
            EXCEPTION WHEN OTHERS THEN
                NULL;
            END;
        END LOOP;

        PERFORM cron.schedule(
            'webhook-delivery-reconcile',
            '* * * * *',
            $cron$SELECT public.reconcile_webhook_deliveries();$cron$
        );
    END IF;
END;
$$;