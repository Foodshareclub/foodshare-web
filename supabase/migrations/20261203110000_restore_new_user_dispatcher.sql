-- Restore the new-user notification trigger to the credentialled dispatcher.
--
-- Live state (the maintenance canary) showed on_new_user_notify running the
-- native supabase_functions.http_request webhook. That webhook posts without
-- an Authorization header, so the notifications gateway answered 401 and a new
-- signup notified nobody. 20260618000000 made that change and
-- 20261020000000 re-attached public.notify_new_user, yet the live trigger was
-- still http_request: the earlier file did not take effect on the database.
--
-- Name the trigger explicitly and re-create it, so a later run cannot leave the
-- webhook in place. public.notify_new_user calls public.dispatch_notification_trigger,
-- which reads the trigger credential from the Vault at call time.
DO $$
BEGIN
  DROP TRIGGER IF EXISTS on_new_user_notify ON public.profiles;
  CREATE TRIGGER on_new_user_notify
    AFTER INSERT ON public.profiles
    FOR EACH ROW EXECUTE FUNCTION public.notify_new_user();
EXCEPTION WHEN OTHERS THEN
  RAISE NOTICE 'Restoring the new-user notification trigger failed: %', SQLERRM;
END;
$$;
