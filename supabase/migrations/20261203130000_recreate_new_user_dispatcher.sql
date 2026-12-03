-- Recreate the new-user notification dispatcher and its trigger function.
--
-- Live state on 2026-12-03: the deploy's migration NOTICE and the maintenance
-- canary both showed that public.notify_new_user() does not exist, so the
-- trigger could not be attached and on_new_user_notify still ran the native
-- supabase_functions.http_request webhook. That webhook posts without an
-- Authorization header (pg_net gave it the default 1000 ms timeout and the
-- notification endpoint answered nothing), so a new signup notified nobody.
--
-- 20261203110000 re-attached the trigger but could not create the missing
-- function, and it swallowed the failure in a NOTICE. This migration recreates
-- both functions from the credentialled dispatcher and then attaches the
-- trigger. It is idempotent and does not swallow errors at migration time: a
-- database that rejects a statement must fail the deploy instead of logging a
-- NOTICE. At runtime the dispatcher stays non-blocking: a missing credential
-- warns instead of aborting the signup that fired the trigger.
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

    SELECT net.http_post(
        url := 'http://kong:8000/functions/v1/api-v1-notifications/trigger/' || p_path,
        headers := jsonb_build_object(
            'Content-Type', 'application/json',
            'Authorization', 'Bearer ' || v_secret
        ),
        body := jsonb_build_object(
            'type', p_type,
            'table', p_table,
            'schema', p_schema,
            'record', p_record
        ),
        timeout_milliseconds := 10000
    ) INTO v_request_id;

    RETURN v_request_id;
END;
$$;

COMMENT ON FUNCTION public.dispatch_notification_trigger(text, jsonb, text, text, text) IS
    'Posts a database event to api-v1-notifications/trigger/<path> with the internal service secret.';

CREATE OR REPLACE FUNCTION public.notify_new_user() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = 'public', 'net', 'vault'
AS $$
BEGIN
    PERFORM public.dispatch_notification_trigger(
        'new-user', to_jsonb(NEW), TG_OP, TG_TABLE_NAME, TG_TABLE_SCHEMA
    );
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_new_user_notify ON public.profiles;
CREATE TRIGGER on_new_user_notify
AFTER INSERT ON public.profiles
FOR EACH ROW EXECUTE FUNCTION public.notify_new_user();
